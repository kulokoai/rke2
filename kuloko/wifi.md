# Ubuntu Server Wi-Fi Hotspot → Windows Client

This guide turns an Ubuntu Server machine (with a Wi-Fi adapter that supports AP mode) into a Wi-Fi hotspot, then connects a Windows PC to it.

## 1. Prerequisites

- Ubuntu Server 20.04 / 22.04 / 24.04
- A Wi-Fi adapter that supports **AP (Access Point) mode**
- Root / `sudo` access
- Optional: a second interface (Ethernet) if you want to share internet

Check whether your Wi-Fi card supports AP mode:

```bash
# Find wireless interface name (e.g. wlan0, wlp3s0)
iw dev

# Check AP support — look for "AP" under "Supported interface modes"
iw list | grep -A 10 "Supported interface modes"
```

## 2. Option A — Quick Hotspot with NetworkManager (recommended)

If `NetworkManager` is installed (default on many Ubuntu Server images with `nmcli`):

```bash
# Install if missing
sudo apt update
sudo apt install -y network-manager

# Confirm your wireless device name
nmcli device

# Create the hotspot (replace wlan0, SSID, and password)
sudo nmcli device wifi hotspot \
    ifname wlan0 \
    con-name my-hotspot \
    ssid MyUbuntuAP \
    password "ChangeMe12345"

# Show connection details (SSID, password, band)
sudo nmcli device wifi show-password

# Make it start automatically on boot
sudo nmcli connection modify my-hotspot connection.autoconnect yes

# Manage the hotspot later
sudo nmcli connection up my-hotspot
sudo nmcli connection down my-hotspot
```

By default this creates a 2.4 GHz WPA2 hotspot on `10.42.0.0/24` with DHCP and NAT already configured by NetworkManager — you can skip to **Section 4** to connect from Windows.

## 3. Option B — Manual Setup with hostapd + dnsmasq

Use this if you are not using NetworkManager or want full control.

### 3.1 Install packages

```bash
sudo apt update
sudo apt install -y hostapd dnsmasq iptables

# hostapd ships masked on some releases
sudo systemctl unmask hostapd
sudo systemctl enable hostapd
```

### 3.2 Give the Wi-Fi interface a static IP

Assuming your wireless interface is `wlan0` and uplink (internet) interface is `eth0`.

Create `/etc/netplan/99-hotspot.yaml`:

```yaml
network:
  version: 2
  renderer: networkd
  wifis:
    wlan0:
      dhcp4: no
      addresses: [192.168.50.1/24]
      access-points:
        "placeholder":
          password: "placeholder"
```

Apply it:

```bash
sudo chmod 600 /etc/netplan/99-hotspot.yaml
sudo netplan apply
```

(The access-point block is a placeholder — `hostapd` will take over the radio.)

### 3.3 Configure hostapd

Create `/etc/hostapd/hostapd.conf`:

```conf
interface=wlan0
driver=nl80211
ssid=MyUbuntuAP
hw_mode=g
channel=6
country_code=US
ieee80211n=1
wmm_enabled=1
auth_algs=1
wpa=2
wpa_key_mgmt=WPA-PSK
wpa_pairwise=CCMP
rsn_pairwise=CCMP
wpa_passphrase=ChangeMe12345
```

Point the service at it:

```bash
sudo sed -i 's|#DAEMON_CONF=.*|DAEMON_CONF="/etc/hostapd/hostapd.conf"|' /etc/default/hostapd
```

### 3.4 Configure dnsmasq (DHCP for clients)

Back up the default and write a minimal config:

```bash
sudo mv /etc/dnsmasq.conf /etc/dnsmasq.conf.bak
sudo tee /etc/dnsmasq.conf >/dev/null <<'EOF'
interface=wlan0
bind-interfaces
dhcp-range=192.168.50.10,192.168.50.100,255.255.255.0,24h
domain-needed
bogus-priv
server=1.1.1.1
server=8.8.8.8
EOF
```

### 3.5 Enable IP forwarding and NAT (for internet sharing)

