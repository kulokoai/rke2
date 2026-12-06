# CXO on single-node RKE2 on Proxmox

This runbook builds a **single-node** RKE2 cluster on `cxorkes` with GPU passthrough for the Kuloko RAG stack. There is one control-plane + etcd server; no second server, no agents, and no keepalived VIP.

Follow the sections **in order**. Each section assumes the previous ones are done.

**Lab topology:**

| Role | Hostname | IP | Notes |
|------|----------|-----|--------|
| Proxmox | `cxoprox` | `192.168.50.100` | Hypervisor; VFIO bind only (no host NVIDIA driver) |
| RKE2 server | `cxorkes` | `192.168.50.111` | Proxmox VM ID `111`; control-plane, etcd, GPU |
| Gateway | — | `192.168.50.1` | Router; not a cluster node |

- GPU: ZOTAC GeForce RTX 3060 on `cxoprox` PCI `01:00` → passthrough to `cxorkes` (`10de:2503` + audio `10de:228e`).
- `*.rag.local`: resolve to **`192.168.50.111`** on workstations and on `cxorkes` (`/etc/hosts`). Traefik terminates HTTPS on that node IP.
- Deploy overrides (see end): `NVIDIA_GPU_NODE=cxorkes`, `INGRESS_VIP=192.168.50.111`.

**Steps:**

1. Proxmox host VFIO + guest VM shape (GPU passthrough) — before Ubuntu if building new.
2. Install Ubuntu Server (LUKS encryption).
3. Configure LUKS auto-unlock (optional, strongly recommended).
4. SSH from Windows.
5. Static IP (`192.168.50.111/24`) — VM must already be `q35`.
6. Disable swap.
7. Update + install base tools.
8. GitHub SSH key (optional).
9. Mount the `/data` disk.
10. Ubuntu firewall (optional, lab-scoped UFW).
11. Install RKE2 (single server).
12. Generate self-signed cert + `rag` namespace TLS secret.
13. NVIDIA driver, container toolkit, RuntimeClass, device plugin, smoke test.
14. Final post-install verification.
15. Deploy Kuloko (`./auto/deploy.sh`) from the `single` branch checkout.

---

## Proxmox NVIDIA GPU passthrough

Skip only if the node is bare metal.

Do **not** install NVIDIA drivers on the Proxmox host. The host binds the GPU to `vfio-pci` and attaches it to the VM. Guest drivers come later in **Nvidia support**.

### 1. BIOS

On the physical machine: enable IOMMU (**VT-d** on Intel, **AMD-Vi** on AMD) and virtualization (**VT-x** / AMD-V). Boot Proxmox.

### 2. Enable IOMMU in Proxmox

On `cxoprox`:

```
vim /etc/default/grub
```

Set one of (keep any other existing flags):

```
# Intel
GRUB_CMDLINE_LINUX_DEFAULT="quiet intel_iommu=on iommu=pt"
# AMD
GRUB_CMDLINE_LINUX_DEFAULT="quiet amd_iommu=on iommu=pt"
```

```
update-grub
reboot
```

After reboot:

```
dmesg | grep -e DMAR -e IOMMU -e AMD-Vi
```

Expect IOMMU enabled / remapping on.

### 3. Read THIS host's GPU IDs

```
lspci -nn | grep -i nvidia
```

On `cxoprox`:

```
01:00.0 ... GA106 [GeForce RTX 3060] [10de:2503]
01:00.1 ... Audio Controller [10de:228e]
```

Capture into variables (do not hand-copy IDs from memory):

```
NVIDIA_VFIO_IDS=$(lspci -n | awk '/10de:/ {print $3}' | paste -sd, -)
NVIDIA_PCI_SLOT=$(lspci -nn | grep -iE 'VGA compatible controller|3D controller' | grep -i nvidia | awk '{print $1}' | head -1 | sed 's/\.[0-9a-f]$//')
echo "NVIDIA_VFIO_IDS=$NVIDIA_VFIO_IDS"
echo "NVIDIA_PCI_SLOT=$NVIDIA_PCI_SLOT"
```

Must print:

```
NVIDIA_VFIO_IDS=10de:2503,10de:228e
NVIDIA_PCI_SLOT=01:00
```

If `NVIDIA_VFIO_IDS` is empty, stop.

### 4. Bind the GPU to vfio-pci (Proxmox host only)

