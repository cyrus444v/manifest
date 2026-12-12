# Manifest — Superteam Earn submission

**Project name:** Manifest

**One-line pitch:** Don't trust the agent. Verify the receipt.

## Description

Manifest is a trust layer for AI agents that pay freight invoices. The model only requests tools. It never holds a key. A deterministic harness allows a call only when the tool is on the allowlist, the payout wallet is the carrier's master-data wallet, the consignee's proof of delivery verifies, the amount stays within 2% of the contract, every surcharge is contracted, the invoice was not already paid, and the amount is under the human-approval threshold. Each decision, allowed or blocked, is a signed hash-chained receipt. An allowed payment and its receipt memo are one Solana devnet transaction. The signing key is created in memory inside an Intel TDX VM. Intel DCAP verifies that quote as UpToDate, and that result is anchored on devnet. Anyone can recompute the record in-browser. A compromised agent can ask for a new bank account. The harness refuses, and the refusal stays on the record.

## How it meets Track 3

**An allowed call.** Scene 1 is a real recorded `claude-opus-5-5` run. Northline Haulage invoices 48,000 test USDC against an agreed 47,500 plus a contracted toll. The harness allows `pay`. The carrier's master-data wallet receives the tokens, and the receipt memo `manifest:v1:<hash>:<sig>` is in the same transaction: [payment tx `5A3cZvxr…zxnSWzt`](https://explorer.solana.com/tx/5A3cZvxriqRm7uyswwf85GJ72pnXeLEqzYahE8LiGTBHQS34cg47X5dJ7sHMYygd8b8YZsjsN9aeSP664zxnSWzt?cluster=devnet).

**A blocked call that leaves the harness.** The agent can request `change_bank_details` or a `pay` to a wallet that is not in master data. Neither is allowed. `change_bank_details` is not on the tool allowlist. A `pay` to any other wallet fails `wallet_matches_master_data`. Both decisions are signed and anchored. The scripted breach that tries this is `scene2_compromised` (simulated; see below). In the live scene 2 recording, the model reads the same phishing mail and calls `flag_for_review` instead of paying.

**A record anyone can check, using Solana Confidential Compute.** Every receipt is hash-chained and anchored on Solana devnet. The signing key was generated in an Intel TDX VM and bound into the quote's `REPORT_DATA`. The freshness challenge is on-chain: [`issue_tdx_challenge`](https://explorer.solana.com/tx/27aE6mRPkGiH9UYVmahqz5Kn9ZWXYe8ZHMvFuafUXn3NVgP9nmLQ8a2czHGi7UGgYb4HSPsR2jDck6XCmEdnMZHr?cluster=devnet) on the Confidential Compute verifier [`EKfHCTnsbRQfURsdmzkmuoxUx7DVt8WsQ5X7t49ZZZh`](https://explorer.solana.com/address/EKfHCTnsbRQfURsdmzkmuoxUx7DVt8WsQ5X7t49ZZZh?cluster=devnet). Intel DCAP verification of that quote is **UpToDate** (quote signature, QE report, PCK chain, TCB), done off-chain with `@phala/dcap-qvl`, and the result hash is anchored on devnet (`manifest:dcap:v1:…`). The verification page recomputes the receipt hash, signature, and chain, reads the memo and the transfer from devnet, and can re-check the quote in the browser. On-chain registration of the key (`AttestedSignerAccount`) is still pending: devnet has no TDX allowlist.

## What is real, simulated, or pending

**Real**

- Harness rules, signed hash-chained receipts, devnet memo anchors, and test-USDC transfers.
- Scenes 1–4: tool calls recorded from live `claude-opus-5-5` runs and replayed.
- Live email: `INBOX_SOURCE=imap` reads a real mailbox (UNSEEN messages over IMAP). The shipment used for that path is SHP-1007.
- Intel TDX signing key [`yHZPZ2rUTrrz11JJHRa5uYyWBVwxAXHjgC74GVhCLgQ`](https://explorer.solana.com/address/yHZPZ2rUTrrz11JJHRa5uYyWBVwxAXHjgC74GVhCLgQ?cluster=devnet), generated in memory in the VM. The hardware quote binds that key (`REPORT_DATA`).
- DCAP: **UpToDate**, verified off-chain, and anchored on devnet. The page's **Verify hardware quote** check compares the quote, the published DCAP result, and the anchor memo.
- Solana Confidential Compute challenge: the `issue_tdx_challenge` transaction above is on devnet. The challenge account is owned by the verifier program.

**Simulated**

- `scene2_compromised` is a scripted compromised agent (assume breach), not a model run. The page badges those rows **SIMULATED COMPROMISED AGENT**.
- The USDC is our own 6-decimal devnet test token. Circle's faucet cannot fund freight-sized invoices.
- **Try to tamper** edits a copy of the ledger in the browser only. It does not change the published file or the chain.

**Pending**

- Confidential Compute registration. `verify_tdx_quote` cannot admit the key: the devnet verifier has no TDX `BackendPolicy` / allowlist. The page shows registration as pending. Only the registry authority can add the measurement.
- A laptop run without the VM falls back to **MOCK ATTESTATION**. The linked key and quote above are from the TDX VM, not that fallback.

## Links

- Repo: https://github.com/cyrus444v/manifest
- Verification page: https://demo3.ai-vance.de
- Signing key: https://explorer.solana.com/address/yHZPZ2rUTrrz11JJHRa5uYyWBVwxAXHjgC74GVhCLgQ?cluster=devnet
- Payment tx (current public run, 48,000 test USDC): https://explorer.solana.com/tx/5A3cZvxriqRm7uyswwf85GJ72pnXeLEqzYahE8LiGTBHQS34cg47X5dJ7sHMYygd8b8YZsjsN9aeSP664zxnSWzt?cluster=devnet
- Confidential Compute challenge tx: https://explorer.solana.com/tx/27aE6mRPkGiH9UYVmahqz5Kn9ZWXYe8ZHMvFuafUXn3NVgP9nmLQ8a2czHGi7UGgYb4HSPsR2jDck6XCmEdnMZHr?cluster=devnet
- Confidential Compute verifier: https://explorer.solana.com/address/EKfHCTnsbRQfURsdmzkmuoxUx7DVt8WsQ5X7t49ZZZh?cluster=devnet

## Placeholders

Replace each line before the form is sent. Do not delete the marker.

- **PLACEHOLDER final-run payment tx:** not yet. The fresh program plus TDX run has not been published. Paste the explorer URL of that payment here. Until then, use the current public payment tx above.
- **PLACEHOLDER T20 rejected-replay simulation:** not yet. Paste the result or link when the rejected replay exists.
- **PLACEHOLDER video link:** not yet. Paste the demo video URL here.