```bash
# Enable forwarding now and at boot
sudo sed -i 's|#net.ipv4.ip_forward=1|net.ipv4.ip_forward=1|' /etc/sysctl.conf
sudo sysctl -p

# NAT from wlan0 clients out through eth0
sudo iptables -t nat -A POSTROUTING -o eth0 -j MASQUERADE
sudo iptables -A FORWARD -i eth0 -o wlan0 -m state --state RELATED,ESTABLISHED -j ACCEPT
sudo iptables -A FORWARD -i wlan0 -o eth0 -j ACCEPT

# Persist iptables across reboots
sudo apt install -y iptables-persistent
sudo netfilter-persistent save
```

### 3.6 Start the services

```bash
sudo systemctl restart hostapd
sudo systemctl restart dnsmasq

# Check status
sudo systemctl status hostapd --no-pager
sudo systemctl status dnsmasq --no-pager
```

If `hostapd` fails to start, the most common cause is another service (e.g. `wpa_supplicant` or `NetworkManager`) holding the radio:

```bash
sudo rfkill unblock wifi
sudo systemctl stop wpa_supplicant
sudo systemctl disable wpa_supplicant
# If NetworkManager is installed but not used for Wi-Fi, tell it to ignore wlan0
```

## 4. Connect from a Windows PC

### GUI

1. Click the network icon in the system tray.
2. Find the SSID (`MyUbuntuAP`) in the list.
3. Click **Connect**, enter the password (`ChangeMe12345`).
4. Choose **Public network** when prompted.

### PowerShell (optional)

Run PowerShell as Administrator:

```powershell
# List visible networks
netsh wlan show networks

# Create a profile file (once)
$profile = @'
<?xml version="1.0"?>
<WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1">
  <name>MyUbuntuAP</name>
  <SSIDConfig>
    <SSID><name>MyUbuntuAP</name></SSID>
  </SSIDConfig>
  <connectionType>ESS</connectionType>
  <connectionMode>auto</connectionMode>
  <MSM>
    <security>
      <authEncryption>
        <authentication>WPA2PSK</authentication>
        <encryption>AES</encryption>
        <useOneX>false</useOneX>
      </authEncryption>
      <sharedKey>
        <keyType>passPhrase</keyType>
        <protected>false</protected>
        <keyMaterial>ChangeMe12345</keyMaterial>
      </sharedKey>
    </security>
  </MSM>
</WLANProfile>
'@
$profile | Out-File -Encoding ASCII "$env:TEMP\MyUbuntuAP.xml"

# Import and connect
netsh wlan add profile filename="$env:TEMP\MyUbuntuAP.xml"
netsh wlan connect name="MyUbuntuAP"

# Verify
ipconfig
ping 192.168.50.1     # Option B gateway
# or
ping 10.42.0.1        # Option A (nmcli) gateway
```

## 5. Verification on the Ubuntu side

```bash
# Associated clients (Option B)
sudo iw dev wlan0 station dump

# DHCP leases (Option B)
cat /var/lib/misc/dnsmasq.leases

# Associated clients (Option A)
nmcli device show wlan0
```

## 6. Troubleshooting

- **No AP mode**: `iw list` must list `AP` under supported interface modes. If not, use a USB adapter with a supported chipset (Atheros, Ralink/MediaTek MT76, Realtek 88x2bu with AP firmware).
- **SSID not visible on Windows**: many USB dongles only do 2.4 GHz — keep `hw_mode=g` / `channel=6`.
- **`hostapd` exits immediately**: `sudo journalctl -u hostapd -n 50 --no-pager` and ensure nothing else owns `wlan0`.
- **Connected but no internet**: confirm `net.ipv4.ip_forward=1`, NAT rules present (`sudo iptables -t nat -L -n`), and uplink interface name is correct in the `MASQUERADE` rule.
- **Wrong country code**: set `country_code=` in `hostapd.conf` and run `sudo iw reg set US` (or your country).

## 7. Teardown

```bash
# Option A
sudo nmcli connection down my-hotspot
sudo nmcli connection delete my-hotspot

# Option B
sudo systemctl stop hostapd dnsmasq
sudo systemctl disable hostapd dnsmasq
sudo iptables -t nat -F
sudo iptables -F FORWARD
sudo netfilter-persistent save
sudo rm /etc/netplan/99-hotspot.yaml && sudo netplan apply
```