```
tee /etc/modules-load.d/vfio.conf >/dev/null <<'EOF'
vfio
vfio_iommu_type1
vfio_pci
EOF

tee /etc/modprobe.d/blacklist-nvidia-nouveau.conf >/dev/null <<'EOF'
blacklist nouveau
blacklist nvidia
blacklist nvidiafb
blacklist nvidia_drm
EOF

echo 'softdep nouveau pre: vfio-pci' | tee /etc/modprobe.d/softdep-nouveau.conf

# re-run the NVIDIA_VFIO_IDS= line from step 3 if this is a new shell
test -n "$NVIDIA_VFIO_IDS" || exit 1
tee /etc/modprobe.d/vfio.conf >/dev/null <<EOF
options vfio-pci ids=${NVIDIA_VFIO_IDS} disable_vga=1
EOF
cat /etc/modprobe.d/vfio.conf

update-initramfs -u -k all
reboot
```

(`No /etc/kernel/proxmox-boot-uuids found, skipping ESP sync` is normal on GRUB installs.)

After reboot, both functions must show `vfio-pci`:

```
lspci -nnk | grep -A3 -i nvidia
```

Expected:

```
01:00.0 ... [10de:2503]
        Kernel driver in use: vfio-pci
01:00.1 ... [10de:228e]
        Kernel driver in use: vfio-pci
```

If `Kernel driver in use: vfio-pci` is missing, fix steps 3–4 and reboot again.

### 5. Guest VM hardware — build it right the first time

GPU passthrough needs **q35**, **OVMF**, **cpu: host**, and **hostpci0** on the VM **before** you install Ubuntu.

If the VM is already `q35` when Ubuntu is installed, the NIC name is stable: set static IP once in **Static IP** after install. You do **not** need a “restore IP” step.

Do not install Ubuntu on default `i440fx` and later switch to `q35` — that renames the VirtIO NIC and breaks netplan. Shape the VM with the config below, **then** install Ubuntu.

#### Create / shape VM 111 before Ubuntu

In the UI: BIOS **OVMF**, Machine **q35**, CPU **host**, SCSI VirtIO, NIC VirtIO on `vmbr0`, then **Add → PCI Device** for `0000:01:00` (All Functions, PCI-Express, ROM-Bar, Primary GPU off).

Or stop the empty VM and write `/etc/pve/qemu-server/111.conf`:

```
boot: order=scsi0;ide2;net0
cores: 12
cpu: x86-64-v2-AES
ide2: sda2tfs:iso/ubuntu-24.04.4-live-server-amd64.iso,media=cdrom,size=3325654K
memory: 45
meta: creation-qemu=11.1.3,ctime=1796559047,rtime=1796559047725,uid=aozeqnu65adcehhg2dp7
name: cxorkes
net0: virtio=BC:24:11:68:B5:F6,bridge=vmbr0,firewall=1
numa: 0
ostype: l26
scsi0: local-lvm:vm-111-disk-0,iothread=1,size=500G
scsihw: virtio-scsi-single
smbios1: uuid=5dd86cfc-a6ab-4517-9866-a957ccc7f6ff
sockets: 1
vmgenid: 4b1c2c7d-6c9b-4900-9a84-0b6eeb564f95
bios: ovmf
boot: order=scsi0;ide2;net0
hostpci0: 0000:01:00,pcie=1
machine: q35
```

Must differ from a stock create dialog: `cpu: host` (not `x86-64-v2-AES`), `machine: q35`, `hostpci0: 0000:01:00,pcie=1`, `name: cxorkes`, `sockets: 1`, `numa: 0`.

Verify, then start and install Ubuntu from the ISO:

```
grep -E '^(machine|cpu|hostpci|bios|name|numa|sockets):' /etc/pve/qemu-server/111.conf
qm start 111
```

---

## Ubuntu OS

### Install ubuntu 24.04
Run Ubuntu 24.04 graphic install with defaults except:
- Ethernet manual 192.168.50.111 
- disk device ubuntu-lv change to full capacity
- name: Mike Rosen
- server name: cxorkes
- username: rag
- password; domaind
- 



- **Proxmox:** attach Ubuntu Server 24.04.x ISO and boot (VM already **q35** / OVMF / **cpu host**). **Bare metal:** USB via Rufus; enable TPM 2.0 if you plan TPM auto-unlock later.
- Connect Ethernet / ensure `vmbr0` has upstream network.
- During install:
  - Hostname: **`cxorkes`**
  - Storage: **Use an entire disk** → **LVM group** + tick **Encrypt the LVM group with LUKS**. Keep the recovery passphrase safe.
  - **Install OpenSSH server**
  - OS user: **`rag`**
