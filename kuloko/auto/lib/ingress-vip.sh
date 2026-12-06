#!/usr/bin/env bash
# Ingress VIP (keepalived) for *.rag.local failover — applied by deploy.sh.
# Idempotent: safe to re-run. One deploy configures every Ready node via DaemonSet.
#
# Default (single-node branch): INGRESS_VIP=192.168.50.111 (cxorkes node IP)
# Disable:  INGRESS_VIP=off

_ingress_vip_rag_hosts() {
  printf '%s' "query.rag.local qdrant.rag.local ollama.rag.local docling.rag.local files.rag.local nodered.rag.local"
}

# Rewrite /etc/hosts so *.rag.local → VIP (remove prior lines that named those hosts).
_ingress_vip_sync_hosts() {
  local vip="$1"
  local names line tmp
  names="$(_ingress_vip_rag_hosts)"
  line="${vip}  ${names}"
  tmp="$(mktemp)"
  if [[ -f /etc/hosts ]]; then
    sudo awk '
      BEGIN {
        n = split("'"${names}"'", h, /[[:space:]]+/)
      }
      {
        skip = 0
        for (i = 1; i <= n; i++) {
          if (h[i] != "" && index($0, h[i]) > 0) { skip = 1; break }
        }
        if (!skip) print
      }
    ' /etc/hosts >"$tmp"
  else
    : >"$tmp"
  fi
  printf '%s\n' "$line" >>"$tmp"
  sudo cp "$tmp" /etc/hosts
  sudo chmod 644 /etc/hosts
  rm -f "$tmp"
  echo "  /etc/hosts → ${line}"
}

# Allow VRRP (proto 112) from each peer on this host's UFW (no-op if ufw inactive).
_ingress_vip_sync_ufw() {
  local peers="$1"
  local ip
  if ! command -v ufw >/dev/null 2>&1; then
    return 0
  fi
  if ! sudo ufw status 2>/dev/null | grep -qi 'Status: active'; then
    echo "  UFW inactive — skip VRRP rules (enable UFW per docs/rke2install.md)."
    return 0
  fi
  for ip in $peers; do
    [[ -z "$ip" ]] && continue
    if sudo ufw status numbered 2>/dev/null | grep -F "$ip" | grep -Eq '112|vrrp|VRRP'; then
      continue
    fi
    sudo ufw allow from "$ip" proto 112 comment "keepalived-vrrp from cluster" >/dev/null || true
  done
  echo "  UFW: VRRP (proto 112) allowed from cluster node IPs"
}

