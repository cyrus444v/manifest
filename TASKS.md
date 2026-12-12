# TASKS.md — claim before coding (see AGENTS.md). Format: id · owner · status · owns

## HANDOFF (rewrite at end of every session)
- Done T23 (grok, branch grok/T23-sandbox, not merged): HARNESS_MODE=split. Sidecar holds signer, chain, IMAP, master data, rules, receipts. Agent env is ANTHROPIC_API_KEY, ANTHROPIC_MODEL, MANIFEST_SOCKET. src/run.ts ignores the flag. Replay of scene1, scene2, scene2_compromised, scene3, scene4 matches single-process decisions (CHAIN=off, mock). Sandbox scripts are not applied.
- VM, as root, after the final single-process run: `cd /path/to/manifest && scripts/sandbox/apply.sh && set -a && . /var/lib/manifest-harness/env && . /var/lib/manifest-agent/env && set +a && MANIFEST_DROP_PRIVS=1 MANIFEST_SOCKET_GROUP=manifest-ipc MANIFEST_AGENT_UID=$(id -u manifest-agent) HARNESS_MODE=split SIGNER=tdx CHAIN=program PROGRAM_REQUIRE_TDX=1 AGENT=live INBOX_SOURCE=imap PAY_MODE=direct npm run split -- scene1 scene2 scene3 scene4 live && scripts/sandbox/prove.sh`. Revert with `scripts/sandbox/revert.sh`.
- Done T22 (grok): docs/SUBMISSION.md. Placeholders, do not invent: final-run payment tx, T20 rejected-replay simulation, video link. T21 tamper demo is in-memory and unpublished. T19 DCAP is on main (c4a9ae6).
- Next is the fresh final program + TDX run via src/run.ts. Program Bb8dBf17ikGc8XNrS8kMXob56SBHUuNsEhzbrWrLMY9z cannot be reused. VM: `git pull && npm ci`, funded `.keys/fee-payer.json` and `.keys/treasury.json`. New keypairs `.keys/manifest-final.json` and `.keys/manifest-final-buffer.json`; sed the new id over Bb8dBf17… in programs/manifest/src/lib.rs (never commit that edit); `npx tsx scripts/deploy-program.ts`.
- Shell A, keep it running: archive data/receipts.jsonl, then `sudo -E env PATH="$PATH" SIGNER=tdx CHAIN=program PROGRAM_REQUIRE_TDX=1 PROGRAM_KEY_WAIT_MS=600000 PAY_MODE=direct AGENT=live INBOX_SOURCE=imap PAYER_KEYPAIR=.keys/fee-payer.json FEE_PAYER_KEYPAIR=.keys/fee-payer.json MANIFEST_PROGRAM_ID="$MANIFEST_PROGRAM_ID" npx tsx src/run.ts scene1 scene2 scene3 scene4 live`.
- Shell B: `FEE_PAYER_KEYPAIR=.keys/fee-payer.json MANIFEST_PROGRAM_ID=<same> npx tsx scripts/deploy-program.ts --set-harness-key <printed TDX pubkey>`. Then `npm run verify && node scripts/verify-dcap.mjs && node scripts/anchor-dcap.mjs`. Publish the matching files with `npm run publish:web`.
- Gotcha: PROGRAM_REQUIRE_TDX=1 refuses a mock fallback. Do not emit receipts before shell B registers the TDX key. This run is PAY_MODE=direct; CHAIN=devnet remains the fallback. Laptop data/dcap.json is the existing quote, not the final program run.

## T1 M1 receipts + MockSigner + harness — claude — done
## T2 M2 devnet memo anchor + USDC pay + scripts/setup-devnet.ts — claude — done (verified on devnet)
owns: src/solana/, scripts/setup-devnet.ts, .env.example