- After first boot, verify LUKS:

```
lsblk -o NAME,FSTYPE,SIZE,TYPE,MOUNTPOINT
sudo blkid | grep crypto_LUKS
```

You should see `crypto_LUKS` feeding an LVM PV. Without it, **Configure LUKS auto-unlock** will not apply.
- Do not commit disk or user passwords to this repo.

---

## Configure LUKS auto-unlock

Goal: skip the on-console passphrase at every boot. **Option A** below is documented; keep the installer passphrase as fallback in a password manager — do not `luksRemoveKey` on it.

### Option A — Keyfile in initramfs

The keyfile is embedded in initramfs on unencrypted `/boot`, so anyone with `/boot` can unlock the volume. Acceptable for lab “convenient reboots.”

#### A.1 Create a random keyfile

```
sudo install -d -m 0700 /etc/cryptsetup-keys.d
sudo dd if=/dev/urandom of=/etc/cryptsetup-keys.d/cryptroot.key bs=512 count=8
sudo chmod 0400 /etc/cryptsetup-keys.d/cryptroot.key
sudo chown root:root /etc/cryptsetup-keys.d/cryptroot.key
```

#### A.2 Add the keyfile as a new LUKS slot

Replace `/dev/sdb3` with your LUKS partition from `lsblk`:

```
sudo cryptsetup luksAddKey /dev/sdb3 /etc/cryptsetup-keys.d/cryptroot.key
sudo cryptsetup luksDump /dev/sdb3 | grep -E 'Keyslot|^[[:space:]]*[0-9]+:'
```

Expect at least two populated keyslots.

#### A.3 Point /etc/crypttab at the keyfile

```
sudo vim /etc/crypttab
```

Example:

```
dm_crypt-0  UUID=11111111-2222-3333-4444-555555555555  /etc/cryptsetup-keys.d/cryptroot.key  luks,discard
```

#### A.4 Embed the keyfile into the initramfs

```
echo 'KEYFILE_PATTERN="/etc/cryptsetup-keys.d/*.key"' | sudo tee -a /etc/cryptsetup-initramfs/conf-hook
echo 'UMASK=0077' | sudo tee -a /etc/initramfs-tools/initramfs.conf
sudo update-initramfs -u -k all
sudo lsinitramfs /boot/initrd.img-$(uname -r) | grep cryptroot.key
```

#### A.5 Reboot and confirm no prompt

```
sudo reboot
```

#### A.6 Rollback (Option A)

```
sudo sed -i 's#/etc/cryptsetup-keys.d/cryptroot.key#none#' /etc/crypttab
sudo update-initramfs -u -k all
```

---

## Configure Workstation Connectivity

### Prepare Ubuntu

If OpenSSH was installed during setup, note the IP from `ip a`. Otherwise:

```
sudo apt update
sudo apt install -y openssh-server
sudo systemctl enable --now ssh
ip a
```

Passwordless sudo for `rag`:

```
sudo visudo -f /etc/sudoers.d/rag
```

Add:

```
rag ALL=(ALL) NOPASSWD: ALL
```

```
sudo chmod 440 /etc/sudoers.d/rag
```

From Windows (use DHCP IP until static IP is set):

```
ssh rag@<dhcp-ip>
```

### Configure Windows SSH

PowerShell (not elevated):

```
ssh-keygen -t ed25519 -C "mrosen@kuloko.ai"
type $env:USERPROFILE\.ssh\id_ed25519.pub
```

On Ubuntu:

```
mkdir -p ~/.ssh
echo "ssh-ed25519 AAAA...REPLACE_WITH_YOUR_KEY... mike@windows" >> ~/.ssh/authorized_keys
chmod 700 ~/.ssh
chmod 600 ~/.ssh/authorized_keys
```

Test:

```
ssh -i .\.ssh\id_ed25519 rag@<dhcp-ip>
```

Stale host key after rebuild:

```
ssh-keygen -R 192.168.50.111
```

On Ubuntu, ensure pubkey auth in `/etc/ssh/sshd_config`:

```
PubkeyAuthentication yes
AuthorizedKeysFile     .ssh/authorized_keys .ssh/authorized_keys2
PasswordAuthentication yes
```

Then `sudo systemctl restart ssh`.

