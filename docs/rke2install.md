# Kuloko Ubuntu + RKE2 installation
This is the runbook for building an RKE2 cluster starting with `cxorke1`, with GPU support on the first node, optional control-plane HA (second + third **server**), and optional **agent** workers.

Follow the sections IN ORDER. Each section assumes the previous ones are done. Sections marked **(optional)** can be skipped without affecting later steps.

**Lab topology (this doc):**
- Proxmox host: `cxoprox` — `192.168.50.100`
- Server 1: `cxorke1` — `192.168.50.101` (Proxmox VM ID `101`; first control-plane + etcd; GPU)
- Server 2: `cxorke2` — `192.168.50.102` (second control-plane + etcd, for HA)
- Server 3: `cxorke3` — `192.168.50.103` (third control-plane + etcd, for HA quorum)
- Ingress VIP: `192.168.50.110` (keepalived floating IP for `*.rag.local` HTTPS — not a node)
- LAN gateway: `192.168.50.1` (router; **not** a cluster node)
- GPU on `cxoprox` → `cxorke1`: ZOTAC GeForce RTX 3060 at PCI `01:00` (`10de:2503` + audio `10de:228e`)

Control-plane HA needs an **odd** number of RKE2 **server** nodes (three). Two servers alone cannot keep etcd quorum if one dies. Agents (workers) do not provide failover of the API/etcd.

Browsers never use a raw node IP for the app. Workstations resolve `query.rag.local` (self-signed hostname cert) to the **ingress VIP** `192.168.50.110`; Traefik on whichever node holds the VIP routes to in-cluster Services. kubectl / RKE2 join still use node IPs (`.101` / `.102` / `.103`).

1. Proxmox host VFIO + guest VM shape (GPU passthrough) — do this **before** Ubuntu if building new; required before guest NVIDIA drivers.
2. Install Ubuntu Server (with LUKS encryption enabled).
3. Configure LUKS auto-unlock (optional but strongly recommended).
4. SSH from Windows.
5. Set a static IP (once, during/after Ubuntu install — VM must already be `q35`).
6. Disable swap.
7. Update + install base tools.
8. GitHub SSH key (optional).
9. Mount the `/data` disk.
10. Install RKE2 (first server / control-plane node).
11. Generate the self-signed cert and `rag` namespace + TLS secret.
12. NVIDIA driver, container toolkit, RuntimeClass, device plugin, and GPU smoke test.
13. Final post-install verification (single node).
14. Join second and third **server** nodes (control-plane HA) (optional).
15. Ingress VIP (keepalived) so `*.rag.local` fails over between servers.
16. Join additional **agent** (worker) nodes (optional).

## Proxmox NVIDIA GPU passthrough
Skip this entire section only if the node is bare metal.

Do **not** install NVIDIA drivers on the Proxmox host. The host only binds the GPU to `vfio-pci` and attaches it to the VM. Guest NVIDIA drivers come later in **Nvidia support**.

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
Capture into variables (do not hand-copy IDs from memory or old notes):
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
If `Kernel driver in use: vfio-pci` is missing, the IDs in `/etc/modprobe.d/vfio.conf` are wrong — fix step 3–4 and reboot again.

### 5. Guest VM hardware — build it right the first time
GPU passthrough needs **q35**, **OVMF**, **cpu: host**, and **hostpci0** on the VM **before** you install Ubuntu.

If the VM is already `q35` when Ubuntu is installed, the NIC name is stable: set static IP once in the normal **Static IP** section after install. You do **not** need any “restore IP” step.

You only break networking if you install Ubuntu on Proxmox’s default `i440fx` machine and later switch to `q35` — that renames the VirtIO NIC and invalidates netplan. Do not do that; create (or finish shaping) the VM with the known-good config below, **then** install Ubuntu.

#### Create / shape VM 101 before Ubuntu
In the UI, set BIOS **OVMF**, Machine **q35**, CPU **host**, SCSI VirtIO, NIC VirtIO on `vmbr0`, then **Add → PCI Device** for `0000:01:00` (All Functions, PCI-Express, ROM-Bar, Primary GPU off).

