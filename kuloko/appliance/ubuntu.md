# Appliance Ubuntu Config

### Setup Github
```
ssh-keygen -t ed25519  -C "mike@windows"
type $env:USERPROFILE\.ssh\id_github.pub
```
Enable SSH key:
```
sudo vim /etc/ssh/sshd_config

uncomment:
```
#PubkeyAuthentication yes
#AuthorizedKeysFile     .ssh/authorized_keys .ssh/authorized_keys2
#PasswordAuthentication yes
```
```
sudo systemctl stop ssh.socket
sudo systemctl disable ssh.socket
sudo systemctl stop ssh.socket
sudo systemctl disable ssh.socket
cat ~/.ssh/id_ed25519.pub

```
Open ports
```
## OS Config
### k3s API (so kubectl works from your Windows PC)
sudo ufw allow 6443/tcp

### Traefik Ingress (HTTP)
sudo ufw allow 80/tcp

### Traefik Ingress (HTTPS, if needed later)
sudo ufw allow 443/tcp

### PostgreSQL NodePort
sudo ufw allow 30432/tcp

### node-red port
sudo ufw allow 1880/tcp

### Enable ssh
sudo ufw allow 22/tcp

### Enable firewall if not already active
sudo ufw enable

### Verify
```
sudo ufw status

sudo iptables -L INPUT -n
```


### Tools
```
sudo apt update
sudo apt install openssh-server
sudo systemctl enable --now ssh
systemctl status ssh
sudo apt install net-tools
sudo apt install curl
curl --version
```
```
sudo visudo -f /etc/sudoers.d/mike
mike ALL=(ALL) NOPASSWD: ALL
sudo chmod 440 /etc/sudoers.d/mike

```
ssh mike@192.168.40.151 "mkdir -p ~/.ssh && chmod 700 ~/.ssh"
type $env:USERPROFILE\.ssh\id_rsa.pub | ssh mike@192.168.40.151 "cat >> ~/.ssh/authorized_keys"
ssh mike@192.168.40.151 "chmod 600 ~/.ssh/authorized_keys"


```
sudo apt install vim
```
### static ip
```
ip a
sudo vim /etc/netplan/01-manager-all.yaml
```
network:
  version: 2
  renderer: NetworkManager
  ethernets:
    enp4s0:
      dhcp4: no
      addresses:
        - 192.168.40.151/24
      routes:
        - to: default
          via: 192.168.40.1
      nameservers:
        addresses:
          - 1.1.1.1
          - 8.8.8.8

```
sudo chmod 600 /etc/netplan/01-network-manager-all.yaml
sudo netplan apply

```

### Mount data disk
```
lsblk -o NAME,SIZE,TYPE,MOUNTPOINT
```
Shows disks nvme0n1p1 1g and sda 931g
```
sudo wipefs -a /dev/sda
sudo parted /dev/sda --script mklabel gpt
sudo parted /dev/sda --script mkpart primary ext4 0% 100%
sudo mkfs.ext4 /dev/sda1
sudo mkdir -p /mnt/data
sudo blkid /dev/sda1
```
```
/dev/sda1: UUID="1072b879-67fc-4ffa-a799-68159fc30ca9" BLOCK_SIZE="4096" TYPE="ext4" PARTLABEL="primary" PARTUUID="a64f6ab1-608b-4b5a-9278-17698c249547"
```
Edit fstab
```
vim /etc/fstab
```
```
UUID=1072b879-67fc-4ffa-a799-68159fc30ca9  /mnt/data  ext4  defaults  0  2
```
```
sudo systemctl daemon-reload

sudo mount -a
df -h | grep /mnt/data
```

## Install k3s
```
sudo curl -sfL https://get.k3s.io | sudo sh -
sudo systemctl status k3s
cat /etc/rancher/k3s/k3s.yaml
```
Get kubeconfig
```
mkdir -p ~/.kube
sudo cp /etc/rancher/k3s/k3s.yaml ~/.kube/config
sudo chown $USER:$USER ~/.kube/config
export KUBECONFIG=$HOME/.kube/config
echo 'export KUBECONFIG=$HOME/.kube/config' >> ~/.bashrc
source ~/.bashrc
```

### Generate a self-signed cert

### Create a TLS secret
```
kubectl create secret tls rag-tls --cert=tls.crt --key=tls.key -n rag

kubectl delete secret rag-tls -n rag

openssl req -x509 -nodes -days 365 -newkey rsa:2048 \
  -keyout tls.key -out tls.crt \
  -subj "/CN=rag.local" \
  -addext "subjectAltName=DNS:n8n.rag.local,DNS:qdrant.rag.local,DNS:ollama.rag.local,DNS:docling.rag.local,DNS:files.rag.local,DNS:nodered.rag.local"

kubectl create secret tls rag-tls --cert=tls.crt --key=tls.key -n rag
```