### Static IP

Find the wired interface (`enp4s0`, `enp3s0`, etc.):

```
ip -br link
```

```
sudo mv /etc/netplan/50-cloud-init.yaml /etc/netplan/50-cloud-init.yaml.bak
sudo vim /etc/netplan/01-manager-all.yaml
```

Replace `enp4s0` with your interface. Address **`192.168.50.111/24`**, gateway **`192.168.50.1`**:

```
network:
  version: 2
  renderer: networkd
  ethernets:
    enp4s0:
      dhcp4: no
      addresses:
        - 192.168.50.111/24
      routes:
        - to: default
          via: 192.168.50.1
      nameservers:
        addresses:
          - 1.1.1.1
          - 8.8.8.8
```

```
sudo chown root:root /etc/netplan/01-manager-all.yaml
sudo chmod 600 /etc/netplan/01-manager-all.yaml
sudo netplan generate
sudo netplan apply
```

Reconnect:

```
ssh -i .\.ssh\id_ed25519 rag@192.168.50.111
```

On Windows, add the same `*.rag.local` line as on the server (see **Generate a self-signed cert**) so browsers hit `https://query.rag.local` on `.111`.

---

## Ubuntu Configuration

### Disable swap

Kubernetes expects swap off:

```
sudo swapoff -a
sudo sed -i '/ swap / s/^/#/' /etc/fstab
free -h
sudo swapon --show
```

### Tools and updates

Stay on 24.04 — do **not** `do-release-upgrade`.

```
sudo apt update
sudo apt -y dist-upgrade -o APT::Get::Always-Include-Phased-Updates=true
sudo apt -y install net-tools curl vim git jq apparmor apparmor-utils
sudo apt -y autoremove
sudo apt -y autoclean
if [ -f /var/run/reboot-required ]; then echo 'reboot required'; sudo reboot; fi
```

### Setup public key for GitHub (optional)

```
ssh-keygen -t ed25519 -C "rag@cxorkes"
cat ~/.ssh/id_ed25519.pub
```

Add at https://github.com/settings/keys, then:

```
ssh -T git@github.com
```

### Configure /data disk

Identify the **data** disk (not the LUKS system disk):

```
lsblk -o NAME,SIZE,TYPE,FSTYPE,MOUNTPOINT
DATA_DISK=/dev/sda          # <-- change if needed
lsblk "$DATA_DISK"
```

Wipes the disk:

```
sudo wipefs -a "$DATA_DISK"
sudo parted "$DATA_DISK" --script mklabel gpt
sudo parted "$DATA_DISK" --script mkpart primary ext4 0% 100%
sudo mkfs.ext4 "${DATA_DISK}1"
sudo mkdir -p /data
sudo blkid "${DATA_DISK}1"
```

Add to `/etc/fstab` with **your** UUID:

```
UUID=<your-uuid>  /data  ext4  defaults  0  2
```

```
sudo systemctl daemon-reload
sudo mount -a
df -h | grep /data
```

### Confirm the GPU is visible in the guest

After SSH works and static IP is set:

```
lspci -nnk | grep -A3 -i nvidia
```

You must see the RTX 3060. If missing, fix Proxmox VFIO / `hostpci0` before guest NVIDIA steps.

Detach the Ubuntu ISO when done (`ide2` / boot order).

---

## Ubuntu firewall (optional)

Do **not** open cluster ports to the internet. On a single node, allow admin and ingress only from the lab LAN. RKE2 Canal can conflict with overly broad UFW rules; if pods fail networking after enabling UFW, try `sudo ufw disable` and refine rules.

```
LAB="192.168.50.0/24"

sudo ufw --force reset
sudo ufw default deny incoming
sudo ufw default allow outgoing

sudo ufw allow from "$LAB" to any port 22 proto tcp comment "ssh from lab"
sudo ufw allow from "$LAB" to any port 6443 proto tcp comment "kubectl from lab"
sudo ufw allow from "$LAB" to any port 443 proto tcp comment "ingress-https from lab"

sudo ufw enable
sudo ufw status numbered
```

Postgres, Node-RED, and other services stay on ClusterIP / Ingress — do **not** open NodePorts such as `30432` or `1880`.

---

## Install RKE2 (single server)

Install and start the control plane on `cxorkes`:

