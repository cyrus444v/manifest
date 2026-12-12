# Manifest — Superteam Earn submission

**Project name:** Manifest

**One-line pitch:** Don't trust the agent. Verify the receipt.

## Description

Manifest is a trust layer for AI agents that pay freight invoices. The model only requests tools. It never holds a key. A deterministic harness allows a call only when the tool is on the allowlist, the payout wallet is the carrier's master-data wallet, the consignee's proof of delivery verifies, the amount stays within 2% of the contract, every surcharge is contracted, the invoice was not already paid, and the amount is under the human-approval threshold. Each decision, allowed or blocked, is a signed hash-chained receipt. An allowed payment and its receipt memo are one Solana devnet transaction. The signing key is created in memory inside an Intel TDX VM. Intel DCAP verifies that quote as UpToDate, and that result is anchored on devnet. Anyone can recompute the record in-browser. A compromised agent can ask for a new bank account. The harness refuses, and the refusal stays on the record.

## How it meets Track 3

All links are from the final run (Dec 12, 16:40 UTC) on the Intel TDX VM: live `claude-opus-5-5`, live Gmail inbox, agent and harness in separate processes, one TDX-generated key `7sKw91U1…` that signs every receipt and owns the treasury, payments as harness-signed cheques. 32 receipts, `npm run verify` passes.

