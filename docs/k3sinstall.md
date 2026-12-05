# Kuloko Ubuntu installation
This is the runbook for building the `cxolab1` host from a blank server up to a single-node k3s cluster with GPU support and a `rag` namespace ready for workloads.

Follow the sections IN ORDER. Each section assumes the previous ones are done. Sections marked **(optional)** can be skipped without affecting later steps.

1. Install Ubuntu Server (with LUKS encryption enabled).
2. Configure LUKS auto-unlock (optional but strongly recommended).
3. SSH from Windows.
4. Set a static IP.
5. Disable swap.
6. Update + install base tools.
7. GitHub SSH key (optional).
8. Mount the `/data` disk.
9. Install k3s.
10. Generate the self-signed cert and `rag` namespace + TLS secret.
11. NVIDIA driver, container toolkit, device plugin, and GPU smoke test.
12. Final post-install verification.

## Ubuntu OS
- Download Ubuntu Server 24.04.x ISO and burn onto USB with Rufus.
- Configure BIOS in server to boot from USB; if you plan to use TPM2 auto-unlock, also enable TPM 2.0 and Secure Boot.
- Connect Ethernet cable for Internet access.
- Run the Ubuntu Server installation. Specifically:
  - Hostname: **`cxolab1`** (this exact name is referenced later in the doc).
  - On the storage step, choose **"Use an entire disk"** → **"Set up this disk as an LVM group"** AND tick **"Encrypt the LVM group with LUKS"**. Set a strong recovery passphrase — you'll need it later to add an auto-unlock keyfile or TPM enrollment.
  - On the "SSH Setup" step, tick **"Install OpenSSH server"** (saves you a step later).
  - OS user: **`rag`**.
- After first boot, verify encryption is real:
```
lsblk -o NAME,FSTYPE,SIZE,TYPE,MOUNTPOINT
sudo blkid | grep crypto_LUKS
```
You should see a `crypto_LUKS` partition feeding an LVM PV. If not, re-run the installer — the Configure LUKS auto-unlock section won't work without it.
- Disk-encryption / user passwords: store in a password manager; do not commit them to this repo.

## Ubuntu Firewall
k3s API (so kubectl works from your Windows PC)
```
sudo ufw allow 6443/tcp
```
Traefik Ingress (HTTP)
```
sudo ufw allow 80/tcp
```
Traefik Ingress (HTTPS, if needed later)
```
sudo ufw allow 443/tcp
```
PostgreSQL NodePort
```
sudo ufw allow 30432/tcp
```

node-red port
```
sudo ufw allow 1880/tcp
```
Enable ssh
```
sudo ufw allow 22/tcp
```
Enable firewall if not already active
```
sudo ufw enable
```
Verify
```
sudo ufw status

sudo iptables -L INPUT -n
```

## Configure LUKS auto-unlock
Goal: skip the on-console passphrase prompt at every boot. Two options are documented below; pick ONE. Always keep the original installer passphrase as a fallback in a password manager — do NOT run `luksRemoveKey` on it.

### Choosing a method
- **Option A: keyfile in initramfs** — simple, works on any machine. The keyfile is embedded in the initramfs on the unencrypted `/boot`, so an attacker who can read `/boot` (or pull the boot drive) can extract it and unlock everything. Use when the threat model is "casual reboots" or "theft of a separate data disk".
- **Option B: TPM2 sealing** — the unlock secret is sealed to the machine's TPM and only released when measured boot state matches. Resistant to disk theft and to booting an attacker's USB. Requires a TPM 2.0 chip (`/dev/tpmrm0`), `systemd >= 248`, and `tpm2-tools`. PCR policy MAY need to be re-bound after BIOS / shim / kernel / initramfs updates; that's why the recovery passphrase matters.