Or stop the empty VM and write `/etc/pve/qemu-server/101.conf`:
```
balloon: 12228
bios: ovmf
boot: order=scsi0;ide2;net0
cores: 8
cpu: host
efidisk0: local-lvm:vm-101-disk-0,efitype=4m,ms-cert=2023k,pre-enrolled-keys=1,size=4M
hostpci0: 0000:01:00,pcie=1
ide2: sda2tfs:iso/ubuntu-24.04.4-live-server-amd64.iso,media=cdrom,size=3325654K
machine: q35
memory: 24578
meta: creation-qemu=11.1.3,ctime=1796489582,rtime=1796489582268,uid=kruiiilpvvjfoxaiexjp
name: cxork1
net0: virtio=BC:24:11:D3:A7:B3,bridge=vmbr0,firewall=0
numa: 0
ostype: l26
scsi0: sda2t:vm-101-disk-0,iothread=1,size=500G
scsihw: virtio-scsi-single
smbios1: uuid=ae60069a-360b-45f5-a7f8-ddbcca3cfa0e
sockets: 1
vmgenid: 18b5d3da-44d3-4b7a-8f72-d5f170d8093b
```
Must differ from a stock create dialog: `cpu: host` (not `x86-64-v2-AES`), `machine: q35`, `hostpci0: 0000:01:00,pcie=1`, `sockets: 1`, `numa: 0`.

Verify, then start and install Ubuntu from the ISO:
```
grep -E '^(machine|cpu|hostpci|bios|name|numa|sockets):' /etc/pve/qemu-server/101.conf
qm start 101
```

### 6. Confirm the GPU is visible in the guest
After Ubuntu is installed and you can SSH (static IP set once in **Static IP**):
```
lspci -nnk | grep -A3 -i nvidia
```
You must see the RTX 3060. Driver may be absent or `nouveau` until **Nvidia support**. If there is no NVIDIA device, do not install guest drivers — fix host VFIO / `hostpci0` first.

Detach the Ubuntu ISO when the OS is installed (`ide2` / boot order) so the guest always boots the disk.


## Ubuntu OS
- For Proxmox: attach the Ubuntu Server 24.04.x ISO to the VM and boot it (VM must already be **q35** / OVMF / **cpu host** per above). For bare metal: burn the ISO to USB with Rufus and boot from USB; if you plan TPM2 auto-unlock, enable TPM 2.0 and Secure Boot.
- Connect Ethernet / ensure `vmbr0` has upstream network.
- Run the Ubuntu Server installation. Specifically:
  - Hostname: **`cxorke1`** for the first (server) node. Use **`cxorke2`** when you later build the second node — RKE2 requires unique hostnames.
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
Do **not** open cluster ports to the world. Allow RKE2 / CNI only between cluster nodes; allow admin and app ports only from the lab LAN.

RKE2's default CNI is Canal (Flannel VXLAN + Calico policy). If nodes join but pods cannot talk across nodes after enabling UFW, disable it (`sudo ufw disable`) and rely on Canal — but try the scoped rules below first.

Lab addresses used in the rules:
```
# all RKE2 nodes (servers + agents) — update when you add hosts
#   cxorke1 = 192.168.50.101
#   cxorke2 = 192.168.50.102
#   cxorke3 = 192.168.50.103
CLUSTER="192.168.50.101 192.168.50.102 192.168.50.103"
LAB="192.168.50.0/24"          # Windows admin PC, Proxmox, browsers on this LAN
```

Reset to a known deny-incoming policy, then add scoped allows (run on each node):
```
sudo ufw --force reset
sudo ufw default deny incoming
sudo ufw default allow outgoing
```

### Cluster-only ports (peers in `$CLUSTER` only)
Kubernetes API, RKE2 supervisor (join), kubelet, Canal, and etcd (needed between **server** nodes for HA) — **not** open to `$LAB` or the internet:
```
for src in $CLUSTER; do
  sudo ufw allow from "$src" to any port 6443 proto tcp comment "k8s-api from cluster"
  sudo ufw allow from "$src" to any port 9345 proto tcp comment "rke2-supervisor from cluster"
  sudo ufw allow from "$src" to any port 10250 proto tcp comment "kubelet from cluster"
  sudo ufw allow from "$src" to any port 8472 proto udp comment "canal-vxlan from cluster"
  sudo ufw allow from "$src" to any port 9099 proto tcp comment "canal-health from cluster"
  sudo ufw allow from "$src" to any port 2379 proto tcp comment "etcd-client from cluster"
  sudo ufw allow from "$src" to any port 2380 proto tcp comment "etcd-peer from cluster"
  sudo ufw allow from "$src" proto 112 comment "keepalived-vrrp from cluster"
done
```

