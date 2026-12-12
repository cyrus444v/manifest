# TASKS.md — claim before coding (see AGENTS.md). Format: id · owner · status · owns

## HANDOFF (rewrite at end of every session)
- Done T20 (claude): record_receipt now requires the preceding Ed25519 ix to sign sha256("manifest:prog:v2"||prev_hash||receipt_hash||decision||borsh(Option<Payment>)) with config.harness_pubkey; client `src/solana/program.ts#harnessSigIx` signs it with the harness Signer (`ProgramChain.fromEnv(signer)`). Frozen receipt sig + memo unchanged.
- Fresh immutable program `7MTsw8i4ha6DUFJ4BLvgPDtBHihRCjqm6fFhttMeo29G` (config `Ft5Wke3cATUeJPJDgCKir7u6hiCECWHVHXpgNFnbcR6m`, vault `27PQYFzrvctkNJxUTf6Vnv7DGeoX92rd3t71L2SkpfgX`, mock harness key HtyPdj…). Scene1 pay tx `53v5NPUfD2TFSmHD7GV87jDTppmvb9Zp98SRynUrW1dojiWLx4Tesf6p2tJyevmQNUY58NunjLULog2XGJ8dYSdj`; scene2 anchored; 11/11 receipts verify (worktree `data/receipts-t20.jsonl`).
- Devnet proofs: `PROGRAM_TEST_DEVNET=1 SIGNER=mock MANIFEST_PROGRAM_ID=7MTsw8i4… FEE_PAYER_KEYPAIR=.keys/fee-payer.json npx tsx --test test/program.test.ts` → BLOCKED sig replayed as ALLOWED (v2 and v1-style) = WrongMessage 6004; changed amount / invoice = WrongMessage; valid pay simulation OK; wrong signer, broken chain, attacker recipient, overpay, double pay still rejected.
- GOTCHA: old programs GBXMus5x…/Bb8dBf17… run v1 (hash-only) and REJECT the new client (WrongMessage). The new program already has scene1 INV-NL-2041 paid and a non-genesis chain head, so a final TDX run on it must start its receipt file from `data/receipts-t20.jsonl` (chain continuity) and scene1 pay will hit AlreadyPaid. For a clean TDX final run, deploy another fresh v2 program (`MANIFEST_PROGRAM_KEYPAIR`/`MANIFEST_BUFFER_KEYPAIR` env; fee payer needs ~1.3 devnet SOL; airdrop was rate-limited).
- Harness key rotation still works after --final: `npx tsx scripts/deploy-program.ts --set-harness-key <pubkey>` uses config authority (laptop fee payer), not the upgrade authority.
- Gotcha: public devnet RPC returns 429 under load; scene runs abort mid-scene but receipts append only after confirmation, so just rerun the scene.
- Done T22 (grok): docs/SUBMISSION.md for the Superteam Earn form (150-word description, three track requirements, real vs simulated vs pending). README "Verify it yourself" has one line each for Verify hardware quote and Try to tamper. Placeholders, do not invent: final-run payment tx, T20 rejected-replay simulation, video link. No code changes.
- Done T21 (cyrus): ledger "Try to tamper" is in-memory only. Not published yet; it ships with the final run. T19 in-browser DCAP is on main (c4a9ae6).
- Done T19 (grok): "Verify hardware quote" lazy-loads @phala/dcap-qvl and checks the quote against /dcap-collateral.json. The "verified in your browser" row is green only when TCB, mrtd and report_data agree with dcap.json; a missing collateral file or a failed library load stays grey ("retry"); a rejected quote or a disagreeing dcap.json is red. Vite aliases crypto and node:crypto to web/shims/empty-crypto.cjs and sets global=globalThis. Headless Chrome on the local quote: green UpToDate, red when tcb_status is swapped, grey on a 404 collateral. npm test: 17 pass, 3 devnet skips.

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

## T22 submission pack — grok — done
owns: docs/SUBMISSION.md, README.md (top "Verify it yourself" section only)
spec: Superteam Earn copy. No code changes. Placeholders for the final-run payment tx, the T20 rejected-replay simulation, and the video link.
- Done: docs/SUBMISSION.md (150-word description, three track requirements, real/simulated/pending). README "Verify it yourself" gained one line each for Verify hardware quote and Try to tamper. Placeholders left for the final-run payment tx, T20, and the video.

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
- Final run change: deploy a fresh program and fund its vault from this laptop; VM only pulls code, installs npm dependencies, pays transaction fees, and runs `CHAIN=program`. Laptop retains program authority and rotates the runtime TDX harness public key.
- Final laptop deployment done: new program GBXMus5xn5KBH4L73WoeCvXsyH7aFqB2UmpG55iut6uV, config FoqLgH8nbvKAB48eGtiTQdb59HiL6ZUDPnPHJS7wW4QP, vault GtDNHBJER1QqrnA6iCyc5KjYGfMbxsQg6mCY33vLuZvK funded with 1,000,000 test USDC; all seven agreements seeded. No VM build/deploy needed.

## T20 signed program arguments — owner: claude — status: done
owns: programs/manifest/, src/solana/program.ts, CHAIN=program branch in src/pipeline.ts, scripts/deploy-program.ts, test/program*, TASKS.md
needs: src/agent/agent.ts and src/pipeline.ts runtime output path (route scene/attestation metadata outside data/ for T20 test run)
- Bind the harness Ed25519 precompile signature to SHA-256 of the v2 domain, prev_hash, receipt_hash, decision and Borsh payment option. Keep the frozen receipt signature/memo unchanged.
- Fresh devnet deployment, adversarial replay tests, scene1+scene2, then set upgrade authority final. Do not touch web/ or data/.
- Done: program 7MTsw8i4ha6DUFJ4BLvgPDtBHihRCjqm6fFhttMeo29G deployed, seeded, vault funded (1,000,000 test USDC), scene1+scene2 run with mock signer, adversarial simulations rejected, upgrade authority set to none. Results in HANDOFF.
