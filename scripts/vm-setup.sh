#!/usr/bin/env bash
# Run once on the fresh Intel TDX VM (Ubuntu 24.04): bash scripts/vm-setup.sh
set -euo pipefail

echo "== TDX check =="
sudo dmesg | grep -i tdx | head -5 || echo "WARNING: no TDX lines in dmesg"

echo "== configfs-tsm =="
if [ ! -d /sys/kernel/config/tsm/report ]; then
  sudo mount -t configfs none /sys/kernel/config || true
fi
ls /sys/kernel/config/tsm/report >/dev/null && echo "configfs-tsm OK" || echo "WARNING: /sys/kernel/config/tsm/report missing"

echo "== Node 24, git, xxd =="
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs git xxd
node --version

echo "== Manual quote test (zeros as REPORT_DATA) =="
R=/sys/kernel/config/tsm/report/manual0
sudo mkdir -p "$R"
head -c 64 /dev/zero | sudo tee "$R/inblob" > /dev/null
echo "provider: $(sudo cat $R/provider)"
sudo cat "$R/outblob" > quote-manual.bin
ls -l quote-manual.bin
echo "Done. Next: npm install && sudo node src/attest-cli.ts --offline"