### Admin access from the lab LAN only
SSH and kubectl from your Windows PC / other hosts on `192.168.50.0/24` (not from the internet):
```
sudo ufw allow from "$LAB" to any port 22 proto tcp comment "ssh from lab"
sudo ufw allow from "$LAB" to any port 6443 proto tcp comment "kubectl from lab"
```

### Ingress from the lab LAN only (TLS only)
Only HTTPS Ingress is exposed on the host (node IPs and the floating VIP `192.168.50.110`). Do **not** open port `80`. Postgres, Node-RED, and other apps stay inside the cluster (ClusterIP / TLS Ingress) — do **not** open NodePorts `30432` or `1880` on UFW.
```
sudo ufw allow from "$LAB" to any port 443 proto tcp comment "ingress-https from lab"
```

Enable and verify (every rule should show a source address / CIDR, never bare `Anywhere` for these ports):
```
sudo ufw enable
sudo ufw status numbered
sudo iptables -L INPUT -n | head -40
```

When you add another cluster node, append its IP to `CLUSTER` and re-run the cluster-only `for` loop on **all** existing nodes (and apply the full set on the new node).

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
From Windows PowerShell, log in (replace `<dhcp-ip>` with the IP printed by `ip a` — it will become `192.168.50.101` after you set the static IP below):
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
ssh-keygen -R 192.168.50.101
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
Paste the YAML below and **replace `enp4s0` with your interface name**. Use `192.168.50.101` for `cxorke1`; use `192.168.50.102` for `cxorke2`. Gateway is `192.168.50.1` (not `.101` / `.102`):
```
network:
  version: 2
  renderer: networkd
  ethernets:
    enp4s0:
      dhcp4: no
      addresses:
        - 192.168.50.101/24
      routes:
        - to: default
          via: 192.168.50.1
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
ssh -i .\.ssh\id_ed25519 rag@192.168.50.101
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
Upgrade to the latest 24.04 patches and install the basic toolset (including AppArmor tools required by RKE2), then reboot only if a new kernel was installed. Do **NOT** run `do-release-upgrade` — that jumps to a different Ubuntu release and is not what you want here.
```
sudo apt update
sudo apt -y dist-upgrade -o APT::Get::Always-Include-Phased-Updates=true
sudo apt -y install net-tools curl vim git jq apparmor apparmor-utils
sudo apt -y autoremove
sudo apt -y autoclean
if [ -f /var/run/reboot-required ]; then echo 'reboot required'; sudo reboot; fi
```
(If a reboot happened, SSH back in and continue from the next section.)

### Setup public key for GitHub (optional)
Only needed if you plan to clone private repos onto the server with `git@github.com:...` URLs. Skip otherwise.
```
ssh-keygen -t ed25519 -C "rag@cxorke1"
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
UUID=1072b879-67fc-4ffa-a799-68159fc30ca9  /data  ext4  defaults  0  2
```
Reload, mount, verify:
```
sudo systemctl daemon-reload
sudo mount -a
df -h | grep /data
```

## Install RKE2 (first server node)
Install and start the control-plane on `cxorke1`. Optionally pre-create a config so the TLS cert includes the static IP (useful for kubectl / joins from other hosts):
```
sudo mkdir -p /etc/rancher/rke2
sudo tee /etc/rancher/rke2/config.yaml >/dev/null <<'EOF'
tls-san:
  - 192.168.50.101
  - 192.168.50.102
  - 192.168.50.103
  - cxorke1
  - cxorke2
  - cxorke3
EOF
# Use sudo env so INSTALL_* vars are actually passed into the script.
# If channel lookup fails (log shows "using stable as release" then GitHub 404), pin a version, e.g.:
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
Record the installed version (agents must match this exactly):
```
/usr/local/bin/rke2 --version
```
Copy kubeconfig and put RKE2 binaries on your PATH:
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
Expected: one node `cxorke1` with `STATUS Ready` and roles including `control-plane`.

Do NOT run `chown -R` / `chmod -R` against `/var/lib/rancher` — RKE2 manages those permissions itself, and changing them can break containerd state.

Save the join token somewhere safe (password manager). You need it for the second node:
```
sudo cat /var/lib/rancher/rke2/server/node-token
```

