#!/usr/bin/env bash
# Makes the certificate that lets phones check they are talking to this machine.
# Usage: make-certificate.sh FOLDER NAME [IP-ADDRESS]
set -euo pipefail
umask 077
folder=$1 name=$2 ip=${3:-}
mkdir -p "$folder"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
sans="DNS:$name" limits="critical,permitted;DNS:$name"
if [ -n "$ip" ]; then
  sans="$sans,IP:$ip" limits="$limits,permitted;IP:$ip/255.255.255.255"
else
  limits="$limits,excluded;IP:0.0.0.0/0.0.0.0"
fi
cat > "$work/config" <<CONFIG
[req]
distinguished_name = dn
prompt = no
[dn]
CN = Budget at home
[root]
basicConstraints = critical,CA:TRUE,pathlen:0
keyUsage = critical,keyCertSign
subjectKeyIdentifier = hash
nameConstraints = $limits
[server]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = $sans
authorityKeyIdentifier = keyid
CONFIG
# Phones will trust this root, so it is only good for this one machine's name, and its key is
# thrown away at the end: nobody can use it to pose as another website. Phones accept at most 825 days.
openssl ecparam -name prime256v1 -genkey -noout -out "$work/root.key"
openssl req -x509 -new -sha256 -days 820 -key "$work/root.key" -config "$work/config" -extensions root -out "$work/root.crt"
openssl ecparam -name prime256v1 -genkey -noout -out "$work/server.key"
openssl req -new -sha256 -key "$work/server.key" -config "$work/config" -subj "/CN=Budget server" -out "$work/server.csr"
openssl x509 -req -sha256 -days 820 -in "$work/server.csr" -CA "$work/root.crt" -CAkey "$work/root.key" \
  -set_serial "0x$(openssl rand -hex 8)" -extfile "$work/config" -extensions server -out "$work/server.crt" 2>/dev/null
openssl verify -CAfile "$work/root.crt" "$work/server.crt" >/dev/null
mv "$work/server.key" "$work/server.crt" "$folder/"
mv "$work/root.crt" "$folder/budget-at-home.crt"
printf '%s\n' "$name" $ip > "$folder/hosts"