## Nvidia support

Run this **on the appliance host before** `./auto/deploy.sh`. Deploy does **not** install the
driver or toolkit; it only applies Kuloko’s RuntimeClass + device-plugin manifests once the
host is healthy.

**Order of operations**

1. Install kernel headers + NVIDIA driver, reboot, verify with `nvidia-smi`.
2. Install the NVIDIA container toolkit and confirm `which nvidia-container-runtime`.
3. Restart k3s so it **auto-detects** `nvidia-container-runtime` and adds the `nvidia` runtime
   to its containerd config. **Do NOT write a custom `config.toml.tmpl`.**
4. Install the NVIDIA device plugin and patch its DaemonSet with `runtimeClassName: nvidia`
   (use the repo manifests below — they already include that and time-slicing).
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
After reboot:

```bash
nvidia-smi
```

If `nvidia-smi` fails or shows no GPU, stop here and fix the driver.

### 2. Install the NVIDIA container toolkit

```
curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey \
  | sudo gpg --dearmor -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
ARCH="$(dpkg --print-architecture)"
echo "deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://nvidia.github.io/libnvidia-container/stable/deb/${ARCH} /" \
  | sudo tee /etc/apt/sources.list.d/nvidia-container-toolkit.list
sudo apt update
sudo apt install -y nvidia-container-toolkit
which nvidia-container-runtime
```

Expect a path such as `/usr/bin/nvidia-container-runtime`.

### 3. Restart k3s (auto-detect — no custom tmpl)

**Do not** run `nvidia-ctk runtime configure … --config=…/config.toml.tmpl`.  
**Do not** hand-write `/var/lib/rancher/k3s/agent/etc/containerd/config.toml.tmpl`.

If an older guide left a custom tmpl behind, move it aside once so k3s can regenerate:

```

if [ -f /var/lib/rancher/k3s/agent/etc/containerd/config.toml.tmpl ]; then
  sudo mv /var/lib/rancher/k3s/agent/etc/containerd/config.toml.tmpl \
    /var/lib/rancher/k3s/agent/etc/containerd/config.toml.tmpl.bak.manual
fi
sudo systemctl restart k3s
sudo k3s kubectl wait --for=condition=Ready node --all --timeout=180s
# Live config should mention nvidia after auto-detect:
sudo grep -i nvidia /var/lib/rancher/k3s/agent/etc/containerd/config.toml | head
```

### 4. Device plugin + RuntimeClass (repo manifests)

From the kuloko checkout on the server (`~/repos/kuloko` or similar):

```
cd ~/repos/kuloko
sudo k3s kubectl apply -f auto/05-nvidia-runtimeclass.yaml
sudo k3s kubectl apply -f auto/06-nvidia-device-plugin.yaml
sudo k3s kubectl -n kube-system rollout status daemonset/nvidia-device-plugin-daemonset --timeout=300s
sudo k3s kubectl get nodes -o custom-columns=NAME:.metadata.name,GPU:.status.allocatable.nvidia\\.com/gpu
```

Expect allocatable GPUs **3** (time-slicing: Ollama + Docling + face). The DaemonSet already sets
`runtimeClassName: nvidia` and `privileged: true`.

### 5. Test pod

```
# Namespace may not exist yet on a fresh box:
sudo k3s kubectl apply -f auto/00-namespace.yaml
sudo k3s kubectl -n rag delete pod nvidia-smoke --ignore-not-found --force --grace-period=0
cat <<'EOF' | sudo k3s kubectl -n rag apply -f -
apiVersion: v1
kind: Pod
metadata:
  name: nvidia-smoke
  namespace: rag
spec:
  restartPolicy: Never
  runtimeClassName: nvidia
  containers:
    - name: nvidia-smoke
      image: nvidia/cuda:12.4.1-base-ubuntu22.04
      command: ["nvidia-smi"]
      resources:
        requests:
          nvidia.com/gpu: "1"
        limits:
          nvidia.com/gpu: "1"
EOF
sudo k3s kubectl -n rag wait --for=jsonpath='{.status.phase}'=Succeeded pod/nvidia-smoke --timeout=180s
sudo k3s kubectl -n rag logs nvidia-smoke
sudo k3s kubectl -n rag delete pod nvidia-smoke
```

If the pod is `UnexpectedAdmissionError` with `no healthy devices present`, the runtime/plugin
path is still wrong — re-check steps 2–3 (no custom tmpl), then restart the device-plugin pod.

When step 5 succeeds, run `./auto/deploy.sh`.