## Generate a self-signed cert
Add local DNS / hosts entries so `*.rag.local` names resolve to the **ingress VIP** (not a node IP). Until keepalived is up (section **Ingress VIP**), you may temporarily use `192.168.50.101` for on-box tests; switch every client and server hosts file to `.110` after the VIP is live.
```
sudo vim /etc/hosts
```
Append (workstations use the same line):
```
192.168.50.110  query.rag.local qdrant.rag.local ollama.rag.local docling.rag.local files.rag.local nodered.rag.local
```
The TLS cert is hostname-based (`query.rag.local`, etc.) — same as k3s. Browsers must use the name, not `https://192.168.50.110` or a node IP.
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
Order of operations (same idea as the k3s runbook; RKE2 paths and RuntimeClass differ). If this node is a Proxmox VM, finish **Proxmox NVIDIA GPU passthrough** (including guest `lspci` showing the GPU and working SSH/IPv4) before this section.
1. Install kernel headers + NVIDIA driver, reboot, verify with `nvidia-smi`.
2. Install the NVIDIA container toolkit and confirm `which nvidia-container-runtime`.
3. Configure RKE2's containerd to use the nvidia runtime (RKE2 does **not** auto-inject it the way modern k3s does), then restart `rke2-server`.
4. Create the `nvidia` RuntimeClass (RKE2 does not ship one).
5. Install the NVIDIA device plugin and patch its DaemonSet with `runtimeClassName: nvidia`.
6. Run a test pod with `runtimeClassName: nvidia`.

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
find /usr/ -iname 'libnvidia-ml.so*' | head
```
`nvidia-smi` MUST work before continuing. If `lspci` has no NVIDIA device, go back to **Proxmox NVIDIA GPU passthrough**.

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

### 3. Configure RKE2 containerd for NVIDIA
Point the toolkit at RKE2's containerd config, then restart the server so kubelet/containerd pick up the `nvidia` runtime:
```
sudo nvidia-ctk runtime configure --runtime=containerd \
  --config=/var/lib/rancher/rke2/agent/etc/containerd/config.toml
sudo systemctl restart rke2-server
sleep 30
sudo systemctl is-active rke2-server
kubectl get nodes -o wide
```
Verify the nvidia runtime is present:
```
sudo grep -nE 'nvidia|nvidia-container-runtime' \
  /var/lib/rancher/rke2/agent/etc/containerd/config.toml
kubectl -n kube-system get pods
```
Expected: an `nvidia` runtime block referencing `/usr/bin/nvidia-container-runtime` (or the toolkit path), and the node `Ready`.

**Persistence note:** RKE2 regenerates `config.toml` from its embedded defaults (and any `config.toml.tmpl`) on restart. If a later `systemctl restart rke2-server` drops the nvidia block, re-run the `nvidia-ctk runtime configure ...` command above and restart again. Do not invent a custom template that also redefines runtimes RKE2 already owns — that is the same class of failure as the k3s `toml: table nvidia already exists` issue.

RKE2's containerd socket (used by some tooling / GPU Operator) is:
```
/run/k3s/containerd/containerd.sock
```
(Yes, the path still says `k3s` — that is normal on RKE2.)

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

### 6. Test pod
IMPORTANT: include `runtimeClassName: nvidia`. Without it the container runs under `runc` and won't see the GPU.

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

### 7. End-to-end verification checklist
Run these from the host and confirm each line. If any check fails, see the Troubleshooting section.
```
# (a) Driver visible on the host
nvidia-smi | head -3

# (b) Container runtime present
which nvidia-container-runtime           # /usr/bin/nvidia-container-runtime

# (c) RKE2 service active and node Ready
sudo systemctl is-active rke2-server     # active
kubectl get nodes -o wide                # STATUS Ready