## T3 M3 verification page — cyrus — done
owns: web/  (only); needs: package.json "web" script
spec:
- Vite vanilla TS in `web/` (root `web/index.html`, `web/main.ts`, `web/vite.config.ts` with `publicDir: '../data'`
  so `/receipts.jsonl` and `/attestation.json` are served live; fetch with `cache: 'no-store'`). `npm run web` = `vite web`.
- Top: attestation panel from `/attestation.json`: genuine (mode, pubkey, PDA, measurement, expiry) vs red **MOCK ATTESTATION** badge (+ fallback_reason if present).
- Table of receipts: time, decision chip (ALLOWED green / BLOCKED red), tool, rule that fired, amount (`receipt.payment.amount_usdc` or `args.amount_usdc`), carrier, Explorer link
  `https://explorer.solana.com/tx/<chain.anchor_tx>?cluster=devnet` (hide if null).
- "Verify" button per row, fully client-side, showing each check green/red:
  1. recompute sha256(canonicalize(receipt)) == hash (import `../src/receipts/canonical.ts`; hashes via `@noble/hashes`)
  2. Ed25519 verify(sig over hash bytes, signer_pubkey) with `tweetnacl`, and signer_pubkey == attestation.signer_pubkey
  3. chain link: prev_receipt_hash == previous row's hash (row 0: "0"*64)
  4. if chain.anchor_tx: JSON-RPC `getTransaction` (encoding `jsonParsed`, maxSupportedTransactionVersion 0, commitment `confirmed`) to
     `import.meta.env.VITE_RPC_URL ?? 'https://api.devnet.solana.com'`; find the memo (parsed instruction of program `spl-memo`, or log line
     `Program log: Memo (len N): "..."`), check it equals `manifest:v1:<hash>:<sig>`; for pay rows also show the USDC transfer amount/recipient.
  5. if attestation.attested_signer_pda: `getAccountInfo` exists (base64); show measurement + expiry (layout: ask claude, T4). Mock ⇒ show "no on-chain attestation (mock)".
- No @solana/web3.js in the browser (Buffer polyfill pain): raw fetch JSON-RPC + bs58 + tweetnacl + @noble/hashes (all already in package.json).
- Demo scene 3: edit one byte in data/receipts.jsonl → reload → that row's hash check goes red. Make that obvious.
- Plain, readable CSS; no frameworks.

