#!/usr/bin/env bash
# Installs the daily sync on a Raspberry Pi. Safe to run again after an update.
# Run as your normal user from anywhere: bash deploy/pi/setup.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
dir=$PWD

fail() { echo "Stopped: $1" >&2; exit 1; }

[ "$(id -u)" -ne 0 ] || fail 'run this as your normal user, not with sudo'
case $dir in *[!A-Za-z0-9/._-]*) fail "move the app to a folder without spaces or symbols: $dir" ;; esac
command -v node >/dev/null || fail 'install Node 24.11 or later first'
node -e 'const [a, b] = process.versions.node.split(".").map(Number);
  process.exit(a > 24 || (a === 24 && b >= 11) ? 0 : 1)' || fail "Node $(node -v) is too old; 24.11 or later is needed"
[ -f .env ] || fail 'create .env first: cp .env.example .env && nano .env'

chmod 600 .env
mkdir -p data
chmod 700 data
npm ci --omit=dev --no-audit --no-fund

for unit in budget-sync.service budget-sync-failed.service budget-sync.timer; do
  sed -e "s|@USER@|$(id -un)|" -e "s|@DIR@|$dir|" -e "s|@NODE@|$(node -p process.execPath)|" \
    "deploy/pi/$unit" | sudo tee "/etc/systemd/system/$unit" >/dev/null
done
sudo systemctl daemon-reload
sudo systemctl enable --now budget-sync.timer
systemctl list-timers budget-sync.timer --no-pager
