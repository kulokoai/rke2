#!/usr/bin/env bash
# Appliance TLS for Kuloko: a private CA + a server certificate it signs.
#
# The desktop app (rustls) refuses a server certificate that is itself a CA
# (CA:TRUE) - which is what `openssl req -x509` makes. So: one CA, kept
# private, and a separate server certificate (CA:FALSE, serverAuth) for Caddy.
#
#   ./compose/make-appliance-cert.sh <out dir>
#
# Tested 2026-10-28 against rustls-webpki 0.103.15 (the desktop app's verifier):
# the server cert is accepted for query.rag.local; a CA:TRUE server cert (what
# deploy.sh line 97 makes today) is rejected with CaUsedAsEndEntity.
#
# Gives:  ca.crt      -> what clients trust (the desktop app's appliance-ca.pem)
#         ca.key      -> keep OFF the appliance's served paths; needed only to re-issue
#         server.crt  -> Caddy's certificate (server cert + CA, as a chain)
#         server.key  -> Caddy's key
set -euo pipefail
out=${1:?out dir}
mkdir -p "$out"
cd "$out"
umask 077

SANS="DNS:query.rag.local,DNS:files.rag.local,DNS:qdrant.rag.local,DNS:ollama.rag.local,DNS:docling.rag.local,DNS:nodered.rag.local"

# 1. The CA: 10 years, can sign only server certs under rag.local.
openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -sha256 \
  -keyout ca.key -out ca.crt -subj "/CN=Kuloko Appliance CA" \
  -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
  -addext "keyUsage=critical,keyCertSign,cRLSign" \
  -addext "nameConstraints=critical,permitted;DNS:rag.local" \
  -addext "subjectKeyIdentifier=hash"

# 2. The server certificate: 825 days, not a CA, server auth only.
openssl req -newkey rsa:2048 -nodes -sha256 \
  -keyout server.key -out server.csr -subj "/CN=query.rag.local"
cat > server.ext <<EOF
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=$SANS
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid
EOF
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial \
  -days 825 -sha256 -extfile server.ext -out server.leaf.crt

# Caddy serves the chain: server certificate first, then the CA.
cat server.leaf.crt ca.crt > server.crt
rm -f server.csr server.ext ca.srl
chmod 644 ca.crt server.crt
echo "done: ca.crt (trust this), server.crt + server.key (Caddy), ca.key (keep private)"
