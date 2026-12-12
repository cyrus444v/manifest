#!/bin/sh
# Apply the Manifest sandbox on the TDX VM. Run as root, from the repo root.
# Does not print secret values. Revert with scripts/sandbox/revert.sh.
set -eu
cd "$(dirname "$0")/../.."
if [ "$(id -u)" -ne 0 ]; then
  echo "apply.sh must run as root on the VM" >&2
  exit 1
fi

if ! id manifest-harness >/dev/null 2>&1; then
  useradd --system --create-home --home-dir /var/lib/manifest-harness --shell /usr/sbin/nologin manifest-harness
fi
if ! id manifest-agent >/dev/null 2>&1; then
  useradd --system --create-home --home-dir /var/lib/manifest-agent --shell /usr/sbin/nologin manifest-agent
fi
if ! getent group manifest-ipc >/dev/null 2>&1; then
  groupadd --system manifest-ipc
fi
usermod -aG manifest-ipc manifest-harness
usermod -aG manifest-ipc manifest-agent

install -d -o manifest-harness -g manifest-harness -m 750 .keys data
if [ -d .keys ]; then chown -R manifest-harness:manifest-harness .keys; fi
if [ -d data ]; then chown -R manifest-harness:manifest-harness data; fi
if [ -f .env ]; then
  umask 077
  grep -v '^ANTHROPIC_API_KEY=' .env > /var/lib/manifest-harness/env || true
  chown manifest-harness:manifest-harness /var/lib/manifest-harness/env
  chmod 600 /var/lib/manifest-harness/env
  {
    grep '^ANTHROPIC_MODEL=' .env || true
    grep '^ANTHROPIC_API_KEY=' .env || true
  } > /var/lib/manifest-agent/env
  chown manifest-agent:manifest-agent /var/lib/manifest-agent/env
  chmod 600 /var/lib/manifest-agent/env
  echo "split .env into harness and agent files (values not printed)"
else
  echo "no .env in the repo root; create the two env files by hand" >&2
fi

host_of() {
  # Print only the hostname of a URL. Never print a path or query (those can be API keys).
  printf '%s' "$1" | sed -e 's#^[a-zA-Z][a-zA-Z0-9+.-]*://##' -e 's#/.*##' -e 's/:.*//'
}

rpc_url="${RPC_URL:-https://api.devnet.solana.com}"
if [ -f .env ]; then
  line=$(grep '^RPC_URL=' .env | head -1 || true)
  if [ -n "$line" ]; then rpc_url=${line#RPC_URL=}; rpc_url=${rpc_url#\"}; rpc_url=${rpc_url%\"}; fi
fi
rpc_host=$(host_of "$rpc_url")

resolve() {
  getent ahosts "$1" 2>/dev/null | awk '$1 ~ /^[0-9.]+$/ {print $1}' | sort -u | paste -sd ', ' -
}

echo "resolved allow-list:"
for host in api.anthropic.com "$rpc_host" imap.gmail.com api.trustedservices.intel.com; do
  ips=$(resolve "$host")
  echo "  $host -> ${ips:-NONE}"
done

agent_uid=$(id -u manifest-agent)
harness_uid=$(id -u manifest-harness)
agent_ips=$(resolve api.anthropic.com)
rpc_ips=$(resolve "$rpc_host")
imap_ips=$(resolve imap.gmail.com)
intel_ips=$(resolve api.trustedservices.intel.com)
for pair in "api.anthropic.com:$agent_ips" "$rpc_host:$rpc_ips" "imap.gmail.com:$imap_ips" "api.trustedservices.intel.com:$intel_ips"; do
  name=${pair%%:*}; ips=${pair#*:}
  if [ -z "$ips" ]; then echo "no IPv4 for $name" >&2; exit 1; fi
done

nft delete table inet manifest_sandbox 2>/dev/null || true
nft -f - <<EOF
table inet manifest_sandbox {
  chain output {
    type filter hook output priority 0; policy accept;
    meta skuid $agent_uid jump agent
    meta skuid $harness_uid jump harness
  }
  chain agent {
    ct state established,related accept
    ip daddr 127.0.0.53 udp dport 53 accept
    ip daddr 127.0.0.53 tcp dport 53 accept
    ip daddr { $agent_ips } tcp dport 443 accept
    log prefix "manifest-agent-drop " counter drop
  }
  chain harness {
    ct state established,related accept
    ip daddr 127.0.0.53 udp dport 53 accept
    ip daddr 127.0.0.53 tcp dport 53 accept
    ip daddr { $rpc_ips } tcp dport 443 accept
    ip daddr { $imap_ips } tcp dport 993 accept
    ip daddr { $intel_ips } tcp dport 443 accept
    log prefix "manifest-harness-drop " counter drop
  }
}
EOF
echo "nftables table inet manifest_sandbox installed (other users are not filtered)"
echo "socket group manifest-ipc mode 0660: export MANIFEST_SOCKET_GROUP=manifest-ipc"
echo "agent uid=$agent_uid harness uid=$harness_uid"
echo "export MANIFEST_AGENT_UID=$agent_uid MANIFEST_AGENT_GID=$(id -g manifest-agent)"
