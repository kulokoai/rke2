#!/usr/bin/env bash
# shellcheck shell=bash
# Sourced by auto/deploy.sh — builds release/vscode/ on the Ubuntu appliance only.
# A private CA signs the ingress certificate. Windows Root accepts the CA
# (CA:TRUE). The server certificate stays CA:FALSE so TLS verifiers accept it.
# auto/tls.crt is that CA, not the leaf. Private keys never leave the temp dir.

_server_cert_ok() {
  local pem="$1"
  [[ -s "$pem" ]] || return 1
  openssl x509 -in "$pem" -noout >/dev/null 2>&1 || return 1
  openssl verify -trusted "$pem" -partial_chain -purpose sslserver \
    -verify_hostname query.rag.local "$pem" >/dev/null 2>&1
}

_bundle_has_ca() {
  local pem="$1" split c bc
  split="$(mktemp -d)" || return 1
  awk -v d="$split" '
    /-----BEGIN CERTIFICATE-----/ { n++; path=sprintf("%s/%02d.pem", d, n); on=1 }
    on { print >> path }
    /-----END CERTIFICATE-----/ { close(path); on=0 }
  ' "$pem"
  for c in "$split"/*.pem; do
    [[ -f "$c" ]] || continue
    bc="$(openssl x509 -in "$c" -noout -ext basicConstraints 2>/dev/null || true)"
    if [[ "$bc" == *CA:TRUE* ]]; then
      rm -rf "$split"
      return 0
    fi
  done
  rm -rf "$split"
  return 1
}

# Write the CA certificate from a bundle. Returns 1 when the bundle has none.
_write_trust_anchor() {
  local pem="$1" dest="$2" split c bc
  split="$(mktemp -d)" || return 1
  awk -v d="$split" '
    /-----BEGIN CERTIFICATE-----/ { n++; path=sprintf("%s/%02d.pem", d, n); on=1 }
    on { print >> path }
    /-----END CERTIFICATE-----/ { close(path); on=0 }
  ' "$pem"
  for c in "$split"/*.pem; do
    [[ -f "$c" ]] || continue
    bc="$(openssl x509 -in "$c" -noout -ext basicConstraints 2>/dev/null || true)"
    if [[ "$bc" == *CA:TRUE* ]]; then
      cp "$c" "$dest"
      rm -rf "$split"
      return 0
    fi
  done
  rm -rf "$split"
  return 1
}

# Private CA plus a CA:FALSE server certificate. Written only under $dest
# (a temp dir). auto/deploy.sh calls this; the compose/ Docker install does not.
_generate_appliance_cert() {
  local dest="$1"
  local sans="DNS:query.rag.local,DNS:files.rag.local,DNS:qdrant.rag.local,DNS:ollama.rag.local,DNS:docling.rag.local,DNS:nodered.rag.local"
  mkdir -p "$dest" || return 1
  (
    cd "$dest" || exit 1
    umask 077
    openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -sha256 \
      -keyout ca.key -out ca.crt -subj "/CN=Kuloko Appliance CA" \
      -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
      -addext "keyUsage=critical,keyCertSign,cRLSign" \
      -addext "nameConstraints=critical,permitted;DNS:rag.local" \
      -addext "subjectKeyIdentifier=hash"
    openssl req -newkey rsa:2048 -nodes -sha256 \
      -keyout server.key -out server.csr -subj "/CN=query.rag.local"
    cat > server.ext <<EOF
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=${sans}
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid
EOF
    openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial \
      -days 825 -sha256 -extfile server.ext -out server.leaf.crt
    # Ingress secret: server certificate first, then the CA.
    cat server.leaf.crt ca.crt > server.crt
    rm -f server.csr server.ext ca.srl
    chmod 644 ca.crt server.crt
  ) || {
    echo "ERROR: Could not generate the appliance CA and server certificate."
    return 1
  }
}

_create_rag_tls_secret() {
  local issued="$1"
  # Create, never apply: a concurrent deploy that already created rag-tls must not be overwritten.
  kubectl -n rag create secret tls rag-tls \
    --cert="$issued/server.crt" --key="$issued/server.key"
}

ensure_appliance_tls() (
  local repo_root="$1"
  local existing tls_dir current
  # An empty successful response means NotFound; permission/API errors must fail.
  existing="$(kubectl -n rag get secret rag-tls --ignore-not-found -o name)" || return 1
  tls_dir="$(mktemp -d "$repo_root/auto/.appliance-tls.XXXXXX")" || return 1
  # shellcheck disable=SC2064
  trap "rm -rf $(printf '%q' "$tls_dir")" EXIT
  umask 077
  if [[ -z "$existing" ]]; then
    echo "  Creating appliance CA and server certificate for *.rag.local ..."
    _generate_appliance_cert "$tls_dir/issued" || return 1
    _create_rag_tls_secret "$tls_dir/issued" || return 1
  else
    current="$tls_dir/current.crt"
    if ! kubectl -n rag get secret rag-tls -o jsonpath='{.data.tls\.crt}' | base64 -d > "$current"; then
      echo "ERROR: Cannot read rag/rag-tls."
      return 1
    fi
    # Windows Root needs a CA certificate. The secret often holds only the
    # server leaf (self-signed, or signed by a CA that was not kept in the
    # secret). Replace that. A bundle that already contains a CA, or a
    # certificate this check does not consider valid, is left in place.
    if _server_cert_ok "$current" && ! _bundle_has_ca "$current"; then
      echo "  Replacing server certificate with a private CA..."
      _generate_appliance_cert "$tls_dir/issued" || return 1
      kubectl -n rag delete secret rag-tls || return 1
      _create_rag_tls_secret "$tls_dir/issued" || return 1
    fi
  fi
  export_windows_tls_certificate "$repo_root"
)
export_windows_tls_certificate() {
  local repo_root="$1"
  local cert_tmp anchor
  cert_tmp="$(mktemp "$repo_root/auto/.windows-tls.XXXXXX")" || return 1

  # Read only the public certificate, never the secret's private key.
  if ! kubectl -n rag get secret rag-tls -o jsonpath='{.data.tls\.crt}' | base64 -d > "$cert_tmp"; then
    echo "ERROR: Cannot export the public certificate from rag/rag-tls."
    echo "  Provision the appliance TLS secret first; existing CA-issued secrets are not replaced."
    rm -f "$cert_tmp"
    return 1
  fi
  if ! _server_cert_ok "$cert_tmp"; then
    echo "ERROR: rag/rag-tls must contain a currently valid server certificate for query.rag.local."
    echo "  Have the administrator repair the TLS secret, then rerun deployment."
    rm -f "$cert_tmp"
    return 1
  fi
  # Windows Trusted Root requires CA:TRUE. Export that certificate when the
  # secret carries the chain; otherwise export the server certificate as-is.
  anchor="$repo_root/auto/tls.crt"
  if _write_trust_anchor "$cert_tmp" "$anchor.tmp$$"; then
    chmod 644 "$anchor.tmp$$"
    mv -f "$anchor.tmp$$" "$anchor"
    rm -f "$cert_tmp"
  else
    chmod 644 "$cert_tmp"
    mv -f "$cert_tmp" "$anchor"
  fi
  echo "  Public trust certificate exported: $repo_root/auto/tls.crt"
}

package_windows_install_kit() {
  local repo_root="$1"
  local kit="$repo_root/release/vscode"
  local host_ip="${GBOX_WINDOWS_HOST_IP:-}"
  if [[ -z "$host_ip" ]]; then
    host_ip="$(hostname -I | awk '{print $1}')"
    echo "  GBOX_WINDOWS_HOST_IP unset: using appliance address $host_ip."
    echo "  If Windows connects through a router, set GBOX_WINDOWS_HOST_IP to its LAN IP."
  fi
  if [[ -z "$host_ip" || "$host_ip" == *[!0-9a-fA-F.:]* ]]; then
    echo "ERROR: GBOX_WINDOWS_HOST_IP must be a router/appliance IP address."
    return 1
  fi
  if [[ ! -s "$repo_root/auto/tls.crt" ||
        ! -f "$kit/gbox2-vscode.vsix" ||
        ! -f "$kit/gbox2-mcp/dist/index.js" ||
        ! -d "$kit/gbox2-mcp/node_modules" ||
        ! -f "$kit/gbox2-mcp/package.json" ]]; then
    echo "ERROR: Windows kit prerequisites are missing. Export TLS and build VS Code artifacts first."
    return 1
  fi
  cp "$repo_root/auto/tls.crt" "$kit/tls.crt"
  cp "$repo_root/scripts/windows-trust-rag-tls.ps1" "$kit/windows-trust-rag-tls.ps1"
  printf '%s  query.rag.local\n\nhttps://query.rag.local:7443\n' "$host_ip" > "$kit/SETUP-NOTES.txt"
  echo "  Windows install kit ready: $kit/"
  echo "  Copy its contents to C:\\gbox2\\ on Windows."
  echo "  Verify SETUP-NOTES.txt IP and router TCP 7443 -> appliance TCP 443."
}

vscode_npm_env() {
  export CI=true
  export npm_config_update_notifier=false
  export NPM_CONFIG_FUND=false
  export NPM_CONFIG_AUDIT=false
  export NPM_CONFIG_LOGLEVEL="${NPM_CONFIG_LOGLEVEL:-error}"
  # Lab uplinks to registry.npmjs.org often ETIMEDOUT; that then surfaces as
  # npm's bogus "Exit handler never called!". Give fetches more time/retries.
  export npm_config_fetch_retries="${npm_config_fetch_retries:-5}"
  export npm_config_fetch_retry_mintimeout="${npm_config_fetch_retry_mintimeout:-20000}"
  export npm_config_fetch_retry_maxtimeout="${npm_config_fetch_retry_maxtimeout:-120000}"
  export npm_config_fetch_timeout="${npm_config_fetch_timeout:-300000}"
  export npm_config_maxsockets="${npm_config_maxsockets:-3}"
}

npm_install_quiet() {
  # npm sometimes dies with "Exit handler never called!" after registry
  # ETIMEDOUT / corrupt cache / half-written node_modules. Retry with a clean tree.
  vscode_npm_env
  local attempt rc=1
  for attempt in 1 2 3; do
    rc=0
    if [[ -f package-lock.json ]]; then
      npm ci --no-fund --no-audit --no-progress "$@" || rc=$?
    else
      npm install --no-fund --no-audit --no-progress "$@" || rc=$?
    fi
    if [[ $rc -eq 0 ]]; then
      return 0
    fi
    echo "  WARNING: npm install failed (attempt ${attempt}/3, exit ${rc}). Cleaning and retrying..." >&2
    rm -rf node_modules
    npm cache clean --force >/dev/null 2>&1 || true
    sleep $((attempt * 5))
  done
  echo "ERROR: npm install failed after 3 attempts in $(pwd)." >&2
  echo "  Cause is usually registry.npmjs.org timeouts (see ETIMEDOUT in ~/.npm/_logs)." >&2
  echo "  Probe:  curl -I --max-time 20 https://registry.npmjs.org/" >&2
  echo "  Retry:  rm -rf node_modules && npm cache clean --force && npm ci" >&2
  echo "  Or skip VS Code kit for now: SKIP_VSCODE_ARTIFACTS=1 ./auto/deploy.sh" >&2
  return "$rc"
}

ensure_host_nodejs() {
  if command -v node &>/dev/null && command -v npm &>/dev/null; then
    local major
    major="$(node -p 'process.versions.node.split(".")[0]')"
    if [[ "$major" -ge 20 ]]; then
      echo "  node $(node -v)  npm $(npm -v)"
      return 0
    fi
    echo "  Node.js $(node -v) is too old (need 20+)."
  fi

  if [[ "${OFFLINE_DEPLOY:-}" == "1" || "${OFFLINE:-}" == "1" ]]; then
    echo "ERROR: Node.js 20+ and npm must be installed on this Ubuntu host before offline deploy."
    echo "  Example (while online): curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -"
    echo "                         sudo apt-get install -y nodejs"
    exit 1
  fi

  if ! command -v apt-get &>/dev/null; then
    echo "ERROR: apt-get not found; install Node.js 20+ and npm on Ubuntu."
    exit 1
  fi

  echo "  Installing Node.js 22.x (NodeSource) on Ubuntu..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y nodejs
  echo "  node $(node -v)  npm $(npm -v)"
}

package_vscode_extension() {
  local ext_dir="$1"
  local out_vsix="$2"
  local vsce_bin="$ext_dir/node_modules/.bin/vsce"
  local out_abs

  if [[ ! -x "$vsce_bin" ]]; then
    echo "ERROR: vsce not found at $vsce_bin (npm install in vscode-gbox2 failed)."
    exit 1
  fi

  out_abs="$(cd "$(dirname "$out_vsix")" && pwd)/$(basename "$out_vsix")"
  vscode_npm_env
  # vsce reads package.json from cwd — must run inside integrations/vscode-gbox2.
  (
    cd "$ext_dir"
    "$vsce_bin" package \
      --no-dependencies \
      --allow-missing-repository \
      --allow-unused-files-pattern \
      --allow-star-activation \
      --skip-license \
      -o "$out_abs"
  )
}

build_vscode_artifacts() {
  local repo_root="${1:-}"
  if [[ -z "$repo_root" ]]; then
    echo "ERROR: build_vscode_artifacts requires repo root."
    exit 1
  fi

  local release_vscode="$repo_root/release/vscode"
  local mcp_dir="$repo_root/integrations/gbox2-mcp"
  local ext_dir="$repo_root/integrations/vscode-gbox2"
  local mcp_entry="$release_vscode/gbox2-mcp/dist/index.js"
  local out_vsix="$release_vscode/gbox2-vscode.vsix"

  if [[ ! -f "$mcp_dir/package.json" || ! -f "$ext_dir/package.json" ]]; then
    echo "ERROR: Missing integrations/gbox2-mcp or integrations/vscode-gbox2 under $repo_root"
    exit 1
  fi

  ensure_host_nodejs
  vscode_npm_env

  echo "  Building → $release_vscode (Ubuntu host)"
  rm -rf "$release_vscode/gbox2-mcp" "$out_vsix"
  mkdir -p "$release_vscode/gbox2-mcp/dist"
  rm -rf "$ext_dir/mcp"
  mkdir -p "$ext_dir/mcp/dist"

  echo "  [vscode 1/4] gbox2-mcp..."
  (cd "$mcp_dir" && npm_install_quiet && npm run build)
  cp "$mcp_dir/package.json" "$release_vscode/gbox2-mcp/"
  cp -r "$mcp_dir/dist/"* "$release_vscode/gbox2-mcp/dist/"
  cp -r "$mcp_dir/node_modules" "$release_vscode/gbox2-mcp/node_modules"
  cp "$mcp_dir/package.json" "$ext_dir/mcp/"
  cp -r "$mcp_dir/dist/"* "$ext_dir/mcp/dist/"
  cp -r "$mcp_dir/node_modules" "$ext_dir/mcp/node_modules"

  echo "  [vscode 2/4] vscode-gbox2 extension..."
  (cd "$ext_dir" && npm_install_quiet && npm run build)

  echo "  [vscode 3/4] VSIX (non-interactive vsce)..."
  package_vscode_extension "$ext_dir" "$out_vsix"
  if [[ ! -f "$out_vsix" ]]; then
    echo "ERROR: VSIX not created at $out_vsix"
    exit 1
  fi

  echo "  [vscode 4/4] verify..."
  if [[ ! -f "$mcp_entry" ]]; then
    echo "ERROR: MCP entry missing: $mcp_entry"
    exit 1
  fi

  echo "  VS Code artifacts OK:"
  echo "    $out_vsix"
  echo "    $release_vscode/gbox2-mcp/"
}