```
sudo mkdir -p /etc/rancher/rke2
sudo tee /etc/rancher/rke2/config.yaml >/dev/null <<'EOF'
tls-san:
  - 192.168.50.111
  - cxorkes
EOF
# If channel lookup fails, pin a version, e.g.:
#   curl -sfL https://get.rke2.io | sudo env INSTALL_RKE2_VERSION=v1.37.3+rke2r1 sh -
curl -sfL https://get.rke2.io | sudo env sh -
sudo systemctl enable rke2-server.service
sudo systemctl start rke2-server.service
sudo systemctl status rke2-server
```

Follow startup if needed:

```
sudo journalctl -u rke2-server -f
```

```
/usr/local/bin/rke2 --version
```

Kubeconfig and PATH:

```
mkdir -p ~/.kube
sudo cp /etc/rancher/rke2/rke2.yaml ~/.kube/config
sudo chown $USER:$USER ~/.kube/config
chmod 600 ~/.kube/config
echo 'export PATH=$PATH:/var/lib/rancher/rke2/bin' >> ~/.bashrc
echo 'export KUBECONFIG=$HOME/.kube/config' >> ~/.bashrc
export PATH=$PATH:/var/lib/rancher/rke2/bin
export KUBECONFIG=$HOME/.kube/config
kubectl get nodes -o wide
```

Expected: one node **`cxorkes`**, `STATUS Ready`, roles include `control-plane`.

Do **not** run `chown -R` / `chmod -R` on `/var/lib/rancher`.

---

## Generate a self-signed cert

Point `*.rag.local` at the node IP **`192.168.50.111`** (single-node; no floating VIP).

On `cxorkes`:

```
sudo vim /etc/hosts
```

Append (same line on Windows workstations):

```
192.168.50.111  query.rag.local qdrant.rag.local ollama.rag.local docling.rag.local files.rag.local nodered.rag.local
```

Use hostnames in the browser (`https://query.rag.local`), not raw IPs, so the cert SANs match.

### Create a TLS secret

```
mkdir -p ~/certs && cd ~/certs
openssl req -x509 -nodes -days 365 -newkey rsa:2048 \
  -keyout tls.key -out tls.crt \
  -subj "/CN=rag.local" \
  -addext "subjectAltName=DNS:query.rag.local,DNS:qdrant.rag.local,DNS:ollama.rag.local,DNS:docling.rag.local,DNS:files.rag.local,DNS:nodered.rag.local"

kubectl create ns rag --dry-run=client -o yaml | kubectl apply -f -
kubectl -n rag delete secret rag-tls --ignore-not-found
kubectl -n rag create secret tls rag-tls --cert=tls.crt --key=tls.key
kubectl -n rag get secret rag-tls
```

Keep `~/certs/` for importing trust into browsers.

---

## Nvidia support

If this is a Proxmox VM, complete **Proxmox NVIDIA GPU passthrough** and guest `lspci` before this section.

1. NVIDIA driver + reboot → `nvidia-smi`
2. NVIDIA Container Toolkit
3. RKE2 containerd nvidia runtime → restart `rke2-server`
4. `nvidia` RuntimeClass
5. Device plugin with `runtimeClassName: nvidia`
6. Test pod

### 1. Install the NVIDIA driver

```
sudo apt update
sudo apt install -y linux-headers-$(uname -r) build-essential dkms
ubuntu-drivers devices
sudo ubuntu-drivers install
sudo reboot
```

After reconnect:

```
nvidia-smi
lsmod | grep nvidia
lspci -nnk | grep -A3 NVIDIA
```

`nvidia-smi` must work before continuing.

### 2. Install the NVIDIA container toolkit

```
curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey \
  | sudo gpg --dearmor -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
curl -s -L https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list \
  | sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#g' \
  | sudo tee /etc/apt/sources.list.d/nvidia-container-toolkit.list
sudo apt update
sudo apt install -y nvidia-container-toolkit
which nvidia-container-runtime
```

### 3. Configure RKE2 containerd for NVIDIA

```
sudo nvidia-ctk runtime configure --runtime=containerd \
  --config=/var/lib/rancher/rke2/agent/etc/containerd/config.toml
sudo systemctl restart rke2-server
sleep 30
sudo systemctl is-active rke2-server
kubectl get nodes -o wide
sudo grep -nE 'nvidia|nvidia-container-runtime' \
  /var/lib/rancher/rke2/agent/etc/containerd/config.toml
```

RKE2 may regenerate `config.toml` on restart; if the nvidia block disappears, re-run `nvidia-ctk` and restart.

