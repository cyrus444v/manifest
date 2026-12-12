# TASKS.md — claim before coding (see AGENTS.md). Format: id · owner · status · owns

## HANDOFF (rewrite at end of every session)
- last: claude-opus-5-5 — merged Cyrus's skeleton (src/attestation.ts, attest-cli, vm-setup, docs/HANDOFF-vladimir.md) with M1/M2. Tests green.
- built: harness (src/harness), Claude loop live/replay (src/agent), MockSigner + signed hash-chained receipts (src/signer, src/receipts),
  devnet memo anchor + USDC pay+memo tx (src/solana), scripts/setup-devnet.ts. Cyrus: please build on these instead of src/harness.ts / src/solana.ts.
- blocked on funding: fee payer 4rQEThtTg8GTMDUzv5wXMbwgoRZwFzteBxND9ygfTNGD (faucet.solana.com), treasury EYgwacztaSFws2C9s3DcczHWzwYsaebdtAyi14WK6crq (faucet.circle.com, Solana Devnet)
- in progress (Vladimir): Intel TDX VM per docs/HANDOFF-vladimir.md
- proposed (needs team OK): "Cheques, not keys": harness signs a payee+amount-bound, expiring tx inside the TEE; agent only submits it. One attested key = treasury owner = receipt signer. Completeness checker on web page.
- next free task: T3 web/ verification page (spec below)
- run: `npm i && npm test && npm run agent -- scene1 && npm run agent -- scene2 && npm run verify`; Cyrus's: `node src/attest-cli.ts --offline --mock`

## T1 M1 receipts + MockSigner + harness — claude — done
## T2 M2 devnet memo anchor + USDC pay + scripts/setup-devnet.ts — claude — code done, awaiting funding
owns: src/solana/, scripts/setup-devnet.ts, .env.example

## T3 M3 verification page — unclaimed — todo
owns: web/  (only)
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
## T5 M5 npm run demo + README + backup video — claude — todo