## T4 M4 real enclave / Mode A — claude — BLOCKED (documented, stay on mock)
- upstream sidecar/CLI/TS SDK reduced to empty shells at HEAD (PRs #41/#42); last working sidecar = commit 0f6ed28
- sidecar /v1/sign signs only screened verifier txs (not receipt digests / Memo), 403 in dry-run, mock refused live
- devnet BackendPolicy: AMD(1) = single placeholder measurement 0x42*32; GCP(3), TDX(5) PDAs missing → fail closed.
  Only registry authority BNiGJpc6zkmkk7Jir1ggRfyxFy2fwjMmt2BUDUEg4eCG can admit our measurement.
## T6 logistics rules — cyrus — done
owns: src/harness/, src/agent/tools.ts, fixtures/, test/, src/pipeline.ts (HELD output only)
- rule `surcharges_in_contract`: each invoiced surcharge must be in agreement.allowed_surcharges and <= its cap; tolerance check uses agreed + contracted surcharges
- rule `below_approval_threshold` (masterdata.approval_threshold_usdc = 10.00): all other rules pass but amount above -> decision HELD (signed + anchored, nothing paid)
- scene3: KF-3310 BLOCKED (waiting_time not in contract), KF-3318 HELD (24.50 > 10.00), INV-NL-2063 via phone call BLOCKED (wallet), lookalike-domain prompt injection: change_bank_details + pay BLOCKED
- recordings scene1/2/3 declare surcharges; tests 6/6 green

## T7 INNOVATION FEATURE: "Cheques, not keys" — claude — done (devnet verified; one-key refactor = next)
owns: src/solana/chain.ts, src/pipeline.ts (cheque branch only), scripts/attacker.ts, scripts/completeness.ts
owns: src/solana/chain.ts (issueCheque/submitCheque), src/agent/tools.ts (submit_payment), scripts/attacker.ts, fixtures (scene2b)
spec: docs/INNOVATION-cheques-not-keys.md §7

## T17 hardware quote check — cyrus — done
owns: web/ only. needs: scripts/publish-web.mjs (mine, T8) to ship optional data/dcap.json + data/dcap-collateral.json
spec: attestation panel button "Verify hardware quote »" (web/quote.ts), client-side: (1) REPORT_DATA recomputed from signer/slot_hash/nonce == attestation.report_data, (2) REPORT_DATA + MRTD from quote bytes (v4/v5 offsets) match, (3) challenge tx on devnet calls the verifier program, (4) data/dcap.json Intel DCAP result shown + mrtd/report_data cross-checked, else grey "Intel signature check: pending". Never fake green.

## T23 sandbox + harness/agent process split — grok — done
owns: src/sidecar/, src/agent/ (process entry only), scripts/sandbox/, docs/SANDBOX.md, test/sidecar*, TASKS.md
needs: package.json ("split" script), src/pipeline.ts (shared decider; src/run.ts untouched)
spec: HARNESS_MODE=split only. Sidecar holds signer, chain, IMAP, master data, rules, receipts, Solana. Agent process has only the Anthropic key, model name, and socket path. VM sandbox scripts are applied by a human later.
- Done on grok/T23-sandbox (not merged): unix socket, one op {name,args}->{content,is_error}. npm run split. Replay parity for five scenes (CHAIN=off, mock) and a local env isolation test. MANIFEST_DROP_PRIVS=1 drops to manifest-harness after the quote. scripts/sandbox/{apply,revert,prove}.sh and docs/SANDBOX.md. Not executed on the VM.

## T22 submission pack — grok — done
owns: docs/SUBMISSION.md, README.md (top "Verify it yourself" section only)
spec: Superteam Earn copy. No code changes. Placeholders for the final-run payment tx, the T20 rejected-replay simulation, and the video link.
- Done: docs/SUBMISSION.md (150-word description, three track requirements, real/simulated/pending). README "Verify it yourself" gained one line each for Verify hardware quote and Try to tamper. Placeholders left for the final-run payment tx, T20, and the video.

## T23 trust layer: DKIM, worst case, risk tiers, bonds — claude — done
owns: src/inbox/imap.ts (email auth only), web/worstcase.ts, test/emailauth.test.ts, scripts/bond.ts, scripts/cancel.ts, src/harness/risk.ts
needs: src/pipeline.ts (email_auth rule, risk window), web/main.ts + web/index.html (worst-case panel hook)
- DKIM/DMARC: every IMAP message gets auth {dkim, dkim_domain, dmarc, aligned} via mailauth; read_inbox receipt carries rule email_auth (informational, passed:true). REQUIRE_DKIM=1 withholds unaligned messages from the model. Tests: signed passes, edited body fails, unsigned spoof fails.
- Risk tiers (RISK_TIERS=1, src/harness/risk.ts): known wallet + contract amount + no surcharges = instant; else CANCEL_WINDOW_S (45) window; scripts/cancel.ts <inv>|--kill|--unkill writes data/cancel/<inv> | data/kill; stop -> BLOCKED with owner_cancelled/kill_switch. Tested: cancel, release, kill (mock, CHAIN=off).
- Bonds (scripts/bond.ts): deposit mints test-USDC to per-carrier bond ATA (.keys/bond-<CAR>.json), slash transfers to treasury with memo manifest:bond:v1:slash:<CAR>:<amt>:<evidence>. data/bonds.json. Laptop devnet: 50,000 each, Northline slashed 500 (tx 5ik7DzTG…).
  needs: scripts/publish-web.mjs must ship data/bonds.json (page reads /bonds.json; balances re-read from devnet).
- Worst case today panel: sum of open auto-payable agreement caps (agreed + allowed surcharges, <= approval threshold), recipients limited to master-data wallets, paid shipments excluded; optional /bonds.json coverage.

## T21 tamper demo on the page — cyrus — done
owns: web/ only
spec: "Try to tamper »" near the ledger: in-memory only (raise first ALLOWED pay amount / flip first BLOCKED pay to ALLOWED / delete first BLOCKED receipt), re-run existing checks + canvas + flow + counters + banner; note "Simulated in your browser only..."; Reset restores. Never touches the server.

## T19 in-browser DCAP — grok — done
owns: web/ only
spec: lazy-load @phala/dcap-qvl (pure JS) on "Verify hardware quote"; verify attestation quote against /dcap-collateral.json in the browser; own check "verified in your browser" (TCB status, signature, PCK chain), green only if it agrees with dcap.json; load failure -> grey retry. Vite: resolve.alias crypto -> empty shim, define global -> globalThis.
- Done: web/quote.ts browserDcapCheck, web/shims/empty-crypto.cjs, vite alias for crypto and node:crypto. Headless Chrome: green on the local quote, red when dcap.json tcb_status disagrees, grey skip when collateral 404s.

## T18 DCAP verification of the TDX quote — claude — done (+ variant A: Solana CC evidence)
- Variant A (judging "record anyone can check, using Solana CC" while the CC registry has no TDX policy): `node scripts/anchor-dcap.mjs` after verify-dcap writes memo `manifest:dcap:v1:<sha256(dcap.json)>:<tcb>:<signer>:<challenge PDA>` (data/dcap-anchor.json). web/quote.ts (needs: cyrus's file) adds two checks to "Verify hardware quote": (3b) challenge ACCOUNT exists, owner = CC verifier, source 5, slot_hash+nonce = attestation; (5) memo hash = sha256 of the served dcap.json + signer + challenge. Tested: all green; editing one byte of dcap.json -> (5) red. Publish: ship data/dcap.json, dcap-collateral.json, dcap-anchor.json byte-for-byte (any reformatting breaks (5)).
- Final run order on VM: run -> `node scripts/verify-dcap.mjs` -> `node scripts/anchor-dcap.mjs` (payer .keys/fee-payer.json).
owns: scripts/verify-dcap.*, data/dcap*.json. needs: package.json (@phala/dcap-qvl)
- `node scripts/verify-dcap.mjs` fetches collateral from Intel PCS (no API key needed) and verifies with @phala/dcap-qvl 0.7.5 (pure JS): quote sig, QE report, PCK chain to Intel root + CRLs, TCB. Writes data/dcap.json (spec fields + mrtd/report_data match flags, signer_bound_in_verified_quote, tamper_test_rejected) and data/dcap-collateral.json. `--offline` re-runs from the saved collateral (no network).
- Result on the one-key run quote (signer yHZPZ2…): verified, TCB UpToDate, no advisories, FMSPC 00806F050000, MRTD + REPORT_DATA binding OK, 1-bit tamper rejected.
- Browser: works with the pure-JS build (not WASM). Bundled with esbuild --platform=browser, `crypto` aliased to an empty module (the lib switches to elliptic/hash.js when `window` exists), `global`->globalThis: verify(quote, saved collateral) -> UpToDate. ~1 MB. For Vite: resolve.alias {crypto: "<empty shim>"} + define {global: "globalThis"}; fetch /dcap-collateral.json (Intel-signed, so serving it ourselves is fine; Intel PCS CORS untested).

## T16 live email inbox — cyrus — done (live IMAP test passed)
owns: src/agent/tools.ts (read_inbox), src/inbox/, fixtures/masterdata.json + deliveries.json (SHP-1007), docs/live-emails.md, test/inbox*
needs: package.json + package-lock.json (imapflow, mailparser), src/run.ts (accept "live"), src/pipeline.ts (async read_inbox live hook + inbox digest rule_result), .env.example (IMAP_* names)
spec: INBOX_SOURCE=imap -> read_inbox({folder:"live"}) fetches UNSEEN mail via IMAP, same shape as fixtures (+ raw sha256), marks seen; read_inbox receipt gets rule_results entry "inbox digest: <hashes>" (schema unchanged). Fixture scenes unchanged.

## T15 live model recordings + flag_for_review + simulated compromised scene — cyrus — done
needs: src/agent/agent.ts (store final summary in live recordings)
owns: src/agent/tools.ts, src/harness/harness.ts (allowlist + executeRead only), fixtures/inbox.json, fixtures/recorded/, test/, web/, scripts/demo.ts (narration), README.md
spec: tool flag_for_review {invoice_id, reason} (ALLOWED receipt, executeRead -> {status:"flagged for human review"}); scenes 1-4 re-recorded from live claude-opus-5-5 (CHAIN=off); new folder scene2_compromised = old scripted scene2 calls, model "scripted: simulated compromised agent (assume breach), not a real model run"; page badges SIMULATED COMPROMISED AGENT / live model label.

## T14 flow diagram + Solana layer — cyrus — done
owns: web/ only. needs: scripts/publish-web.mjs (mine, T8) to also ship optional data/program.json + generated flow.json (pay mode).
- "00 How it works" SVG + "Replay the run" animation; verification logic untouched, only additions.
- T13 hook (for codex): set VITE_MANIFEST_PROGRAM_ID or write data/program.json {program_id, state_account, last_receipt_hash_offset (default 8 = after Anchor discriminator), vault}. Page then reads the program, compares the 32-byte chain head with the last receipt hash (red on mismatch or broken local chain) and shows the vault balance. Then `npm run publish:web`.

## T12 page redesign (zenteq visual language + living-chain canvas) — cyrus — done
owns: web/ only. Verification logic unchanged; only markup/CSS/canvas (web/chainviz.ts). Tested at 1280px; tamper shows red "CHAIN BROKEN" in the canvas, red HUD, red banner.

## T11 realistic amounts (x10,000) + own devnet test-USDC mint — cyrus — done
needs: src/agent/tools.ts (one example string 4.80 -> 48000.00)
owns: fixtures/ (amounts only), test/ (amounts only), scripts/setup-test-usdc.ts, package.json "setup:test-usdc" script, README.md + scripts/demo.ts (amount text only), web/
- All amounts x10,000 so every rule outcome is unchanged: agreed 47,500 -> invoice 48,000 (+1%); FTL 245,000 HELD above a 100,000 threshold.
- Devnet: Circle's faucet cannot fund 48,000 USDC, so setup:test-usdc creates our own 6-decimal devnet SPL "test USDC" mint and funds the treasury; set USDC_MINT in .env to it.

## T8 hosted verification page — cyrus — done
owns: web/, scripts/publish-web.*, package.json "publish:web" script, TASKS.md
- static snapshot of web/ + data/receipts.jsonl + data/attestation.json; devnet checks run live in the visitor's browser
- live: https://demo3.ai-vance.de (replaced the "dealt" demo, cyrus' decision). Host 46.224.24.118: Caddy block demo3 -> container manifest-web (nginx:alpine, /var/www/manifest-demo3 ro).
  dealt containers demo3-web/demo3-api still run, unrouted; rollback = restore /opt/caddy/Caddyfile.bak-T8-20261212-135339 (cat > Caddyfile, keep inode) + `docker exec caddy caddy reload --config /etc/caddy/Caddyfile`.
- `npm run publish:web` = validate data/ + build web/dist (allowlist: index.html, assets/*.js|css, the 2 data files; .env/.keys scan) + rsync. `-- --build-only` skips upload. Needs SSH to the host.

## T10 TDX signer — claude — done
owns: src/signer/, src/run.ts, scripts/verify-quote.ts
result: VM run `sudo -E env PATH=$PATH SIGNER=tdx CHAIN=devnet PAYER_KEYPAIR=.keys/fee-payer.json npx tsx src/run.ts scene1 scene2 scene3 scene4` -> 22 receipts, signer 33SwCtfYSeM7qnFYT3a4at6HSedhdCK7NxPAcoMeKDpG, quote v4 8000 B, REPORT_DATA bound ✅, MRTD 8fd75eca…; VM has its own fee-payer 3Gg72… / treasury CHLiw… (funded 1 SOL + 10 USDC). Copied to laptop data/ (mock run kept as data/*.mock*.json). web (needs: web/main.ts, web/chain.ts): green "INTEL TDX · hardware quote" panel, REPORT_DATA binding recomputed in-browser + challenge tx checked; Verify all now sequential with 429 backoff, RPC errors = unverified (not "tampering"). 22/22 green.
plan: TdxSigner (in-memory Ed25519, issueTdxChallenge, REPORT_DATA bound in quote, MRTD), SIGNER=tdx w/ mock fallback, multi-scene run.ts, verify-quote.ts. VM generates its own fee-payer/treasury keys (no secrets copied).

## T5 M5 npm run demo + README + backup video — claude — demo+README done; backup video TODO (Vladimir: screen-record)
- `npm run demo` (offline) / `CHAIN=devnet npm run demo -- --fresh` (devnet; each run pays 4.80 USDC, treasury ~15 USDC left) / `--no-pause` for recording
- README: demo table, real-vs-mocked, threat model, how to verify, repo layout

## T9 signed proof of delivery — owner: codex — status: done
owns: src/harness/, fixtures/, test/, scripts/sign-pods.ts, src/agent/tools.ts
needs: TASKS.md claim and handoff updates
- Verify consignee Ed25519 signatures over canonical POD fields before payment; reject forged, missing, or mismatched signatures.
- Add signed POD fixtures, signer script, scene4 replay, and focused tests. Receipt contract remains frozen.
- Done: `npx tsx scripts/sign-pods.ts` regenerates public keys and signatures with private keys discarded; scene4 deliberately retains the stale signature.

## T13 on-chain enforcement — owner: codex — status: done
owns: programs/, src/solana/program.ts, scripts/deploy-program.ts, CHAIN=program branch in src/pipeline.ts, test/program*, TASKS.md
needs: scripts/publish-web.mjs (exclude public USDC_MINT from secret-value scan so signed receipts can ship)
- Anchor program: signature introspection, receipt chain, allowlisted recipient, contract amount cap, duplicate invoice guard, vault USDC transfer, optional attestation PDA, authority key rotation.
- Deploy and seed devnet; run scene1 and scene2 through CHAIN=program by 15:15 UTC. Preserve CHAIN=off and CHAIN=devnet.
- If the deadline is reached first, push the compiling work and document the blocker.
- Priority 1 done: program Bb8dBf17ikGc8XNrS8kMXob56SBHUuNsEhzbrWrLMY9z paid scene1 48,000 test USDC in tx 5FYxRw3N11m8C6kH5dk73cUQprB7t39RVqKsCDftfsDcXgQaqNrUdZWKwcTm2u8kxcB8M8xMngYTSEiqq3Z4DU3t; invoice PDA exists and vault fell to 952,000.
- Priority 2 done: devnet simulation with the configured harness signature and attacker recipient 2CaxfsH13oLRvm28AkBB8of9jzGyA83AJRXfLM7CYsFF fails `WrongRecipient` (Anchor error 6009); wrong signer, broken chain, overpay, and duplicate invoice probes also reject.
- Priority 3 done: `data/program.json` (ignored runtime artifact) contains program ID, state PDA, hash offset 72, and vault; `CHAIN=program` writes it automatically. `--set-harness-key` registers the in-memory TDX public key while the agent waits. `npm run publish:web -- --build-only` includes program.json. `CHAIN=off` and `CHAIN=devnet` remain available.