# (d) Containerd config has nvidia runtime
sudo grep -nE 'nvidia-container-runtime' \
  /var/lib/rancher/rke2/agent/etc/containerd/config.toml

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
- Node `NotReady` / pods stuck, and CNI seems broken after enabling UFW: disable the host firewall (`sudo ufw disable`) — RKE2 Canal conflicts with aggressive host firewalling the same way firewalld does on RHEL.
- After `systemctl restart rke2-server`, GPU pods fail and `grep nvidia` on `config.toml` is empty: re-run `nvidia-ctk runtime configure` (step 3) and restart again.
- Device-plugin pod is `Running` but `nvidia.com/gpu` is missing from node capacity, and logs show `Incompatible strategy detected auto` / `No devices found`: the DaemonSet pod isn't using the nvidia runtime. Patch it: `kubectl -n kube-system patch ds nvidia-device-plugin-daemonset --type=merge -p '{"spec":{"template":{"spec":{"runtimeClassName":"nvidia"}}}}'`.
- Workload pod runs but `nvidia-smi: command not found` / `libnvidia-ml.so` missing: `runtimeClassName: nvidia` is missing from the pod spec.
- Official alternative: RKE2 documents the NVIDIA GPU Operator (`HelmChart` with `CONTAINERD_SOCKET=/run/k3s/containerd/containerd.sock`). Prefer that if you want the operator to manage toolkit/device-plugin lifecycle; this runbook mirrors the manual k3s path instead.

### Quick sanity check against an existing workload (optional)
Only applicable AFTER you have deployed Ollama (or another GPU-using workload) into the `rag` namespace. Skip during the initial build.
```
kubectl -n rag exec deploy/ollama -- ollama run llama3.2 "say hello" --verbose 2>&1 | tail -10
```

## Final post-install verification (single node)
Run this one block end-to-end. Each labeled check runs even if a previous one failed, so you see the complete state in one pass.
```
echo '== hostname / OS ==';            hostnamectl | head -5
echo '== swap (must be empty) ==';     free -h | grep -i swap; sudo swapon --show
echo '== static IP ==';                ip -br addr | grep 192.168.50.101 || echo 'MISSING 192.168.50.101'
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
echo '== join token present ==';       sudo test -f /var/lib/rancher/rke2/server/node-token && echo OK || echo MISSING
```
Expected results in order: hostname `cxorke1`; no `swap` lines and `swapon --show` empty; `192.168.50.101/24` on the wired interface; `/data` mounted; `nvidia-smi` prints the GPU; `nvidia-container-runtime` resolves to `/usr/bin/nvidia-container-runtime`; rke2-server `active`; node `Ready`; `nvidia` RuntimeClass present; device-plugin DS `1/1 READY` with `runtimeClassName=nvidia`; GPU capacity prints `1`; `rag-tls` secret of type `kubernetes.io/tls` exists; join token file present. Any missing line means the build is incomplete — jump back to the corresponding section. Once everything passes, continue with **Control-plane HA** (second + third servers) and/or optional agents, then deploy the Kuloko app from the nested checkout:

```
cd /path/to/rke2/kuloko
# data disk: rke2install uses /data; deploy links /mnt/data -> /data if needed
./auto/deploy.sh
```

`auto/deploy.sh` is idempotent (fresh or upgrade). On RKE2 it imports images via RKE2 `ctr`, ensures Traefik (and removes conflicting `rke2-ingress-nginx`), and applies the RAG stack into namespace `rag`.

Only **cxorke1** has the NVIDIA GPU. Deploy labels that node `kuloko.io/gpu=true` and GPU workloads (Ollama, Docling, face, dcgm, device plugin) use `nodeSelector: kuloko.io/gpu=true`, so they never schedule on `cxorke2`/`cxorke3`. Override with `NVIDIA_GPU_NODE=cxorke1` in `auto/custom.conf` if needed.

## Control-plane HA — second and third servers (clean install)
Install `cxorke2` and `cxorke3` as RKE2 **servers** from the start (never as agents). Three servers give etcd quorum if one dies; two servers do not.

| Node | IP | Install as |
|------|-----|------------|
| `cxorke1` | `192.168.50.101` | first server (already done above) |
| `cxorke2` | `192.168.50.102` | **server** |
| `cxorke3` | `192.168.50.103` | **server** |

Registration URL (lab): `https://192.168.50.101:9345`.

### 1. Prepare cxorke1
```
/usr/local/bin/rke2 --version
sudo cat /var/lib/rancher/rke2/server/node-token
sudo grep -A20 '^tls-san:' /etc/rancher/rke2/config.yaml
```
`tls-san` must list all three IPs and hostnames (as in **Install RKE2**). If you add SANs later:
```
sudo systemctl restart rke2-server
```
On `cxorke1`, ensure UFW allows the full `$CLUSTER` set including `2379`/`2380` from `.102` and `.103`.

