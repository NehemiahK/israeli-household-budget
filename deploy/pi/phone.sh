#!/usr/bin/env bash
# Lets phones on the home Wi-Fi open the dashboard and sort spending. Safe to run again.
# Add --new-certificate if the address changed or the certificate ran out; phones then need the new one.
# Run as your normal user: bash deploy/pi/phone.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
dir=$PWD
fail() { echo "Stopped: $1" >&2; exit 1; }
[ "$(id -u)" -ne 0 ] || fail 'run this as your normal user, not with sudo'
case $dir in *[!A-Za-z0-9/._-]*) fail "move the app to a folder without spaces or symbols: $dir" ;; esac
[ -f data/budget.db ] || fail 'there is no database here yet; run a sync first'
command -v openssl >/dev/null || fail 'install openssl first'

if [ ! -f phone/server.crt ] || [ "${1:-}" = --new-certificate ]; then
  ip=$(ip -4 route get 192.0.2.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p')
  bash deploy/pi/make-certificate.sh "$dir/phone" "$(hostname | tr '[:upper:]' '[:lower:]').local" "$ip"
fi
sed -e "s|@USER@|$(id -un)|" -e "s|@DIR@|$dir|g" -e "s|@NODE@|$(node -p process.execPath)|" \
  deploy/pi/budget-phone.service | sudo tee /etc/systemd/system/budget-phone.service >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable --quiet budget-phone.service
sudo systemctl restart budget-phone.service
sleep 3
systemctl is-active --quiet budget-phone.service || { sudo journalctl -u budget-phone -n 20 --no-pager; fail 'it did not start'; }
echo "Running at https://$(head -1 phone/hosts):8443"
echo "Certificate for the phones: $dir/phone/budget-at-home.crt"
[ -f phone/private.json ] || sudo journalctl -u budget-phone -n 20 --no-pager -o cat | grep 'Setup code' | tail -1
