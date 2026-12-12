#!/bin/sh
# Run on the VM after apply.sh. Appends results to docs/SANDBOX.md.
# Does not print secret values.
set -u
cd "$(dirname "$0")/../.."
out=$(mktemp)
fail=0
note() { printf '%s\n' "$1" | tee -a "$out"; }

note "### Proof run $(date -u +%Y-%m-%dT%H:%M:%SZ)"

if [ "$(id -u)" -ne 0 ]; then
  note "(a) skipped: not root"
  note "(b) skipped: not root"
  note "(c) skipped: not root"
  note "(d) skipped: not root"
  fail=1
else
  if sudo -u manifest-agent curl -fsS --max-time 10 -o /dev/null https://example.com; then
    note "(a) FAIL: manifest-agent reached example.com"
    fail=1
  else
    note "(a) pass: manifest-agent cannot curl https://example.com"
  fi
  if [ ! -d .keys ]; then
    note "(b) FAIL: .keys is missing (run apply.sh first)"
    fail=1
  elif sudo -u manifest-agent ls .keys >/dev/null 2>&1; then
    note "(b) FAIL: manifest-agent listed .keys"
    fail=1
  else
    note "(b) pass: manifest-agent cannot list .keys"
  fi
  code=$(sudo -u manifest-harness curl -sS --max-time 15 -o /dev/null -w '%{http_code}' https://api.devnet.solana.com || true)
  if [ "$code" = "000" ] || [ -z "$code" ]; then
    note "(c) FAIL: manifest-harness did not reach devnet RPC (http $code)"
    fail=1
  else
    note "(c) pass: manifest-harness reached api.devnet.solana.com (http $code)"
  fi
  agent_uid=$(id -u manifest-agent)
  agent_gid=$(id -g manifest-agent)
  if HARNESS_MODE=split CHAIN=off SIGNER=mock AGENT=replay INBOX_SOURCE= PAY_MODE= \
      MANIFEST_DROP_PRIVS=1 MANIFEST_SOCKET_GROUP=manifest-ipc \
      MANIFEST_AGENT_UID="$agent_uid" MANIFEST_AGENT_GID="$agent_gid" \
      npx tsx src/sidecar/launch.ts scene1 scene2 scene2_compromised scene3 scene4; then
    note "(d) pass: CHAIN=off split replay finished"
  else
    note "(d) FAIL: CHAIN=off split replay exited non-zero"
    fail=1
  fi
fi

doc=docs/SANDBOX.md
tmp=$(mktemp)
awk -v block="$(cat "$out")" '
  $0 == "<!-- PROOF START -->" { print; print block; skip=1; next }
  $0 == "<!-- PROOF END -->" { skip=0 }
  skip != 1 { print }
' "$doc" > "$tmp"
mv "$tmp" "$doc"
rm -f "$out"
echo "wrote proof into $doc"
exit "$fail"