On Proxmox, for **all three server VMs**, use `firewall=0` on `net0` (or equivalent Proxmox rules allowing cluster ports). `firewall=1` without rules causes `MemberAdd request timed out` on etcd join.

### 2. Ubuntu on cxorke2 and cxorke3
Fresh VMs. Same bring-up as `cxorke1` (LUKS, SSH, static IP, no swap, `curl` + apt tools, UFW with full `$CLUSTER` rules including etcd), except:
- No GPU passthrough required
- `cxorke2`: hostname `cxorke2`, `192.168.50.102/24`
- `cxorke3`: hostname `cxorke3`, `192.168.50.103/24`

Do **not** install RKE2 as an agent on these hosts.

### 3. Join cxorke2 as server
Replace `TOKEN_FROM_CXORKE1` with the real token. Pin the **same** version as `cxorke1` (example `v1.37.3+rke2r1`).

Before start, verify etcd ports both ways:
```
nc -vz 192.168.50.101 2380
# on cxorke1:  nc -vz 192.168.50.102 2380
```
```
sudo mkdir -p /etc/rancher/rke2
sudo tee /etc/rancher/rke2/config.yaml >/dev/null <<'EOF'
server: https://192.168.50.101:9345
token: TOKEN_FROM_CXORKE1
tls-san:
  - 192.168.50.101
  - 192.168.50.102
  - 192.168.50.103
  - cxorke1
  - cxorke2
  - cxorke3
EOF
sudo vim /etc/rancher/rke2/config.yaml

sudo apt install -y curl
curl -sfL https://get.rke2.io | sudo env INSTALL_RKE2_VERSION=v1.37.3+rke2r1 sh -
sudo systemctl enable rke2-server.service
sudo systemctl start rke2-server.service
sudo journalctl -u rke2-server -f
```
Default install type is **server** — do not set `INSTALL_RKE2_TYPE=agent`.

### 4. Join cxorke3 as server
Identical `config.yaml` (`server`, `token`, `tls-san`) on hostname `cxorke3` / `192.168.50.103`, then:
```
curl -sfL https://get.rke2.io | sudo env INSTALL_RKE2_VERSION=v1.37.3+rke2r1 sh -
sudo systemctl enable --now rke2-server.service
sudo journalctl -u rke2-server -f
```

### 5. Verify
```
kubectl get nodes -o wide
kubectl get nodes -l node-role.kubernetes.io/control-plane
```
Expected: three `Ready` nodes, each with `control-plane,etcd`.

```
sudo /var/lib/rancher/rke2/bin/etcdctl \
  --endpoints=https://127.0.0.1:2379 \
  --cacert=/var/lib/rancher/rke2/server/tls/etcd/server-ca.crt \
  --cert=/var/lib/rancher/rke2/server/tls/etcd/server-client.crt \
  --key=/var/lib/rancher/rke2/server/tls/etcd/server-client.key \
  member list
```
Expect three members.

### HA troubleshooting
- TLS / join cert errors: fix `tls-san` on `cxorke1`, restart `rke2-server`, retry.
- `MemberAdd request timed out`: UFW or Proxmox firewall blocking `2379`/`2380`; fix, `nc -vz` both ways, restart joiner.
- Version skew: same `INSTALL_RKE2_VERSION` on all servers.
- Only two servers online: add `cxorke3` before relying on failover.

## Ingress VIP (keepalived) — `*.rag.local` failover
Traefik (installed by `./auto/deploy.sh` on RKE2) is a **DaemonSet** with `hostNetwork` on `:443`, so every Ready server already terminates HTTPS. What was single-homed was DNS: `query.rag.local` → one node IP. Fix that with a floating VIP.

| Role | Address |
|------|---------|
| Ingress VIP (browsers / hosts) | `192.168.50.110` |
| Node IPs (kubectl, join, SSH) | `.101` / `.102` / `.103` |

Works with two servers (ingress moves if the VIP holder dies). Control-plane/etcd quorum still wants three servers; this VIP does **not** replace that.

Do this on **each** RKE2 server that should hold ingress (at least `cxorke1` + `cxorke2`). Deploy Traefik first if it is not already running (`./auto/deploy.sh` or `kubectl apply -f auto/04-traefik-rke2.yaml`).