### 1. Identify the LUKS device (both options)
```
lsblk -o NAME,FSTYPE,SIZE,TYPE,MOUNTPOINT
sudo blkid | grep crypto_LUKS
cat /etc/crypttab
```
Note the LUKS partition (e.g. `/dev/nvme0n1p3` or `/dev/sdb3`, `TYPE="crypto_LUKS"`) and the mapper name in `/etc/crypttab` (Ubuntu's installer typically uses `dm_crypt-0`). If `blkid` returns no `crypto_LUKS` line, encryption was not enabled at install time — there is nothing to auto-unlock and you must reinstall.

### Option A — Keyfile in initramfs
#### A.1 Create a random keyfile
Ubuntu's `cryptsetup-initramfs` watches `/etc/cryptsetup-keys.d/` and bakes matching files into the initramfs (which lives on the unencrypted `/boot`).
```
sudo install -d -m 0700 /etc/cryptsetup-keys.d
sudo dd if=/dev/urandom of=/etc/cryptsetup-keys.d/cryptroot.key bs=512 count=8
sudo chmod 0400 /etc/cryptsetup-keys.d/cryptroot.key
sudo chown root:root /etc/cryptsetup-keys.d/cryptroot.key
```

#### A.2 Add the keyfile as a new LUKS slot
This prompts for your existing passphrase (interactive). Replace `/dev/sdb3` with your LUKS partition from step 1:
```
sudo cryptsetup luksAddKey /dev/sdb3 /etc/cryptsetup-keys.d/cryptroot.key
sudo cryptsetup luksDump /dev/sdb3 | grep -E 'Keyslot|^[[:space:]]*[0-9]+:'
```
You should see at least two populated keyslots.

#### A.3 Point /etc/crypttab at the keyfile
```
sudo vim /etc/crypttab
```
Change the third field on the root line from `none` to the keyfile path. Example:
```
# before
dm_crypt-0  UUID=11111111-2222-3333-4444-555555555555  none                                  luks,discard
# after
dm_crypt-0  UUID=11111111-2222-3333-4444-555555555555  /etc/cryptsetup-keys.d/cryptroot.key  luks,discard
```

#### A.4 Embed the keyfile into the initramfs
```
echo 'KEYFILE_PATTERN="/etc/cryptsetup-keys.d/*.key"' | sudo tee -a /etc/cryptsetup-initramfs/conf-hook
echo 'UMASK=0077' | sudo tee -a /etc/initramfs-tools/initramfs.conf
sudo update-initramfs -u -k all
```
Verify the keyfile actually got into the initramfs:
```
sudo lsinitramfs /boot/initrd.img-$(uname -r) | grep cryptroot.key
```
You should see something like `cryptroot/keyfiles/.../cryptroot.key`.

#### A.5 Reboot and confirm no prompt
```
sudo reboot
```
The console should go straight from GRUB to login with no LUKS passphrase prompt. Your SSH session will drop — reconnect once the host is back up and continue with the next section.

#### A.6 Rollback (Option A)
```
sudo sed -i 's#/etc/cryptsetup-keys.d/cryptroot.key#none#' /etc/crypttab
sudo update-initramfs -u -k all
# Optional: remove the keyslot. luksDump will show which slot index to remove.
# sudo cryptsetup luksRemoveKey /dev/sdb3 /etc/cryptsetup-keys.d/cryptroot.key
```

### Option B — TPM2 sealing (`systemd-cryptenroll`)
Unlocks the LUKS volume by sealing the recovery key inside the TPM, bound to a Platform Configuration Register (PCR) policy. The disk only unlocks on this exact machine, in a measured-good boot state.

#### B.1 Verify the TPM and install required packages
```
ls /dev/tpmrm0                            # must exist
sudo apt install -y tpm2-tools systemd-cryptsetup
sudo tpm2_getcap properties-fixed | grep -E 'TPM2_PT_FAMILY|TPM2_PT_MANUFACTURER'
systemd-cryptenroll --version             # systemd >= 248
```
If `/dev/tpmrm0` does not exist, enable TPM in BIOS/UEFI and reboot; if it still doesn't appear the platform has no TPM 2.0 and you must use Option A instead.

#### B.2 Make sure the initramfs can talk to the TPM
Ubuntu's `cryptsetup-initramfs` includes TPM2 support automatically when packages are installed, but on older systems set this explicitly:
```
echo 'CRYPTSETUP=y' | sudo tee -a /etc/cryptsetup-initramfs/conf-hook
sudo update-initramfs -u -k all
```

#### B.3 Enroll the LUKS volume with the TPM
This prompts for your existing LUKS passphrase. Replace `/dev/sdb3` with your LUKS partition. PCR 7 covers Secure Boot state and signed-loader chain — a sensible default; PCR 0 + 7 is stricter (firmware + secure boot).
```
sudo systemd-cryptenroll /dev/sdb3 --tpm2-device=auto --tpm2-pcrs=7
sudo cryptsetup luksDump /dev/sdb3 | grep -A1 -E '^Tokens:|tpm2'
```
A new keyslot and a `systemd-tpm2` token should now be present.

#### B.4 Tell crypttab to use the TPM
```
sudo vim /etc/crypttab
```
Add `tpm2-device=auto` to the options field on the root line. Example:
```
# before
dm_crypt-0  UUID=11111111-2222-3333-4444-555555555555  none  luks,discard
# after
dm_crypt-0  UUID=11111111-2222-3333-4444-555555555555  none  luks,discard,tpm2-device=auto
```
Rebuild the initramfs:
```
sudo update-initramfs -u -k all
```

#### B.5 Reboot and confirm no prompt
```
sudo reboot
```
Your SSH session will drop. Reconnect, then check the logs:
```
journalctl -b 0 -u systemd-cryptsetup@dm_crypt\\x2d0.service --no-pager
```
Look for `Successfully unlocked` from the TPM2 token.

#### B.6 Re-binding after firmware / kernel updates
Any change to a measured component referenced by your PCR policy will invalidate the TPM seal, and the system will fall back to the recovery passphrase at boot. After a known-good update, re-enroll:
```
sudo systemd-cryptenroll /dev/sdb3 --wipe-slot=tpm2 --tpm2-device=auto --tpm2-pcrs=7
sudo update-initramfs -u -k all
```

#### B.7 Rollback (Option B)
Remove the TPM token + keyslot and the crypttab option:
```
sudo systemd-cryptenroll /dev/sdb3 --wipe-slot=tpm2
sudo sed -i 's/,tpm2-device=auto//' /etc/crypttab
sudo update-initramfs -u -k all
```

## Configure Workstation Connectivity
### Prepare Ubuntu
If you ticked "Install OpenSSH server" during install, `ssh` is already running — just note the IP printed by `ip a`. Otherwise:
```
sudo apt update
sudo apt install -y openssh-server
sudo systemctl enable --now ssh
sudo systemctl status ssh
ip a
```
Grant the `rag` user passwordless sudo. Run `visudo` so the file is syntax-checked before being saved:
```
sudo visudo -f /etc/sudoers.d/rag
```
Add this single line in the editor and save:
```
rag ALL=(ALL) NOPASSWD: ALL
```
Then lock down its permissions:
```
sudo chmod 440 /etc/sudoers.d/rag
```
From Windows PowerShell, log in (replace `<dhcp-ip>` with the IP printed by `ip a` — it will become `192.168.40.150` after you set the static IP below):
```
ssh rag@<dhcp-ip>
```

### Configure Windows SSH
In PowerShell (not elevated), create a keypair:
```
ssh-keygen -t ed25519 -C "mrosen@kuloko.ai"
```
Display the public key:
```
type $env:USERPROFILE\.ssh\id_ed25519.pub
```
On Ubuntu, log in with username/password and append that public key to `authorized_keys` (paste the line you copied from Windows):
```
mkdir -p ~/.ssh
echo "ssh-ed25519 AAAA...REPLACE_WITH_YOUR_KEY... mike@windows" >> ~/.ssh/authorized_keys
chmod 700 ~/.ssh
chmod 600 ~/.ssh/authorized_keys
```
Test from Windows (use the same DHCP IP as before until the static IP is configured):
```
cd $HOME
ssh -i .\.ssh\id_ed25519 rag@<dhcp-ip>
```
If you get a host-key error after rebuilding the server, remove the stale entry from Windows:
```
ssh-keygen -R 192.168.40.150
```
On Ubuntu, make sure `sshd` allows pubkey auth. Edit:
```
sudo vim /etc/ssh/sshd_config
```
Uncomment (remove the leading `#` from) these lines, then `sudo systemctl restart ssh`:
```
PubkeyAuthentication yes
AuthorizedKeysFile     .ssh/authorized_keys .ssh/authorized_keys2
PasswordAuthentication yes
```

### Static IP
First find your Ethernet interface name (it is usually NOT `eth0` on modern Ubuntu — expect something like `enp4s0`, `enp3s0`, or `eno1`):
```
ip -br link
```
Note the name of the wired interface that's `UP`. Then back up cloud-init's netplan and create your own:
```
sudo mv /etc/netplan/50-cloud-init.yaml /etc/netplan/50-cloud-init.yaml.bak
sudo vim /etc/netplan/01-manager-all.yaml
```
Paste the YAML below and **replace `enp4s0` with your interface name**:
```
network:
  version: 2
  renderer: networkd
  ethernets:
    enp4s0:
      dhcp4: no
      addresses:
        - 192.168.40.150/24
      routes:
        - to: default
          via: 192.168.40.1
      nameservers:
        addresses:
          - 1.1.1.1
          - 8.8.8.8
```
Lock down the file and apply:
```
sudo chown root:root /etc/netplan/01-manager-all.yaml
sudo chmod 600 /etc/netplan/01-manager-all.yaml
sudo netplan generate
sudo netplan apply
```
SSH will drop if the IP changed. Reconnect on the new address:
```
ssh -i .\.ssh\id_ed25519 rag@192.168.40.150
```


## Ubuntu Configuration
### Disable swap
Ubuntu swap needs to be disabled for Kubernetes to work properly:
```
sudo swapoff -a
sudo sed -i '/ swap / s/^/#/' /etc/fstab
```
Verify (should print no `swap` lines):
```
free -h
sudo swapon --show
```

### Tools and updates
Upgrade to the latest 24.04 patches and install the basic toolset, then reboot only if a new kernel was installed. Do **NOT** run `do-release-upgrade` — that jumps to a different Ubuntu release and is not what you want here.
```
sudo apt update
sudo apt -y dist-upgrade -o APT::Get::Always-Include-Phased-Updates=true
sudo apt -y install net-tools curl vim git jq
sudo apt -y autoremove
sudo apt -y autoclean
if [ -f /var/run/reboot-required ]; then echo 'reboot required'; sudo reboot; fi
```
(If a reboot happened, SSH back in and continue from the next section.)

### Setup public key for GitHub (optional)
Only needed if you plan to clone private repos onto the server with `git@github.com:...` URLs. Skip otherwise.
```
ssh-keygen -t ed25519 -C "rag@cxolab1"
cat ~/.ssh/id_ed25519.pub
```
Add that public key to GitHub: https://github.com/settings/keys → "New SSH key" → paste the contents and save. Verify:
```
ssh -T git@github.com
```

### Configure /data disk
IDENTIFY THE DATA DISK FIRST. The system disk (the one with `/`, `/boot/efi`, etc.) varies between machines — do NOT just use `/dev/sda` blindly.
```
lsblk -o NAME,SIZE,TYPE,FSTYPE,MOUNTPOINT
```
The data disk is the unmounted whole-disk device with no partitions you care about. On this hardware that has been `/dev/sda` (~931 GB); on yours it might be different. Set a shell variable and use it for the rest of this section so you can't typo the wrong disk:
```
DATA_DISK=/dev/sda          # <-- change if needed
lsblk "$DATA_DISK"
```
DOUBLE-CHECK the output before continuing. The next command WIPES the disk:
```
sudo wipefs -a "$DATA_DISK"
sudo parted "$DATA_DISK" --script mklabel gpt
sudo parted "$DATA_DISK" --script mkpart primary ext4 0% 100%
sudo mkfs.ext4 "${DATA_DISK}1"
sudo mkdir -p /data
sudo blkid "${DATA_DISK}1"
```
Example `blkid` output (your UUID will differ — use yours below):
```
/dev/sda1: UUID="1072b879-67fc-4ffa-a799-68159fc30ca9" BLOCK_SIZE="4096" TYPE="ext4" PARTLABEL="primary" PARTUUID="a64f6ab1-608b-4b5a-9278-17698c249547"
```
Append an fstab entry (substitute YOUR UUID from the line above):
```
sudo vim /etc/fstab
```
Add:
```
UUID=66CA-89EB  /mnt/data  ext4  defaults  0  2
```
Reload, mount, verify:
```
sudo systemctl daemon-reload
sudo mount -a
df -h | grep /data
```

## Install k3s
Install the single-node control plane:
```
curl -sfL https://get.k3s.io | sudo sh -
sudo systemctl status k3s
```
Copy kubeconfig to the user account so `kubectl` works without sudo, and persist `KUBECONFIG`:
```
mkdir -p ~/.kube
sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config
sudo chown $USER:$USER ~/.kube/config
chmod 600 ~/.kube/config
export KUBECONFIG=$HOME/.kube/config
echo 'export KUBECONFIG=$HOME/.kube/config' >> ~/.bashrc
kubectl get nodes
```
Do NOT run `chown -R` / `chmod -R` against `/var/lib/rancher` — k3s manages those permissions itself, and changing them can break containerd state.

## Generate a self-signed cert
Add local DNS entries on the server so `*.rag.local` names resolve:
```
sudo vim /etc/hosts
```
Append:
```
192.168.40.150  query.rag.local qdrant.rag.local ollama.rag.local docling.rag.local files.rag.local nodered.rag.local
```
### Create a TLS secret
Generate the cert/key with all SANs in `~/certs/`, create the namespace, then load the secret. Keep these files — they're also the trust root you'll import into client browsers / curl.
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

## Nvidia support
Order of operations:
1. Install kernel headers + NVIDIA driver, reboot, verify with `nvidia-smi`.
2. Install the NVIDIA container toolkit and confirm `which nvidia-container-runtime`.
3. Restart k3s so it auto-detects `nvidia-container-runtime` and adds the `nvidia` runtime to its containerd config. Do NOT write a custom `config.toml.tmpl`.
4. Install the NVIDIA device plugin and patch its DaemonSet with `runtimeClassName: nvidia`.
5. Run a test pod with `runtimeClassName: nvidia`.

### 1. Install the NVIDIA driver
```
sudo apt update
sudo apt install -y linux-headers-$(uname -r) build-essential dkms
ubuntu-drivers devices
# Let Ubuntu pick the recommended driver. Do NOT mix proprietary and -open variants.
sudo ubuntu-drivers install
sudo reboot
```
Your SSH session will drop — reconnect once the host is back up. Then validate:
```
nvidia-smi
lsmod | grep nvidia
lspci -nnk | grep -A3 NVIDIA
```
`nvidia-smi` MUST work before continuing.

### 2. Install the NVIDIA container toolkit
```
curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey \
  | sudo gpg --dearmor -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
curl -s -L https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list \
  | sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#g' \
  | sudo tee /etc/apt/sources.list.d/nvidia-container-toolkit.list
sudo apt update
sudo apt install -y nvidia-container-toolkit
which nvidia-container-runtime   # must print /usr/bin/nvidia-container-runtime
```

### 3. Configure k3s containerd
IMPORTANT: do NOT write a custom `/var/lib/rancher/k3s/agent/etc/containerd/config.toml.tmpl`. Modern k3s (containerd v2 / config v3) auto-detects `nvidia-container-runtime` on `$PATH` at startup and injects the `nvidia` runtime block itself, with `BinaryName = /usr/bin/nvidia-container-runtime` and `SystemdCgroup = true`. Any user-supplied template that ALSO defines `runtimes."nvidia"` causes containerd to fail with `toml: table nvidia already exists`, which kills CNI and leaves the node `NotReady`.

If you previously wrote a template, remove it and let k3s regenerate the config:
```
sudo rm -f /var/lib/rancher/k3s/agent/etc/containerd/config.toml.tmpl
sudo rm -f /var/lib/rancher/k3s/agent/etc/containerd/config.toml
sudo systemctl restart k3s
sleep 25
sudo systemctl is-active k3s
kubectl get nodes -o wide
```
Verify the auto-generated `config.toml` (note: `version = 3`, sections live under `io.containerd.cri.v1.runtime`):
```
sudo grep -nE 'conf_dir|bin_dirs|pinned_images|nvidia-container-runtime' \
  /var/lib/rancher/k3s/agent/etc/containerd/config.toml
ls /var/lib/rancher/k3s/agent/etc/cni/net.d/
kubectl -n kube-system get pods
```
Expected: CNI `conf_dir` and `bin_dirs` are populated, the `nvidia` runtime block has `BinaryName = "/usr/bin/nvidia-container-runtime"`, `10-flannel.conflist` is present, and the node reaches `STATUS Ready`.

If you absolutely must override the template (e.g. extra registry mirrors), use the `config-v3.toml.tmpl` filename and DO NOT redefine `runtimes."nvidia"`.

### 4. Install the NVIDIA device plugin
k3s ships a `nvidia` RuntimeClass out of the box (`kubectl get runtimeclass`); no extra RuntimeClass object is required.

IMPORTANT: the device-plugin pod itself must run under the nvidia runtime, otherwise it logs `Incompatible strategy detected auto` / `No devices found. Waiting indefinitely.` and never advertises `nvidia.com/gpu`. Patch the DaemonSet to set `runtimeClassName: nvidia`:
```
kubectl apply -f https://raw.githubusercontent.com/NVIDIA/k8s-device-plugin/v0.17.0/deployments/static/nvidia-device-plugin.yml
kubectl -n kube-system patch ds nvidia-device-plugin-daemonset \
  --type=merge -p '{"spec":{"template":{"spec":{"runtimeClassName":"nvidia"}}}}'
kubectl -n kube-system rollout status ds/nvidia-device-plugin-daemonset --timeout=120s
kubectl -n kube-system logs ds/nvidia-device-plugin-daemonset --tail=20
kubectl get nodes -o jsonpath='{.items[0].status.capacity}' ; echo
```
Look for `Registered device plugin for 'nvidia.com/gpu' with Kubelet` in the logs and `"nvidia.com/gpu":"1"` in the capacity output.

### 5. Test pod
IMPORTANT: include `runtimeClassName: nvidia`. k3s adds `nvidia` as an additional runtime, NOT the default — without `runtimeClassName` the container runs under `runc` and won't see the GPU.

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
Apply, wait for completion, read logs, then clean up:
```
kubectl delete pod nvidia-smi --ignore-not-found
kubectl apply -f nvidia-test-pod.yaml
for i in $(seq 1 24); do
  phase=$(kubectl get pod nvidia-smi -o jsonpath='{.status.phase}' 2>/dev/null)
  echo "phase=$phase"
  case "$phase" in Succeeded|Failed) break;; esac
  sleep 5
done
kubectl logs pod/nvidia-smi
kubectl delete pod nvidia-smi --ignore-not-found
```
A successful run prints the same `nvidia-smi` table you see on the host.

### 6. End-to-end verification checklist
Run these from the host and confirm each line. If any check fails, see the Troubleshooting section.
```
# (a) Driver visible on the host
nvidia-smi | head -3

# (b) Container runtime present
which nvidia-container-runtime           # /usr/bin/nvidia-container-runtime

# (c) k3s service active and node Ready
sudo systemctl is-active k3s             # active
kubectl get nodes -o wide                # STATUS Ready

# (d) Containerd config has CNI + nvidia runtime
sudo grep -nE 'conf_dir|bin_dirs|nvidia-container-runtime' \
  /var/lib/rancher/k3s/agent/etc/containerd/config.toml

# (e) RuntimeClass nvidia exists
kubectl get runtimeclass nvidia

# (f) Device-plugin DaemonSet running with runtimeClassName=nvidia
kubectl -n kube-system get ds nvidia-device-plugin-daemonset
kubectl -n kube-system get ds nvidia-device-plugin-daemonset \
  -o jsonpath='{.spec.template.spec.runtimeClassName}{"\n"}'   # nvidia
kubectl -n kube-system logs ds/nvidia-device-plugin-daemonset --tail=5
# Expect: "Registered device plugin for 'nvidia.com/gpu' with Kubelet"

# (g) Node advertises GPU capacity
kubectl get nodes -o jsonpath='{.items[0].status.capacity.nvidia\.com/gpu}{"\n"}'  # 1

# (h) Smoke-test GPU pod (creates, runs, deletes)
kubectl apply -f nvidia-test-pod.yaml
kubectl wait --for=jsonpath='{.status.phase}'=Succeeded pod/nvidia-smi --timeout=120s
kubectl logs pod/nvidia-smi | head -10
kubectl delete pod nvidia-smi
```
A fully working cluster shows `Ready` node, `nvidia.com/gpu: 1` in capacity, the device-plugin pod logging `Registered device plugin for 'nvidia.com/gpu' with Kubelet`, and the test pod's logs printing the host GPU's `nvidia-smi` table.

### Troubleshooting
- Node `NotReady` with `Container runtime network not initialized` and containerd log shows `toml: table nvidia already exists`: a custom `config.toml.tmpl` is redefining the nvidia runtime that k3s already auto-injects. Remove the template (`sudo rm -f /var/lib/rancher/k3s/agent/etc/containerd/config.toml{,.tmpl}`) and `sudo systemctl restart k3s`.
- Pod `Pending` with `had untolerated taint(s)`: node is `NotReady`; fix CNI first — do not add tolerations.
- Device-plugin pod is `Running` but `nvidia.com/gpu` is missing from node capacity, and logs show `Incompatible strategy detected auto` / `No devices found`: the DaemonSet pod isn't using the nvidia runtime. Patch it: `kubectl -n kube-system patch ds nvidia-device-plugin-daemonset --type=merge -p '{"spec":{"template":{"spec":{"runtimeClassName":"nvidia"}}}}'`.
- Workload pod runs but `nvidia-smi: command not found` / `libnvidia-ml.so` missing: `runtimeClassName: nvidia` is missing from the pod spec.

### Quick sanity check against an existing workload (optional)
Only applicable AFTER you have deployed Ollama (or another GPU-using workload) into the `rag` namespace. Skip during the initial build.
```
kubectl -n rag exec deploy/ollama -- ollama run llama3.2 "say hello" --verbose 2>&1 | tail -10
```

## Final post-install verification
Run this one block end-to-end. Each labeled check runs even if a previous one failed, so you see the complete state in one pass.
```
echo '== hostname / OS ==';            hostnamectl | head -5
echo '== swap (must be empty) ==';     free -h | grep -i swap; sudo swapon --show
echo '== static IP ==';                ip -br addr | grep 192.168.40.150 || echo 'MISSING 192.168.40.150'
echo '== /data mount ==';              df -h /data || echo 'MISSING /data'
echo '== driver ==';                   nvidia-smi | head -3 || echo 'MISSING nvidia-smi'
echo '== container runtime ==';        which nvidia-container-runtime || echo 'MISSING nvidia-container-runtime'
echo '== k3s ==';                      sudo systemctl is-active k3s
echo '== node ==';                     kubectl get nodes -o wide
echo '== runtimeclass ==';             kubectl get runtimeclass nvidia
echo '== device plugin ==';            kubectl -n kube-system get ds nvidia-device-plugin-daemonset
echo '== device plugin runtimeClass =='; kubectl -n kube-system get ds nvidia-device-plugin-daemonset -o jsonpath='{.spec.template.spec.runtimeClassName}{"\n"}'
echo '== gpu capacity ==';             kubectl get nodes -o jsonpath='{.items[0].status.capacity.nvidia\.com/gpu}{"\n"}'
echo '== rag namespace + tls ==';      kubectl -n rag get secret rag-tls
```
Expected results in order: hostname `cxolab1`; no `swap` lines and `swapon --show` empty; `192.168.40.150/24` on the wired interface; `/data` mounted; `nvidia-smi` prints the GPU; `nvidia-container-runtime` resolves to `/usr/bin/nvidia-container-runtime`; k3s `active`; node `Ready`; `nvidia` RuntimeClass present; device-plugin DS `1/1 READY` with `runtimeClassName=nvidia`; GPU capacity prints `1`; `rag-tls` secret of type `kubernetes.io/tls` exists. Any missing line means the build is incomplete — jump back to the corresponding section. Once everything passes, the host is ready to receive workload manifests (Ollama, Qdrant, Docling, etc.) into the `rag` namespace.
