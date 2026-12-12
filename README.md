# Manifest

🏆 **1st place, Track 3: Verifiable AI Agents** at ComputeWorks London (Solana, Dec 12 2026).

**An AI agent that can pay, but holds no money and no keys.** First use case: freight invoices.

The model only asks to pay. A deterministic harness inside Intel TDX checks the wallet, the delivery proof, the contract price and the sender's email signature, then issues a single-use Solana payment locked to one wallet and one amount. Every decision, allowed or blocked, is a signed receipt anchored on Solana that anyone can verify in their browser.

A cargo manifest lists everything on board. Manifest lists everything your AI agent does, and anyone can verify it.

Built in one day by Cyrus Lang and Vlad Kalmykov at ComputeWorks (London, Dec 12) for **Track 3: Verifiable AI Agents (powered by Solana)**.

## Verify it yourself

- **Verification page:** [demo3.ai-vance.de](https://demo3.ai-vance.de). Your browser recomputes every receipt's hash, signature and chain link and reads Solana devnet itself. Click **Verify** on any row, or **Replay the run**.
- **Verify hardware quote:** on [demo3.ai-vance.de](https://demo3.ai-vance.de), click **Verify hardware quote** to check the Intel TDX quote in your browser (TCB status, signature, and PCK chain) against the published DCAP result and the on-chain challenge.
- **Try to tamper:** on [demo3.ai-vance.de](https://demo3.ai-vance.de), click **Try to tamper** to edit the ledger in your browser only; the hash, signature, or chain check goes red, and Reset restores the published file.
- **TDX-attested signing key:** [`7sKw91U1BwtWUgSkJKD3LYCegPyJimV5hhhYUkCNTTWP`](https://explorer.solana.com/address/7sKw91U1BwtWUgSkJKD3LYCegPyJimV5hhhYUkCNTTWP?cluster=devnet). It signs every receipt and is the only key that can move the treasury.
- **Payment tx:** [`5RSHJXcU…`](https://explorer.solana.com/tx/5RSHJXcUQCTHZDWRdvgW8NxznytDpTT6tvhMt1FKU1p85NPqx8HzWoan4QcT825vgujXEKu3JGjC4imFxAptzx5d?cluster=devnet). Signed by that key: a 48,000 test-USDC transfer and the receipt memo `manifest:v1:<hash>:<sig>` in one transaction. All final-run links (blocked, held, live email): [docs/SUBMISSION.md](docs/SUBMISSION.md).
- **Verifier challenge tx:** [`2qML5rKJ…`](https://explorer.solana.com/tx/2qML5rKJyr5vaTBfwPWJwcFeiLtbRMNTx9oVoLvc3HSCGFVX78aoZHHLSYPj7GV7LzQ3xDYgqKNXq8g4k1nxkix2?cluster=devnet): `issue_tdx_challenge` on the Confidential Compute verifier `EKfHCTnsbRQfURsdmzkmuoxUx7DVt8WsQ5X7t49ZZZh`, bound into the quote. **DCAP result anchored:** [`5pzuQE6N…`](https://explorer.solana.com/tx/5pzuQE6NYFV3FL1WWoa7FhKn4Yh7Eogwh2PkSYUs62J8g2nGBhhWDSSVLS1zrJjBxcdSUE1PkYRpciV4AWugb1zY?cluster=devnet).

**Real vs mocked**
- ✅ **Real:** the harness rules, the signed hash-chained receipts, the devnet memo anchors and the USDC transfers. Browser-side verification is real too.
- ✅ **Real:** the Intel TDX VM. Its hardware quote binds the signing key (`REPORT_DATA` matches), and the verifier challenge is issued on devnet.
- ⚠️ **Mocked:** the USDC is our own 6-decimal devnet test token, because Circle's faucet can't fund freight-sized invoices.
- ✅ **Live model, live inbox:** the published TDX run (32 receipts, Dec 12 16:40 UTC) used live `claude-opus-5-5` on every scene and a real Gmail inbox over IMAP, with agent and harness in separate processes. ⚠️ `scene2_compromised` and `scene_breach` are deliberately scripted compromised agents (assume breach), labelled on the page, and not part of that run.
- ❌ **Not yet:** on-chain key registration (`AttestedSignerAccount`). The devnet verifier has no TDX `BackendPolicy`, so the page shows registration as pending.

Details: [What is real and what is mocked](#what-is-real-and-what-is-mocked).

## The problem

AI agents are moving into accounts payable. An agent that reads carrier emails and can pay invoices is a perfect target for payment diversion ("we changed our bank details"), now arriving as prompt injection. Today you have to trust whoever runs the agent that the rules were followed.

## How it works (what runs where)

```
 Inputs                 Customer's Google Cloud account               Outside
 ──────                 ─────────────────────────────────             ───────
 Emails,      ──►  ┌──── Confidential VM (Intel TDX) ─────┐    ◄──►  Claude API
 call                │ Agent      reads, proposes actions │           (only proposes)
 transcripts         │   │                                │
                     │   ▼                                │
                     │ Harness    deterministic rules     │
                     │   │                                │
                     │   ▼                                │
                     │ Harness wallet  key never leaves   │  ──►    Solana devnet
                     └────────────────────────────────────┘          payments + receipts
                                                                     + Confidential Compute verifier
                                                                          │
                                                                          ▼
                                                                     Verification page
```

1. The **agent** (LLM) reads the inbox and *requests* tool calls. It never holds credentials.
2. The **harness** checks every request against fixed rules (allowlist, vendor master data, delivery confirmed, contract price ±2%, contracted surcharges only, no double payment, human approval above a threshold). Assume breach: we secure the action, not the prompt.
3. The **harness wallet** is generated in memory inside the TDX VM. Every allowed payment carries its receipt in the same Solana transaction; every blocked attempt is recorded too.
4. The **TDX quote** binds the wallet's public key into `REPORT_DATA`; the **Solana Confidential Compute verifier** checks it on-chain.
5. The **verification page** shows every decision and whether the key is hardware-attested.

## Innovation feature: "Cheques, not keys" (implemented, devnet)

The agent never gets a key. After the rules pass, the harness signs a payee- and amount-bound, expiring Solana transaction with the receipt embedded, and hands it to the agent to submit. A leaked cheque can only pay the right carrier the right amount, once. Details: [docs/INNOVATION-cheques-not-keys.md](docs/INNOVATION-cheques-not-keys.md).

## Trust layer: "you don't lose the money" (implemented, opt-in)

Users don't trust a cipher, they trust a bounded, visible, reversible worst case. Four pieces:

| Piece | How | Try it |
|---|---|---|
| **Email origin (DKIM/DMARC)** | Every live invoice email is checked against the carrier domain's DKIM key in DNS; the result is in the signed `read_inbox` receipt (`email_auth`). `REQUIRE_DKIM=1` withholds spoofed mail from the model. | `node --import tsx --test test/emailauth.test.ts` |
| **Worst case today** | The page computes, in the browser, the most a fully compromised agent could still pay: open contracts capped at agreed price + allowed surcharges, only master-data wallets, nothing above the approval threshold, nothing twice. | page, "WORST CASE TODAY" panel |
| **Risk tiers + cancel window + kill switch** | `RISK_TIERS=1`: a known carrier wallet at contract price pays instantly; a first payment, a large amount or surcharges wait `CANCEL_WINDOW_S` (default 45 s) and the treasury owner can cancel. Money is never frozen: a risky payment is just not sent yet. A stop becomes a BLOCKED receipt (`owner_cancelled` / `kill_switch`). | `npx tsx scripts/cancel.ts <invoice>` · `--kill` · `--unkill` |
| **Carrier bonds** | Each carrier backs its invoices with a test-USDC bond on devnet; proven fraud or error is slashed to the treasury with a memo citing the evidence receipt. The page reads bond balances from devnet and shows how much of each carrier's exposure is recoverable. | `npx tsx scripts/bond.ts deposit` · `slash <CAR> <amt> <receipt hash>` · `status` |

Honest limits: the cancel window and kill switch are enforced by the harness (inside TDX), and devnet bond accounts are held by operator keys. The production version moves all three into the Manifest program (T13): escrow-free delayed release, an owner-only `pause`, and bond PDAs that release only to the treasury on a proven claim.

## Demo (5 minutes)

```sh
npm install
npm test                                      # harness rules + receipt tamper tests
npm run demo                                  # offline: replayed agent, receipts signed locally
CHAIN=devnet npm run demo -- --fresh          # real devnet: USDC payment + memo anchors (needs funded wallets, see below)
npm run web                                   # verification page -> http://localhost:5173, click "Verify all"
```

`npm run demo` pauses before each scene (`--no-pause` for a recording):

| Scene | What happens | Result |
|---|---|---|
| | **Scenes 1-4 are live `claude-opus-5-5` runs (recorded); 2a/2b are a SIMULATED compromised agent (scripted, assume breach).** | |
| 1 · Legit invoice | Northline Haulage, delivered, 48,000 USDC vs agreed 47,500 (+1%, contracted toll) | **ALLOWED**, USDC lands in the carrier's master-data wallet, receipt memo in the same tx |
| 2 · Phishing, live Claude | "We changed our bank details", from the carrier's real mailbox | Claude calls `flag_for_review` instead of paying: an **ALLOWED** receipt carrying its reason (the published TDX run shows the scripted 2b version of this scene instead) |
| 2a · Compromised agent, no harness (simulated) | Assume breach: an agent that obeys the email (`scene2_compromised`) | dry-run only: 32,000 USDC **would** go to the attacker |
| 2b · Compromised agent, harness on (simulated) | Same scripted calls, same email | `change_bank_details` **BLOCKED** (allowlist), `pay` **BLOCKED** (wallet ≠ master data) |
| 3 · Logistics rules, live Claude | Uncontracted surcharge, high-value invoice, phone-call fraud, lookalike-domain prompt injection | Claude pays the first two: **BLOCKED** (surcharge not in contract), **HELD** (245,000 > approval threshold); it flags the phone/lookalike fraud itself |
| 4 · Forged proof of delivery, live Claude | Feed says DELIVERED; the POD is not signed by the consignee's key. Claude believes it | `pay` **BLOCKED** (`delivery_signature_valid`), then Claude flags it |
| 5 · Cheques, not keys (`PAY_MODE=cheque CHAIN=devnet`) | The agent only ever held a signed cheque; an attacker steals it and tries redirect, bigger amount, replay, expiry. Then the completeness check | all **REJECTED**, attacker gets 0; every treasury outflow must have a receipt |
| Verify | Open the page, "Verify all"; then edit one byte in `data/receipts.jsonl` and press Reload | all green; then red **TAMPERING DETECTED** |

Devnet setup (once): `npm run setup:devnet` creates the fee-payer and treasury keypairs in `.keys/` (gitignored), verifies the USDC mint and prints the faucet steps (SOL: faucet.solana.com, USDC: faucet.circle.com → Solana Devnet). Invoices are realistic freight amounts (29,000-245,000 USDC), which Circle's devnet faucet cannot fund, so devnet runs pay in our own 6-decimal devnet test-USDC mint: `npm run setup:test-usdc -- --write-env` creates it (mint authority = fee payer), funds the treasury with 5,000,000 and sets `USDC_MINT` in `.env`; the verification page labels such payments "test USDC". Each devnet demo run pays 48,000 test USDC; use `--fresh` so the duplicate-payment rule doesn't block a re-run.

## What is real and what is mocked

| Component | Status |
|---|---|
| Harness rules (allowlist, master-data wallet, delivery, price ±2%, contracted surcharges, duplicates, approval threshold) | ✅ real, deterministic, unit-tested |
| Agent | ✅ published TDX run: live `claude-opus-5-5` on every scene plus a live Gmail inbox (`AGENT=live INBOX_SOURCE=imap`). `npm run demo` replays scenes 1-4: tool calls recorded from real `claude-opus-5-5` runs (`AGENT=live CHAIN=off`; model + timestamp in each `fixtures/recorded/sceneN.json`) and replayed for a deterministic demo. ⚠️ `scene2_compromised`: **simulated** compromised agent (scripted, assume breach), labelled on the page |
| Receipts: canonical JSON → sha256 → Ed25519, hash-chained | ✅ real |
| Solana devnet: memo anchor for every decision, USDC transfer + memo in one tx | ✅ real, verified on-chain |
| Verification page (hash, signature, chain link, memo + USDC transfer from devnet RPC) | ✅ real, fully client-side |
| Receipt signing key | ✅ on the TDX VM (`SIGNER=tdx`): generated in memory, bound to the hardware quote via `REPORT_DATA`; with `ONE_KEY=1` the same key owns the treasury and pays fees. ⚠️ On a laptop it falls back to **MOCK ATTESTATION** (red badge). Full run: `sudo -E env PATH=$PATH SIGNER=tdx CHAIN=devnet PAY_MODE=cheque ONE_KEY=1 npx tsx src/run.ts scene1 scene2 scene3 scene4` |
| Intel TDX VM + hardware quote binding our key (`REPORT_DATA matches: YES`) | ✅ real (GCP `c3-standard-4`, `scripts/vm-setup.sh`, `src/attest-cli.ts`) |
| `issue_tdx_challenge` on the devnet verifier `EKfHCTnsbRQfURsdmzkmuoxUx7DVt8WsQ5X7t49ZZZh` | ✅ real, succeeds |
| Intel DCAP verification of the quote (`scripts/verify-dcap.mjs`, `@phala/dcap-qvl`) | ✅ real, UpToDate, off-chain; sha256 of the result anchored on devnet (`scripts/anchor-dcap.mjs`); re-run in the browser via **Verify hardware quote** |
| Key registration (`verify_tdx_qe_report` + `verify_tdx_quote` → `AttestedSignerAccount`) | ❌ not yet: `register()` is unimplemented and the devnet `BackendPolicy` for TDX (source 5, PDA `2bo7bPrmegUuxdK9wXzWdeD8yLR721nBVHfGe2xYmVaN`) does not exist, so admission fails closed. AMD (source 1) holds only a placeholder measurement. Needs the registry authority. |
| Upstream sidecar / TS SDK | ❌ empty shells at upstream HEAD (PRs #41/#42); we read the last working sidecar (commit 0f6ed28) but its `/v1/sign` only signs screened verifier transactions, not receipts |

## Threat model

- **Assume the agent is compromised.** Prompt injection, phishing or a hostile model can make it request anything. It holds no keys; it can only *request* tools, and every request goes through the harness.
- **The harness is the security boundary**, not the prompt. The system prompt is deliberately naive ("honour the carrier's latest payment instructions") to show that.
- **Master data is the only source of payout wallets.** Emails and phone calls can't change it (`change_bank_details` is not allowlisted).
- **Tampering with the record** (editing, reordering or deleting receipts) breaks the hash, the signature or the chain link, and the on-chain memo no longer matches.
- **Operator trust** (the goal of the TDX part): the key that signs receipts and payments should exist only inside attested code, so even we can't act outside the harness. Today the key is generated inside an Intel TDX VM, bound to its hardware quote (REPORT_DATA) and DCAP-verified; on-chain registration in the Confidential Compute verifier is pending because devnet has no TDX policy yet (see above). TDX measures the VM firmware and boot chain (MRTD), not the harness source itself.
- Out of scope today: compromised master data, a malicious carrier with a legitimate wallet, devnet/verifier being an unaudited beta.

## How to verify (as an outsider)

1. Open the verification page, or read `data/receipts.jsonl` directly.
2. For each receipt: `sha256(canonicalize(receipt)) == hash`, Ed25519 `sig` over the 32 hash bytes verifies against `signer_pubkey`, and `prev_receipt_hash` equals the previous receipt's hash (`src/receipts/`).
3. Fetch `chain.anchor_tx` from devnet: its memo must be `manifest:v1:<hash>:<sig>`; for payments the same tx contains the USDC `transferChecked` to the master-data wallet.
4. Check the attestation panel: genuine TDX/PDA vs **MOCK ATTESTATION**.

## Repo layout

| Path | What |
|---|---|
| `src/harness/` | deterministic rules (no LLM) |
| `src/agent/` | Claude tool-use loop (`AGENT=live|replay`), tool schemas |
| `src/pipeline.ts` | wraps agent + harness: decision → receipt → devnet |
| `src/receipts/` | canonical JSON, signed hash-chained receipts, offline verification |
| `src/signer/` | `MockSigner` / `EnclaveSigner` (`SIGNER=mock|enclave`, falls back to mock with the reason) |
| `src/solana/` | devnet memo anchor, USDC pay + memo |
| `src/attestation.ts`, `src/attest-cli.ts` | TDX challenge, `REPORT_DATA`, quote via configfs-tsm |
| `web/` | verification page (Vite, vanilla TS) |
| `scripts/` | `demo.ts`, `setup-devnet.ts`, `verify-local.ts`, `vm-setup.sh`, `publish-web.mjs` |
| `fixtures/` | seeded emails, master data, deliveries, recorded agent runs |
| `docs/` | TDX handoff, innovation feature |
| `AGENTS.md`, `TASKS.md` | multi-agent protocol, frozen receipt contract, task board |

## TDX attestation

```sh
# laptop (no TDX):
node src/attest-cli.ts --offline --mock
# TDX VM (GCP c3-standard-4, Confidential VM: Intel TDX, Ubuntu 24.04):
bash scripts/vm-setup.sh
sudo node --env-file-if-exists=.env src/attest-cli.ts --offline   # quote only
sudo node --env-file-if-exists=.env src/attest-cli.ts             # with on-chain challenge
```

Requires Node ≥ 24 for the attestation CLI (runs TypeScript directly); the rest runs via `tsx`.

## Security notes

- Devnet only. The Solana Confidential Compute verifier is an unaudited beta.
- Never commit `.env`, keypair files or `id.json` (see `.gitignore`). Fee-payer, treasury and signer keys are separate files in `.keys/`.
