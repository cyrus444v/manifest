#!/bin/sh
# Remove the Manifest nftables table. Does not delete the system users.
set -eu
if [ "$(id -u)" -ne 0 ]; then
  echo "revert.sh must run as root" >&2
  exit 1
fi
nft delete table inet manifest_sandbox
echo "removed table inet manifest_sandbox"
