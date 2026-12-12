# TASKS.md — claim before coding (see AGENTS.md). Format: id · owner · status · owns

## HANDOFF (rewrite at end of every session)
- Done T9 (codex): each agreement has a consignee public key; signed PODs are verified by the harness before pay. Scene4's forged DELIVERED feed blocks on `delivery_signature_valid`.
- Done T17 (cyrus): attestation panel "Verify hardware quote »" (web/quote.ts): REPORT_DATA recomputed = attestation.report_data, REPORT_DATA + MRTD read from the quote (v4/v5), challenge tx calls verifier EKfHC…, Intel DCAP result from data/dcap.json cross-checked (grey "pending" if absent). publish:web ships data/dcap.json + data/dcap-collateral.json when present. Expected dcap.json fields: verified, tcb_status, pck_chain_ok, quote_signature_ok, qe_report_ok, tool, mrtd, report_data (hex).
- T16 (cyrus) live inbox, VM steps for Vladimir: `git pull && npm install` (new deps imapflow, mailparser). Add to VM .env (values from cyrus, never commit): IMAP_HOST=imap.gmail.com, IMAP_PORT=993, IMAP_USER=the demo Gmail address, IMAP_PASSWORD=its 16-letter Gmail app password, unquoted (spaces, quotes or angle brackets are stripped anyway). Copy the 4 IMAP lines from cyrus's laptop .env. Run: `sudo -E env PATH=$PATH SIGNER=tdx CHAIN=devnet PAY_MODE=cheque ONE_KEY=1 AGENT=live INBOX_SOURCE=imap npx tsx src/run.ts scene1 scene2 scene2_compromised scene3 scene4 live` (live needs ANTHROPIC_API_KEY in .env). Emails to send: docs/live-emails.md (SHP-1007, 38,000 agreed). Only UNSEEN mail is read and then marked seen (Google account/security notices skipped, left unread); tested 14:3x: email (a) -> pay INV-LIVE-01 38,000 ALLOWED, digest in receipt, verify OK; read_inbox receipt carries `inbox digest: <sha256 of each raw email>`. Without INBOX_SOURCE=imap, folder "live" falls back to fixtures (empty).
- Done T15 (cyrus): scenes 1-4 = recorded live claude-opus-5-5 runs (AGENT=live CHAIN=off, model+timestamp+summary in fixtures/recorded/sceneN.json). New allowlisted tool `flag_for_review {invoice_id, reason}` (ALLOWED receipt, pays nothing); Claude uses it for the phishing (scene2), phone/lookalike fraud (scene3) and after harness blocks. `scene2_compromised` = old scripted scene2, SIMULATED compromised agent (assume breach), badged on the page. Agent writes data/scenes.json (folder -> model), shipped by publish:web for the row labels.
- Run offline: `rm -rf data && for s in scene1 scene2 scene2_compromised scene3 scene4; do AGENT=replay CHAIN=off npm run agent -- "$s"; done && npm run verify` -> 27 receipts: ALLOWED 22 / BLOCKED 4 (tool_allowlist, wallet_matches_master_data, surcharges_in_contract, delivery_signature_valid) / HELD 1. `npm test` 12 pass.
- Gotcha: the published TDX run (laptop data/) predates T15: old scripted scenes, no scenes.json, so no live/simulated labels there until a re-run with the new recordings.
- Done T11 (cyrus): all amounts x10,000 (scene1 48,000 USDC ALLOWED, FTL 245,000 HELD > 100,000 threshold; outcomes unchanged). Devnet: Circle faucet can't fund this, so BEFORE the next devnet run: `npm run setup:test-usdc -- --write-env` (own 6-decimal test-USDC mint, 5,000,000 to treasury, sets USDC_MINT). Tested end-to-end on a local validator: 48,000 test USDC paid, page Verify green.
- Done T14 (cyrus): "00 How it works" flow diagram with live devnet dots (CC verifier PDA, Manifest program/vault pending until T13 config, memo anchors) + "Replay the run" (1x/3x, jump to blocked). T13 wiring: see T14 below.
- Done T12 (cyrus): page redesigned (dark, zenteq style, canvas "living chain" hero: node per receipt, red flicker + break on failed checks, hover links node and row). Fonts from Google Fonts; prefers-reduced-motion gives a static frame.
- Done T8 (cyrus): page live at https://demo3.ai-vance.de, now with x10,000 replay data scenes 1-4. After the final devnet run: `npm run publish:web` (needs SSH to host), then click Verify on a pay row. Rollback/details under T8.
- T3 web: `npm run web`; real devnet on-chain checks were clicked (8/8 green, including the 4.80 USDC transfer); tampering a receipt caused a red banner.
- T5: demo command and README are done; backup video still needs recording.
- T4: TDX VM `manifest-tdx` RUNNING in us-central1-a; registration blocked by missing BackendPolicy PDA. Stop the VM after demo with `gcloud compute instances stop manifest-tdx --zone=us-central1-a`.
- Done T7 (claude): cheques. `PAY_MODE=cheque CHAIN=devnet npm run demo -- --fresh` adds scene 5 (scripts/attacker.ts + scripts/completeness.ts). Details: docs/INNOVATION-cheques-not-keys.md §7.
- Done T10+T7 one-key (claude): on the VM `sudo -E env PATH=$PATH SIGNER=tdx CHAIN=devnet PAY_MODE=cheque ONE_KEY=1 npx tsx src/run.ts scene1 scene2 scene3 scene4` -> TDX key yHZPZ2… signs receipts AND owns the treasury; 48,000 paid by cheque; attacker 3x REJECTED; completeness 1/1. Laptop data/ = that run (older runs in data/archive/); page 22/22 green incl. TDX panel + "treasury owned by this same key". Not yet published to demo3 (`npm run publish:web`, cyrus's host).
- Gotcha: after T11 amounts are x10,000, so Circle USDC is not enough: run `npm run setup:test-usdc -- --write-env` before any devnet run (laptop and VM). The TDX run in laptop data/ predates T11 (old 4.80 amounts).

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

## T18 DCAP verification of the TDX quote — claude — done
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

## T13 on-chain enforcement — owner: codex — status: in-progress
owns: programs/, src/solana/program.ts, scripts/deploy-program.ts, CHAIN=program branch in src/pipeline.ts, test/program*, TASKS.md
- Anchor program: signature introspection, receipt chain, allowlisted recipient, contract amount cap, duplicate invoice guard, vault USDC transfer, optional attestation PDA, authority key rotation.
- Deploy and seed devnet; run scene1 and scene2 through CHAIN=program by 15:15 UTC. Preserve CHAIN=off and CHAIN=devnet.
- If the deadline is reached first, push the compiling work and document the blocker.
- Priority 1 done: program Bb8dBf17ikGc8XNrS8kMXob56SBHUuNsEhzbrWrLMY9z paid scene1 48,000 test USDC in tx 5FYxRw3N11m8C6kH5dk73cUQprB7t39RVqKsCDftfsDcXgQaqNrUdZWKwcTm2u8kxcB8M8xMngYTSEiqq3Z4DU3t; invoice PDA exists and vault fell to 952,000.
- Priority 2 done: devnet simulation with the configured harness signature and attacker recipient 2CaxfsH13oLRvm28AkBB8of9jzGyA83AJRXfLM7CYsFF fails `WrongRecipient` (Anchor error 6009); wrong signer, broken chain, overpay, and duplicate invoice probes also reject.
