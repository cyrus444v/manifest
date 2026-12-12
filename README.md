# Manifest

**A trust layer for AI agents that move money.** First use case: freight payments.

A cargo manifest lists everything on board. Manifest lists everything your AI agent does, and anyone can verify it.

Built at ComputeWorks (London, Dec 12) for **Track 3: Verifiable AI Agents (powered by Solana)**.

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

## Innovation feature: "Cheques, not keys" (proposed)

The agent never gets a key. After the rules pass, the harness signs a payee- and amount-bound, expiring Solana transaction with the receipt embedded, and hands it to the agent to submit. A leaked cheque can only pay the right carrier the right amount, once. Details: [docs/INNOVATION-cheques-not-keys.md](docs/INNOVATION-cheques-not-keys.md).

## Repo layout

| Path | Owner | Status |
|---|---|---|
| `src/config.ts` | – | ✅ constants (RPC, verifier program id) |
| `src/attestation.ts` | Vladimir | ✅ challenge, REPORT_DATA, TDX quote · ⏳ `register()` |
| `src/attest-cli.ts` | Vladimir | ✅ end-to-end attestation test |
| `scripts/vm-setup.sh` | Vladimir | ✅ VM setup + manual quote |
| `src/data.ts` | Cyrus | ⏳ fake carriers, contracts, orders, inbox |
| `src/harness.ts` | Cyrus | ⏳ rules + receipts |
| `src/solana.ts` | Cyrus | ⏳ wallet, payment + memo receipt in one tx |
| `src/agent.ts` | Cyrus | ⏳ agent loop (normal / naive mode) |
| `web/index.html` | Cyrus | ⏳ verification page |
| `docs/HANDOFF-vladimir.md` | – | task brief for the TDX / verifier part |

## Run

```sh
npm install
cp .env.example .env   # fill in keys, never commit .env
# laptop (no TDX):
node src/attest-cli.ts --offline --mock
# TDX VM:
bash scripts/vm-setup.sh
sudo node --env-file-if-exists=.env src/attest-cli.ts --offline   # quote only
sudo node --env-file-if-exists=.env src/attest-cli.ts             # with on-chain challenge
```

Requires Node ≥ 24 (runs TypeScript directly).

## Security notes

- Devnet only. The Solana Confidential Compute verifier is an unaudited beta.
- Never commit `.env`, keypair files or `id.json` (see `.gitignore`).