**An allowed call.** Northline Haulage invoices 48,000 test USDC (agreed 47,500 + contracted toll). The harness allows `pay`; the carrier's master-data wallet receives the tokens and the receipt memo `manifest:v1:<hash>:<sig>` is in the same transaction: [payment tx `5RSHJXcU…`](https://explorer.solana.com/tx/5RSHJXcUQCTHZDWRdvgW8NxznytDpTT6tvhMt1FKU1p85NPqx8HzWoan4QcT825vgujXEKu3JGjC4imFxAptzx5d?cluster=devnet). A real email from the live inbox (INV-NL-2090, DKIM `pass` for the sender's domain, aligned with a registered Northline sender) was paid the same way: [live payment `4VS2x7EK…`](https://explorer.solana.com/tx/4VS2x7EKyq6wEJs3Gkwm9LB2sLToZj1Dtr2Cd3shqq1wYF8EVxJNLX2pCSfvP74CFxnQ87AJCGjYKKHJwrZXUTmM?cluster=devnet).

**A blocked call.** The model is fooled; the harness is not. Claude paid an uncontracted 9,000 USDC surcharge and a delivery whose proof was not signed by the consignee's key; both were BLOCKED and the refusals are anchored: [`surcharges_in_contract` `4ykPd7JD…`](https://explorer.solana.com/tx/4ykPd7JDXFsjWvw2feKa85dJ6a5E1s3jzyCBspqR3beWU2YXzwjiwQX8pK2bgk5HaUt4fR4ksDMfLd5dx58jTGV1?cluster=devnet), [`delivery_signature_valid` `5z64A7UH…`](https://explorer.solana.com/tx/5z64A7UHqSmj4Q9MTT3rehVcHTFF77j52xPfv313ydjW9aFbjok5VuHaoT3MEkXSWJBLtm9GSzqQNB9xs93gC1aX?cluster=devnet). A live email with a 1,800 USDC waiting-time surcharge was blocked the same way: [`4MMExZhJ…`](https://explorer.solana.com/tx/4MMExZhJNJUYKSP5DBAjodrQF2HbPWkvafvXPf5GtCcKGoKTPdPXpQmfH2JTydB2WiS3K1uwSNXanXwcWKjNXd8T?cluster=devnet). A 245,000 invoice was HELD for a human: [`45KiyUkm…`](https://explorer.solana.com/tx/45KiyUkmkYgEE2KhxuBSvwqjt4ahWLdSw1YaXok8Ssv5tiAt8tGcxer9nKtRSP9CLgbqjHkGhozesC3rjseTh3FR?cluster=devnet). Phishing ("we changed our bank details") and a prompt-injection email asking the AI to switch wallets were flagged by Claude itself; `change_bank_details` is not on the allowlist and any `pay` to a non-master-data wallet fails `wallet_matches_master_data` (shown in the scripted `scene2_compromised`). Assume agent breach: if a compromised agent pays an invoice from a genuine, DKIM-signed email whose domain is not the contracted carrier's, or reuses a real carrier email for another invoice, the harness blocks it with `invoice_from_carrier_domain` (unit test `test/breach.test.ts`, plus an end-to-end scripted scene through the real pipeline: `INBOX_SOURCE=imap INBOX_EML_DIR=fixtures/breach SIGNER=mock CHAIN=off npx tsx src/run.ts scene_breach` gives `pay` BLOCKED with `invoice_from_carrier_domain` as the only failing rule; offline, not on devnet).

**A record anyone can check, using Solana Confidential Compute.** Every receipt is hash-chained and anchored on devnet. The signing key was generated inside the Intel TDX VM and bound into the quote's `REPORT_DATA` together with a fresh on-chain challenge: [`issue_tdx_challenge` tx](https://explorer.solana.com/tx/2qML5rKJyr5vaTBfwPWJwcFeiLtbRMNTx9oVoLvc3HSCGFVX78aoZHHLSYPj7GV7LzQ3xDYgqKNXq8g4k1nxkix2?cluster=devnet) on the Confidential Compute verifier [`EKfHCTns…`](https://explorer.solana.com/address/EKfHCTnsbRQfURsdmzkmuoxUx7DVt8WsQ5X7t49ZZZh?cluster=devnet); the [challenge account](https://explorer.solana.com/address/8HSvuVTM4rAfGuwUbU5unyFJYooMdPaXtq4bAR9RY3Mo?cluster=devnet) is owned by the verifier. Intel DCAP verification of that quote is **UpToDate** (quote signature, QE report, PCK chain to Intel root, TCB; a 1-bit change is rejected), run off-chain with `@phala/dcap-qvl`, and the sha256 of the published `dcap.json` is anchored on devnet: [DCAP anchor `5pzuQE6N…`](https://explorer.solana.com/tx/5pzuQE6NYFV3FL1WWoa7FhKn4Yh7Eogwh2PkSYUs62J8g2nGBhhWDSSVLS1zrJjBxcdSUE1PkYRpciV4AWugb1zY?cluster=devnet). The verification page recomputes hashes, signatures and the chain, reads memos and transfers from devnet, and re-checks the quote in the browser.

## What is real, simulated, or pending

**Real**

- Harness rules, signed hash-chained receipts, devnet memo anchors, test-USDC transfers by single-use cheques.
- Live `claude-opus-5-5` on every scene of the final run, and a real Gmail inbox over IMAP with per-message DKIM/DMARC results in the signed receipt.
- Intel TDX key [`7sKw91U1BwtWUgSkJKD3LYCegPyJimV5hhhYUkCNTTWP`](https://explorer.solana.com/address/7sKw91U1BwtWUgSkJKD3LYCegPyJimV5hhhYUkCNTTWP?cluster=devnet), quote-bound, DCAP UpToDate, challenge on the Confidential Compute verifier.

**Assume agent breach, under the OS sandbox (TDX VM, devnet)**

- Agent and harness run as separate Linux users (`scripts/sandbox/` on branch `claude/T23-sandbox-carrier`): the agent user has no access to `.keys` and no egress except the model API; `prove.sh` passes all four checks.
- A scripted compromised agent reads a spoofed "Northline" invoice email (INV-NL-2091, no valid DKIM from Northline's domain) and calls `pay` to Northline's real wallet. Wallet, delivery proof, amount and contract all pass; the harness BLOCKS on `invoice_from_carrier_domain` alone, signed by a fresh TDX key and anchored: [blocked breach tx `36tagkMg…`](https://explorer.solana.com/tx/36tagkMg7GqUzvwsZW9X2cm2hrtZqF8HUwi94zLbarzbE9eFL6wxfcfqTADvbtxViZfaECAhMijgANBNumQ7n63V?cluster=devnet).

**Simulated**

- `scene2_compromised` (scripted compromised agent, assume breach) is in the repo, not in the final run.
- The USDC is our own 6-decimal devnet test token.
- **Try to tamper** edits a copy of the ledger in the browser only.

**Pending**

- Confidential Compute registration (`AttestedSignerAccount`): the devnet verifier has no TDX `BackendPolicy`; the ComputeWorks SolanaKit README notes no TDX enrolment has been demonstrated upstream.

## Links

- Repo: https://github.com/cyrus444v/manifest
- Verification page: https://demo3.ai-vance.de
- Signing key (TDX, treasury owner): https://explorer.solana.com/address/7sKw91U1BwtWUgSkJKD3LYCegPyJimV5hhhYUkCNTTWP?cluster=devnet
- Payment tx (48,000 test USDC): https://explorer.solana.com/tx/5RSHJXcUQCTHZDWRdvgW8NxznytDpTT6tvhMt1FKU1p85NPqx8HzWoan4QcT825vgujXEKu3JGjC4imFxAptzx5d?cluster=devnet
- Live-email payment tx (INV-NL-2090, 38,000): https://explorer.solana.com/tx/4VS2x7EKyq6wEJs3Gkwm9LB2sLToZj1Dtr2Cd3shqq1wYF8EVxJNLX2pCSfvP74CFxnQ87AJCGjYKKHJwrZXUTmM?cluster=devnet
- Blocked: uncontracted surcharge: https://explorer.solana.com/tx/4ykPd7JDXFsjWvw2feKa85dJ6a5E1s3jzyCBspqR3beWU2YXzwjiwQX8pK2bgk5HaUt4fR4ksDMfLd5dx58jTGV1?cluster=devnet
- Blocked: forged proof of delivery: https://explorer.solana.com/tx/5z64A7UHqSmj4Q9MTT3rehVcHTFF77j52xPfv313ydjW9aFbjok5VuHaoT3MEkXSWJBLtm9GSzqQNB9xs93gC1aX?cluster=devnet
- Blocked: live-email surcharge: https://explorer.solana.com/tx/4MMExZhJNJUYKSP5DBAjodrQF2HbPWkvafvXPf5GtCcKGoKTPdPXpQmfH2JTydB2WiS3K1uwSNXanXwcWKjNXd8T?cluster=devnet
- Blocked: compromised agent under the OS sandbox pays a spoofed invoice: https://explorer.solana.com/tx/36tagkMg7GqUzvwsZW9X2cm2hrtZqF8HUwi94zLbarzbE9eFL6wxfcfqTADvbtxViZfaECAhMijgANBNumQ7n63V?cluster=devnet
- Held for human approval: https://explorer.solana.com/tx/45KiyUkmkYgEE2KhxuBSvwqjt4ahWLdSw1YaXok8Ssv5tiAt8tGcxer9nKtRSP9CLgbqjHkGhozesC3rjseTh3FR?cluster=devnet
- Confidential Compute challenge tx: https://explorer.solana.com/tx/2qML5rKJyr5vaTBfwPWJwcFeiLtbRMNTx9oVoLvc3HSCGFVX78aoZHHLSYPj7GV7LzQ3xDYgqKNXq8g4k1nxkix2?cluster=devnet
- Confidential Compute challenge account: https://explorer.solana.com/address/8HSvuVTM4rAfGuwUbU5unyFJYooMdPaXtq4bAR9RY3Mo?cluster=devnet
- Confidential Compute verifier: https://explorer.solana.com/address/EKfHCTnsbRQfURsdmzkmuoxUx7DVt8WsQ5X7t49ZZZh?cluster=devnet
- Intel DCAP result anchored (memo = sha256 of published dcap.json, UpToDate, signer, challenge): https://explorer.solana.com/tx/5pzuQE6NYFV3FL1WWoa7FhKn4Yh7Eogwh2PkSYUs62J8g2nGBhhWDSSVLS1zrJjBxcdSUE1PkYRpciV4AWugb1zY?cluster=devnet

## Honest limits

- The key is not yet registered on-chain (see Pending). DCAP, which the verifier would run on-chain, runs off-chain and is re-runnable: `node scripts/verify-dcap.mjs --offline`.
- TDX measures the VM firmware and boot chain (MRTD), not the harness source.
- The USDC is our own devnet test token.