RKE2 containerd socket (for GPU Operator or tooling):

```
/run/k3s/containerd/containerd.sock
```

### 4. Create the nvidia RuntimeClass

```
kubectl apply -f - <<'EOF'
apiVersion: node.k8s.io/v1
kind: RuntimeClass
metadata:
  name: nvidia
handler: nvidia
EOF
kubectl get runtimeclass nvidia
```

### 5. Install the NVIDIA device plugin

The DaemonSet pod must use the nvidia runtime:

```
kubectl apply -f https://raw.githubusercontent.com/NVIDIA/k8s-device-plugin/v0.17.0/deployments/static/nvidia-device-plugin.yml
kubectl -n kube-system patch ds nvidia-device-plugin-daemonset \
  --type=merge -p '{"spec":{"template":{"spec":{"runtimeClassName":"nvidia"}}}}'
kubectl -n kube-system rollout status ds/nvidia-device-plugin-daemonset --timeout=120s
kubectl -n kube-system logs ds/nvidia-device-plugin-daemonset --tail=20
kubectl get nodes -o jsonpath='{.items[0].status.capacity}' ; echo
```

Expect `Registered device plugin for 'nvidia.com/gpu'` and `"nvidia.com/gpu":"1"`.

### 6. Test pod
```bash
mkdir ~/test
cd ~test
vim nvidia-test-pod.yaml
```

`nvidia-test-pod.yaml`:

```
apiVersion: v1
kind: Pod
metadata:
  name: nvidia-smi
spec:
  runtimeClassName: nvidia
  restartPolicy: Never
  containers:
  - name: nvidia-smi
    image: nvidia/cuda:12.4.1-base-ubuntu22.04
    command: ["nvidia-smi"]
    resources:
      limits:
        nvidia.com/gpu: 1
```

```
kubectl delete pod nvidia-smi --ignore-not-found
kubectl apply -f nvidia-test-pod.yaml
kubectl wait --for=jsonpath='{.status.phase}'=Succeeded pod/nvidia-smi --timeout=120s
kubectl logs pod/nvidia-smi
kubectl delete pod nvidia-smi --ignore-not-found
```

### 7. End-to-end verification checklist

```
nvidia-smi | head -3
which nvidia-container-runtime
sudo systemctl is-active rke2-server
kubectl get nodes -o wide
sudo grep -nE 'nvidia-container-runtime' \
  /var/lib/rancher/rke2/agent/etc/containerd/config.toml
kubectl get runtimeclass nvidia
kubectl -n kube-system get ds nvidia-device-plugin-daemonset
kubectl get nodes -o jsonpath='{.items[0].status.capacity.nvidia\.com/gpu}{"\n"}'
```

### Troubleshooting

- **UFW + NotReady / CNI:** `sudo ufw disable` to test; Canal is sensitive to broad host firewall rules.
- **Missing nvidia in containerd after restart:** re-run step 3.
- **Device plugin, no GPU capacity:** patch DaemonSet `runtimeClassName: nvidia`.
- **Pod without GPU:** add `runtimeClassName: nvidia` to the workload.
- **GPU Operator:** alternative per RKE2 docs (`CONTAINERD_SOCKET=/run/k3s/containerd/containerd.sock`).

### Quick sanity check against an existing workload (optional)

After deploy, with llama.cpp running:

```
kubectl -n rag exec deploy/llamacpp -c ollama-compat -- python3 -c "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:11434/health').read().decode())"
kubectl -n rag exec deploy/node-red -- wget -qO- http://llamacpp:8080/health
```

---

## Final post-install verification (single node)

```
echo '== hostname / OS ==';            hostnamectl | head -5
echo '== swap (must be empty) ==';     free -h | grep -i swap; sudo swapon --show
echo '== static IP ==';                ip -br addr | grep 192.168.50.111 || echo 'MISSING 192.168.50.111'
echo '== /data mount ==';              df -h /data || echo 'MISSING /data'
echo '== driver ==';                   nvidia-smi | head -3 || echo 'MISSING nvidia-smi'
echo '== container runtime ==';        which nvidia-container-runtime || echo 'MISSING nvidia-container-runtime'
echo '== rke2 ==';                     sudo systemctl is-active rke2-server
echo '== node ==';                     kubectl get nodes -o wide
echo '== runtimeclass ==';             kubectl get runtimeclass nvidia
echo '== device plugin ==';            kubectl -n kube-system get ds nvidia-device-plugin-daemonset
echo '== device plugin runtimeClass =='; kubectl -n kube-system get ds nvidia-device-plugin-daemonset -o jsonpath='{.spec.template.spec.runtimeClassName}{"\n"}'
echo '== gpu capacity ==';             kubectl get nodes -o jsonpath='{.items[0].status.capacity.nvidia\.com/gpu}{"\n"}'
echo '== rag namespace + tls ==';      kubectl -n rag get secret rag-tls
```

