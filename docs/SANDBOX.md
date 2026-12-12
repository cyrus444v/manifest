# Sandbox

Process split and network isolation for the Intel TDX VM. Nothing here runs unless a human applies it. The default `npm run agent` path does not read these scripts.

`HARNESS_MODE=split` (`npm run split`) starts two processes:

- **Sidecar** (`src/sidecar/server.ts`) holds the signer, Solana keys, IMAP credentials, master data, the harness rules, receipt building, and the chain. It listens on a Unix socket (mode `0600`, or `0660` and group `manifest-ipc` when `MANIFEST_SOCKET_GROUP` is set). The only request it accepts is `{name, args}`. The reply is `{content, is_error}`.
- **Agent** (`src/agent/split-entry.ts`) is the Anthropic tool-use loop. Its environment is only `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`, and `MANIFEST_SOCKET`. It does not load dotenv or key files.

`src/run.ts` does not look at `HARNESS_MODE`. A final run that calls `src/run.ts` stays single-process even if the variable is set in the shell.

## Why the quote is fetched as root, then the process drops

Reading a TDX quote from configfs (`/sys/kernel/config/tsm/report`) requires root. `TdxSigner.init` does that inside `makeContext()`, while the sidecar is still root, and keeps the signing key in memory only. After the quote exists, `MANIFEST_DROP_PRIVS=1` calls `setgid` then `setuid` to `manifest-harness` before the socket accepts a request. Request handling is then not root. A bug in tool execution cannot use the root uid, and the key is never written to disk for the drop.

On a laptop this flag stays unset. The mock signer does not need root.

## Users

`scripts/sandbox/apply.sh` (root, on the VM) creates:

| User | Owns | Does not own |
|---|---|---|
| `manifest-harness` | `.keys/`, `data/`, `/var/lib/manifest-harness/env` (the repo `.env` with `ANTHROPIC_API_KEY` removed) | the Anthropic key |
| `manifest-agent` | `/var/lib/manifest-agent/env` (`ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL` only) | `.keys/`, the harness env, `data/` |

Both users are in group `manifest-ipc` and nobody else should be. That group is the only shared access to the socket. Node's `spawn` sets one gid and does not apply supplementary groups, so the launcher starts the agent with egid `manifest-ipc` when `MANIFEST_SOCKET_GROUP` is set. The sidecar calls `setgroups` (harness gid plus that group) before `setgid`/`setuid`, then `chgrp`s the socket. It does not keep root's other groups.

## Egress

`apply.sh` resolves these names to IPv4 at apply time, prints the addresses, and installs `table inet manifest_sandbox`. The output chain policy stays **accept** so root and SSH are not cut off. Only the two uids are filtered:

- `manifest-agent` → `api.anthropic.com:443`
- `manifest-harness` → the devnet RPC host from `RPC_URL` (default `api.devnet.solana.com`) port 443, `imap.gmail.com:993`, `api.trustedservices.intel.com:443`
- anything else from those uids is logged (`manifest-agent-drop` / `manifest-harness-drop`) and dropped

Revert: `sudo scripts/sandbox/revert.sh` (deletes the table, does not delete the users).

## Honest limits

- The allow-list is a set of IPs captured when `apply.sh` ran. Anthropic, Google, Intel, and the RPC provider rotate addresses. After a rotation the live call fails closed until someone re-runs `apply.sh`.
- DNS (port 53) is not allowed. `apply.sh` resolves names itself, as root. The Anthropic SDK and the Solana client call `getaddrinfo` later and that lookup is dropped. A live split run needs the hosts pinned, or a deliberate DNS exception added by hand. `prove.sh` checks `example.com` and `api.devnet.solana.com` by name; if DNS is dropped, (a) still passes (the connect fails) and (c) fails until the harness is allowed to resolve or the check is pointed at the printed IP.
- TDX measures the VM image (MRTD), not these binaries. Replacing the sidecar or the agent on disk does not change the quote.
- The socket is local. nftables does not see Unix sockets, which is what we want: the agent reaches the sidecar without an IP allow-list entry.
- `prove.sh` is the check. It is not a pentest and it does not print secrets.

## What to run on the VM, after the final single-process run

```sh
sudo -i
cd /path/to/manifest
scripts/sandbox/apply.sh
set -a
. /var/lib/manifest-harness/env
. /var/lib/manifest-agent/env
set +a
MANIFEST_DROP_PRIVS=1 MANIFEST_SOCKET_GROUP=manifest-ipc \
  MANIFEST_AGENT_UID=$(id -u manifest-agent) \
  HARNESS_MODE=split SIGNER=tdx CHAIN=program PROGRAM_REQUIRE_TDX=1 \
  AGENT=live INBOX_SOURCE=imap PAY_MODE=direct \
  npm run split -- scene1 scene2 scene3 scene4 live
scripts/sandbox/prove.sh
```

Source both env files in the root shell. The sidecar deletes `ANTHROPIC_API_KEY` after startup; the launcher passes that key only to the agent. Do not put the Anthropic key back into the harness environment. A plain `sudo npm run split` drops the sourced variables. The quote fetch still happens as root at sidecar start, then the process drops. `MANIFEST_AGENT_GID` is not required: the launcher resolves `manifest-ipc` itself.

<!-- PROOF START -->
Not run from this commit. `sudo scripts/sandbox/prove.sh` on the VM replaces this block.
<!-- PROOF END -->