# Apply kube-system DaemonSet + ConfigMap that runs keepalived (hostNetwork) on every node.
_ingress_vip_apply_daemonset() {
  local vip="$1"
  local peers="$2"
  local vrid="${INGRESS_VIP_VRID:-51}"
  local pass="${INGRESS_VIP_AUTH_PASS:-ragvip01}"
  local tmp peer_env
  tmp="$(mktemp)"
  peer_env="$(echo "$peers" | tr '\n' ' ' | sed 's/[[:space:]]\+/ /g; s/^ //; s/ $//')"
  local fp
  fp="$(printf '%s\n' "$vip" "$peer_env" "$vrid" "$pass" | sha256sum | awk '{print substr($1,1,16)}')"

  # NOTE: run.sh is embedded YAML; keepalived.conf is assembled with echo at runtime.
  cat >"$tmp" <<EOF
apiVersion: v1
kind: ConfigMap
metadata:
  name: ingress-vip-keepalived
  namespace: kube-system
  labels:
    app.kubernetes.io/name: ingress-vip
data:
  run.sh: |
    #!/bin/sh
    set -eu
    VIP="\${INGRESS_VIP}"
    NODE_IP="\${NODE_IP}"
    PEERS="\${PEER_IPS}"
    VRID="\${INGRESS_VIP_VRID}"
    PASS="\${INGRESS_VIP_AUTH_PASS}"
    IFACE=\$(ip -o route show default 2>/dev/null | awk '{print \$5; exit}')
    if [ -z "\$IFACE" ]; then
      IFACE=\$(ip -o link show up | awk -F': ' '\$2 !~ /lo|docker|cni|flannel|cali|veth/ {print \$2; exit}')
    fi
    if [ -z "\$IFACE" ] || [ -z "\$NODE_IP" ] || [ -z "\$VIP" ]; then
      echo "ingress-vip: missing IFACE/NODE_IP/VIP (IFACE=\${IFACE:-} NODE_IP=\${NODE_IP:-} VIP=\${VIP:-})" >&2
      sleep 30
      exit 1
    fi
    idx=0
    prio=100
    for p in \$(echo "\$PEERS" | tr ' ' '\n' | sort -u); do
      [ -z "\$p" ] && continue
      if [ "\$p" = "\$NODE_IP" ]; then
        prio=\$((100 - idx * 10))
        break
      fi
      idx=\$((idx + 1))
    done
    apk add --no-cache keepalived iproute2 util-linux >/dev/null
    # Open VRRP on each node's host UFW (hostPID + privileged nsenter).
    for p in \$(echo "\$PEERS" | tr ' ' '\n' | sort -u); do
      [ -z "\$p" ] && continue
      [ "\$p" = "\$NODE_IP" ] && continue
      nsenter -t 1 -n -m -- sh -c "command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -qi 'Status: active' && ufw allow from \$p proto 112 comment 'keepalived-vrrp from cluster' || true" || true
    done
    mkdir -p /etc/keepalived
    {
      echo "vrrp_instance INGRESS {"
      echo "  state BACKUP"
      echo "  interface \${IFACE}"
      echo "  virtual_router_id \${VRID}"
      echo "  priority \${prio}"
      echo "  advert_int 1"
      echo "  authentication {"
      echo "    auth_type PASS"
      echo "    auth_pass \${PASS}"
      echo "  }"
      echo "  unicast_src_ip \${NODE_IP}"
      echo "  unicast_peer {"
      for p in \$(echo "\$PEERS" | tr ' ' '\n' | sort -u); do
        [ -z "\$p" ] && continue
        [ "\$p" = "\$NODE_IP" ] && continue
        echo "    \${p}"
      done
      echo "  }"
      echo "  virtual_ipaddress {"
      echo "    \${VIP}/24"
      echo "  }"
      echo "}"
    } >/etc/keepalived/keepalived.conf
    echo "ingress-vip: iface=\$IFACE node=\$NODE_IP vip=\$VIP priority=\$prio"
    exec keepalived -n -l -f /etc/keepalived/keepalived.conf
---
apiVersion: apps/v1
kind: DaemonSet
metadata:
  name: ingress-vip
  namespace: kube-system
  labels:
    app.kubernetes.io/name: ingress-vip
spec:
  selector:
    matchLabels:
      app.kubernetes.io/name: ingress-vip
  updateStrategy:
    type: RollingUpdate
    rollingUpdate:
      maxUnavailable: 1
  template:
    metadata:
      labels:
        app.kubernetes.io/name: ingress-vip
      annotations:
        kuloko.io/ingress-vip-config: "${fp}"
    spec:
      hostNetwork: true
      hostPID: true
      dnsPolicy: ClusterFirstWithHostNet
      tolerations:
        - operator: Exists
      containers:
        - name: keepalived
          image: alpine:3.20
          imagePullPolicy: IfNotPresent
          command: ["/bin/sh", "/config/run.sh"]
          env:
            - name: INGRESS_VIP
              value: "${vip}"
            - name: PEER_IPS
              value: "${peer_env}"
            - name: INGRESS_VIP_VRID
              value: "${vrid}"
            - name: INGRESS_VIP_AUTH_PASS
              value: "${pass}"
            - name: NODE_IP
              valueFrom:
                fieldRef:
                  fieldPath: status.hostIP
          securityContext:
            privileged: true
            capabilities:
              add: ["NET_ADMIN", "NET_BROADCAST", "NET_RAW"]
          volumeMounts:
            - name: config
              mountPath: /config
              readOnly: true
          resources:
            requests:
              cpu: 10m
              memory: 32Mi
            limits:
              memory: 64Mi
      volumes:
        - name: config
          configMap:
            name: ingress-vip-keepalived
            defaultMode: 0755
EOF

  kubectl apply -f "$tmp"
  rm -f "$tmp"
  echo "  Applied kube-system/ingress-vip DaemonSet (VIP ${vip})"
  kubectl -n kube-system rollout status ds/ingress-vip --timeout=120s 2>/dev/null \
    || echo "  WARNING: ingress-vip DaemonSet not fully Ready yet (will keep retrying)."
}

# Call from deploy.sh after Traefik / kubeconfig are available.
ensure_ingress_vip() {
  # single-node lab default = cxorkes node IP (no floating keepalived).
  local vip="${INGRESS_VIP:-192.168.50.111}"
  case "${vip}" in
    off|OFF|0|false|FALSE|no|NO)
      echo "  INGRESS_VIP=${vip} — skipping ingress VIP / hosts sync."
      export INGRESS_VIP=""
      return 0
      ;;
  esac
  export INGRESS_VIP="$vip"

  local peers peer_count=0
  peers="$(kubectl get nodes -o jsonpath='{range .items[*]}{range .status.addresses[?(@.type=="InternalIP")]}{.address}{"\n"}{end}{end}' 2>/dev/null | sort -u)"
  if [[ -z "$peers" ]]; then
    echo "ERROR: no node InternalIPs found; cannot configure ingress VIP peers." >&2
    return 1
  fi
  peer_count="$(printf '%s\n' "$peers" | grep -c . || true)"

  # Single node: just point *.rag.local at the node IP — no keepalived DaemonSet.
  if [[ "$peer_count" -le 1 ]]; then
    echo "  [ingress-vip] Single node — hosts → ${vip} (no keepalived)."
    _ingress_vip_sync_hosts "$vip" || return 1
    return 0
  fi

  echo "  [ingress-vip] Ensuring floating VIP ${vip} for *.rag.local..."
  echo "  Cluster node IPs:"
  echo "$peers" | sed 's/^/    /'

  _ingress_vip_apply_daemonset "$vip" "$peers" || return 1
  _ingress_vip_sync_ufw "$peers" || true
  _ingress_vip_sync_hosts "$vip" || return 1

  if ip -br addr 2>/dev/null | grep -q "${vip}"; then
    echo "  VIP ${vip} is on this host right now."
  else
    echo "  VIP ${vip} not on this host (another node holds it, or election still settling)."
  fi
  return 0
}
