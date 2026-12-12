# TASKS.md — claim before coding (see AGENTS.md). Format: id · owner · status · owns

## HANDOFF (rewrite at end of every session)
- T8 (cyrus, in progress): `npm run publish:web -- --build-only` builds web/dist snapshot (only the 2 data files, secret scan). NOT deployed: demo3.ai-vance.de already serves another app ("dealt", Hetzner nginx 46.224.24.118); waiting for cyrus to pick target.
- done T3 (cyrus): `npm run web` -> http://localhost:5173. Counters ALLOWED/BLOCKED/HELD + "N/N intact"; mock badge; pay rows: amount, carrier, surcharges; BLOCKED/HELD: fired rule + detail. Offline checks (hash, sig + attested key, chain link vs prev row's stored AND recomputed hash) auto-run on load -> tamper = red hash, red next-row link, red banner.
- "Verify" per row adds devnet memo/USDC check (VITE_RPC_URL) + attestation PDA check; rows without anchor_tx hide Explorer and show on-chain "skipped" (grey). On-chain path verified by claude against the real devnet run (8/8 on-chain green incl. USDC 4.80 transfer; tamper of row 8 -> red banner, 7/8).
- tamper demo (offline data): `sed -i '' '4s/"amount_usdc":"4\.80","mint"/"amount_usdc":"9.80","mint"/' data/receipts.jsonl` then Reload. web typecheck: `npx tsc -p web/tsconfig.json`.
- claude: M2 verified on devnet: scene1 paid 4.80 USDC to Northline (tx 35iVG7eAmsd1i5Ro…, transfer+memo in one tx), scene2 BLOCKED x2 anchored. Wallets funded; keys in .keys/ on Vladimir's laptop only.
- run: offline `rm -rf data && for s in scene1 scene2 scene3; do AGENT=replay CHAIN=off npm run agent -- $s; done`; devnet `CHAIN=devnet npm run agent -- scene1` (then scene2/scene3).
- TDX VM `manifest-tdx` RUNNING (GCP project website-remaster-515115, us-central1-a, c3-standard-4, hackathon credits). TEST-vm steps 1-4 PASS:
  dmesg "Intel TDX", provider tdx_guest, quote 8000 bytes, REPORT_DATA matches YES, issue_tdx_challenge live on devnet
  (tx 27aE6mRPkGiH9UYVmahqz5Kn9ZWXYe8ZHMvFuafUXn3NVgP9nmLQ8a2czHGi7UGgYb4HSPsR2jDck6XCmEdnMZHr, success). VM payer AwJr4DEZ… has 0.5 SOL.
  Step 5 (register) not implemented; source-5 BackendPolicy PDA missing -> ask mentors. STOP THE VM after the demo:
  `gcloud compute instances stop manifest-tdx --zone=us-central1-a`
- Proposed, needs team OK: "Cheques, not keys" (docs/INNOVATION-cheques-not-keys.md, T7).
- next free: T5 (npm run demo + README + backup video). Attestation PDA layout still unknown (T4).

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

## T7 INNOVATION FEATURE: "Cheques, not keys" — unclaimed — proposed (needs team OK)
owns: src/solana/chain.ts (issueCheque/submitCheque), src/agent/tools.ts (submit_payment), scripts/attacker.ts, fixtures (scene2b)
spec: docs/INNOVATION-cheques-not-keys.md §7

## T8 hosted verification page — cyrus — in-progress
owns: web/, scripts/publish-web.*, package.json "publish:web" script, TASKS.md
- static snapshot of web/ + data/receipts.jsonl + data/attestation.json; devnet checks run live in the visitor's browser
- `npm run publish:web` = rebuild from current data/ + deploy. Target: demo3.ai-vance.de is already used by another app ("dealt") -> hosting decision pending with cyrus
- done: `npm run publish:web -- --build-only` -> web/dist (index.html, 1 js, receipts.jsonl, attestation.json); allowlist + .env/.keys scan. Deploy step = TODO once target is chosen.

## T5 M5 npm run demo + README + backup video — claude — demo+README done; backup video TODO (Vladimir: screen-record)
- `npm run demo` (offline) / `CHAIN=devnet npm run demo -- --fresh` (devnet; each run pays 4.80 USDC, treasury ~15 USDC left) / `--no-pause` for recording
- README: demo table, real-vs-mocked, threat model, how to verify, repo layout

## T9 signed proof of delivery — owner: codex — status: in-progress
owns: src/harness/, fixtures/, test/, scripts/sign-pods.ts, src/agent/tools.ts
needs: TASKS.md claim and handoff updates
- Verify consignee Ed25519 signatures over canonical POD fields before payment; reject forged, missing, or mismatched signatures.
- Add signed POD fixtures, signer script, scene4 replay, and focused tests. Receipt contract remains frozen.