### 1. UFW
Confirm peer VRRP and lab HTTPS (from the UFW section earlier):
```
sudo ufw status | grep -E '112|443'
```
If proto `112` from `$CLUSTER` is missing, re-add the cluster loop line for keepalived, then `sudo ufw reload`.

### 2. Install keepalived
```
sudo apt install -y keepalived
IFACE=$(ip -br route show default | awk '{print $5; exit}')
echo "IFACE=$IFACE"   # must be the LAN NIC (e.g. enp6s18)
hostname -I
```

### 3. Config per node
Pick **priority** by hostname (`cxorke1` highest). Use **unicast** peers so VRRP does not depend on multicast. Replace `IFACE` and the `unicast_*` block for this node.

**cxorke1** (`192.168.50.101`, priority `100`):
```
sudo tee /etc/keepalived/keepalived.conf >/dev/null <<'EOF'
vrrp_instance INGRESS {
  state BACKUP
  interface IFACE
  virtual_router_id 51
  priority 100
  advert_int 1
  authentication {
    auth_type PASS
    auth_pass ragvip01
  }
  unicast_src_ip 192.168.50.101
  unicast_peer {
    192.168.50.102
    192.168.50.103
  }
  virtual_ipaddress {
    192.168.50.110/24
  }
}
EOF
sudo sed -i "s/IFACE/$(ip -br route show default | awk '{print $5; exit}')/" /etc/keepalived/keepalived.conf
```

**cxorke2** — same file but `priority 90`, `unicast_src_ip 192.168.50.102`, and peers `.101` + `.103`.

**cxorke3** (when present) — `priority 80`, `unicast_src_ip 192.168.50.103`, peers `.101` + `.102`.

With only two nodes, omit the missing peer from `unicast_peer` (or leave it; keepalived ignores unreachable peers).

```
sudo systemctl enable --now keepalived
sudo systemctl status keepalived --no-pager
ip -br addr | grep 192.168.50.110 || echo 'VIP not on this node (OK if BACKUP)'
```

Exactly one server should show `192.168.50.110` on the LAN NIC.

### 4. Point clients at the VIP
On every workstation and on each server `/etc/hosts` (or lab DNS):
```
192.168.50.110  query.rag.local qdrant.rag.local ollama.rag.local docling.rag.local files.rag.local nodered.rag.local
```
In `kuloko/auto/custom.conf` set `INGRESS_VIP=192.168.50.110` so deploy’s hosts hint prints the VIP.

### 5. Failover check
```
# on the node that currently has .110:
sudo systemctl stop keepalived
# on the other server within a few seconds:
ip -br addr | grep 192.168.50.110
# from a workstation:
curl -skI --resolve query.rag.local:443:192.168.50.110 https://query.rag.local/ | head
sudo systemctl start keepalived   # on the node you stopped
```

### Ingress VIP notes
- Cert SANs stay hostnames only — do not browse by IP.
- kubectl / `server:` in kubeconfig stay on node IPs (or a future API VIP); this address is ingress-only.
- If HTTPS fails after failover, check Traefik is Ready on the new VIP holder: `kubectl -n kube-system get pods -l app.kubernetes.io/name=traefik -o wide`.

## Join agent (worker) nodes (optional)
Extra **workers** only — not `cxorke2`/`cxorke3`. Example: `cxorke-worker1` on a free `192.168.50.0/24` address. Add that IP to `$CLUSTER` UFW on every node first.

```
# on a server
/usr/local/bin/rke2 --version
sudo cat /var/lib/rancher/rke2/server/node-token
```
```
# on the worker
sudo mkdir -p /etc/rancher/rke2
sudo tee /etc/rancher/rke2/config.yaml >/dev/null <<'EOF'
server: https://192.168.50.101:9345
token: TOKEN_FROM_CXORKE1
EOF
sudo vim /etc/rancher/rke2/config.yaml

sudo apt install -y curl
curl -sfL https://get.rke2.io | sudo env INSTALL_RKE2_TYPE=agent INSTALL_RKE2_VERSION=v1.37.3+rke2r1 sh -
sudo systemctl enable --now rke2-agent.service
```
```
kubectl get nodes -o wide
```
Workers are `Ready` with roles `<none>`.

If the worker has a GPU: install the NVIDIA driver + toolkit, then `nvidia-ctk runtime configure` against `/var/lib/rancher/rke2/agent/etc/containerd/config.toml` and restart `rke2-agent`.