Expected: hostname **`cxorkes`**; swap disabled; **`192.168.50.111/24`** on the wired NIC; `/data` mounted; `nvidia-smi` OK; `rke2-server` active; node **Ready**; GPU capacity `1`; `rag-tls` present.

When all checks pass, deploy Kuloko (next section).

---
# Backup
This image is backed up on cxoprox. To restore backup, from cxoprox 192.168.50.100:
To restore to the same location on fast disk with the same VM id, the existing VM must be destroyed first.

```bash
qm stop 100
qm destroy 100 --destroy-unreferenced-disks 1

qmrestore /sdc2t/data/dump/vzdump-qemu-100-2026_12_06-06_53_38.vma.zst 100
```



- datacenter -> cxoprox -> sdc2tfs -> backups 
- vzdump-qemu-100-2026_12_06-06_53_38.vma_zst, notes: cxorke2 100 with rke2

## LLM (12 GB GPU) — llama.cpp 1.0

Inference engine: **llama.cpp v1.0** (`ghcr.io/ggml-org/llama.cpp:server-cuda-v1.0.0-b12359-b1b770d`)
in router mode with an Ollama-compat sidecar on `:11434` so existing RAG flows keep working.

Chat model: **Google Gemma 4 12B IT QAT Q4_0** from Hugging Face
[`google/gemma-4-12B-it-qat-q4_0-gguf`](https://huggingface.co/google/gemma-4-12B-it-qat-q4_0-gguf)
file `gemma-4-12b-it-qat-q4_0.gguf` (~6.98 GB). Context length **32768**.

Do **not** download the similarly named assistant/MTP speculative-decoding
add-on — that is not the main chat model.

`auto/custom.conf` / `gpu-12gb` profile should set:

- `OLLAMA_CHAT_MODEL_GENERAL=gemma-4-12b-it-qat-q4_0.gguf` (GGUF filename = model id)
- `LLAMA_CHAT_GGUF` / `LLAMA_CHAT_GGUF_URL` / `LLAMA_CHAT_GGUF_MIN_BYTES` for the pull Job
- `LLAMA_CTX=32768` / `LLAMA_PARALLEL=1` / `LLAMA_MODELS_MAX=1`
- Embed GGUF: `nomic-embed-text-v1.5.f16.gguf` (downloaded by `21-job-llamacpp-pull.yaml`)

Models land on host path **`/mnt/data/llamacpp`** (`pvc-llamacpp`). Edge hostname stays
`https://ollama.rag.local` (TLS SAN); backend Service is `llamacpp`.

## Deploy Kuloko

On `cxorkes`, clone or copy this repo and use the **`llama`** branch for this stack
(or merge it into your deploy branch). Do not deploy llama.cpp changes from `single`
until that branch is updated.

```
cd /path/to/rke2/kuloko
git checkout llama
```

Site overrides for this lab live in `auto/custom.conf` (GPU node, ingress VIP,
Gemma Q4_0). Ingest sizing for the 12 GB card:

```
RAG_PROFILE=gpu-12gb ./auto/deploy.sh
```

`INGRESS_VIP=192.168.50.111` is the HTTPS entrypoint for Traefik on a single
node (same as the node IP; no keepalived). Deploy labels `cxorkes` with
`kuloko.io/gpu=true` via `NVIDIA_GPU_NODE`.

Deploy (idempotent):

```
# data disk: runbook uses /data; deploy links /mnt/data -> /data if needed
RAG_PROFILE=gpu-12gb ./auto/deploy.sh
```

`auto/deploy.sh` imports images via RKE2 `ctr`, ensures Traefik (and drops conflicting `rke2-ingress-nginx` if present), and applies the RAG stack in namespace `rag`.

Import the self-signed CA from `~/certs/tls.crt` into browsers on lab workstations, then open `https://query.rag.local` (hosts → `192.168.50.111`).

For multi-node HA or extra workers, use `docs/rke2install.md` instead of this runbook.