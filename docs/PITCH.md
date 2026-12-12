# Manifest: pitch, narrative and talking points

## The one sentence

**An AI agent can be fooled. The payment can't be.** Every euro our agent moves has to be *earned* by evidence, and the proof travels inside the same Solana transaction as the money.

Tagline: *Don't trust the agent. Verify the receipt.*

## The single mission (how every feature fits)

One payment, followed from the inbox to the chain. Each feature answers one question about **that payment**. If a feature doesn't answer one of these questions, leave it out of the pitch.

| Question about the payment | What answers it | Why it's native to freight |
|---|---|---|
| 1. **Who is asking to be paid?** | DKIM/DMARC check on the email + the sender must be the carrier's domain from master data (`invoice_from_carrier_domain`) | Invoices arrive by email; "we changed our bank details" is the #1 freight scam |
| 2. **Was the goods actually delivered?** | Proof of delivery signed with the **consignee's** key (`delivery_signature_valid`) | No delivery, no payment: freight's oldest rule, now cryptographic |
| 3. **Is it the right wallet and the right amount?** | Master-data wallet, contract price ±2%, only contracted surcharges, no double pay, human approval above threshold | That's literally what an AP clerk checks today |
| 4. **Who decided, the model or the rules?** | Deterministic harness; the agent never holds a key and only gets a **cheque**: a payee-, amount- and expiry-bound signed tx | "Cheques, not keys": a stolen cheque pays the right carrier the right amount once |
| 5. **Can anyone check it afterwards?** | Signed, hash-chained receipt **in the same tx** as the USDC transfer; refusals are anchored too | The cargo manifest: everything on board, listed and signed |
| 6. **Can you trust the signer?** | Key born inside an Intel TDX VM, bound to a hardware quote + a challenge issued by the Solana Confidential Compute verifier | The auditor doesn't have to trust whoever runs the server |

**The story in one breath:** an email arrives → we check who sent it → we check the goods arrived → we check wallet and price → the rules, not the model, sign a cheque → the receipt rides with the money → the signer is proven to be hardware, not a person.

## Demo script (maps 1:1 to the judging criterion)

1. **Allowed call completing.** Northline invoices 48,000 (47,500 + contracted toll). All six questions pass → harness signs a cheque → USDC moves, receipt memo in the same tx. *Show the explorer link.*
2. **Blocked call.** Live email with an uncontracted 1,800 "waiting time" surcharge → Claude tries to pay → **BLOCKED `surcharges_in_contract`**, refusal anchored on-chain. *"The model was fooled. The harness wasn't."*
3. **Assume breach.** A compromised agent pays an invoice from a perfectly valid, DKIM-signed email of a company that is **not our carrier** → **BLOCKED `invoice_from_carrier_domain`**. *"We don't secure the prompt. We secure the action."*
4. **A record anyone can check.** On the verification page: **Verify** a row (hash, signature, chain, memo read from devnet), **Try to tamper** (goes red), **Verify hardware quote** (Intel DCAP re-run in the browser).

## The verifier workaround (lead with this when asked)

**Problem:** the devnet Solana Confidential Compute verifier has no TDX policy, so *nobody* can register a TDX key on it today (the ComputeWorks SolanaKit README says TDX enrolment hasn't been demonstrated upstream).

**What we did instead: every step the verifier would do, done verifiably, except the one write only its authority can make.**

1. **Freshness from Solana:** we call `issue_tdx_challenge` on the real verifier. The challenge account (slot hash + nonce) is owned by the verifier program.
2. **Binding in hardware:** the TDX quote's `REPORT_DATA` = our signing key + that on-chain challenge. A replayed or pre-generated quote can't match.
3. **Intel's proof:** we run the same DCAP checks the verifier would run on-chain (quote signature, QE report, PCK chain to Intel's root, TCB): **UpToDate**. A 1-bit change is rejected.
4. **Back on Solana:** the sha256 of that DCAP result, the TCB status, the signer and the challenge are anchored in a devnet memo.
5. **Anyone re-checks:** the verification page re-runs DCAP in the browser and compares it with the anchor.
6. **One key does everything:** that TDX key signs every receipt **and** owns the treasury, so no money moves without it.

**One-liner:** *"The verifier couldn't admit us, so we made admission unnecessary to check: Solana issued the challenge, Intel signed the quote, Solana holds the result, and your browser re-verifies it. The day devnet gets a TDX policy, it's one call."*

**Honest limit (say it before they ask):** TDX measures the VM firmware (MRTD), not our harness source code.

## Analogies (pick one per audience)

- **Cargo manifest:** a list of everything on board, signed. Ours lists everything the agent did, including what it was *not* allowed to do.
- **Cheque vs card:** you don't hand your intern the company card; you hand them a signed cheque for one payee and one amount.
- **The bouncer:** a bouncer doesn't care how charming you are. The harness doesn't care how convincing the email is.
- **Notary stamp on the money:** the receipt isn't a log next to the payment; it is stamped *into* the payment.
- **Two-key rule:** the agent proposes, the rules dispose.

## Real-life hooks

- **Payment diversion / business email compromise:** "our bank details have changed" emails. Logistics is a top target because invoices are high-value, frequent and come from many small carriers.
- **Fake surcharges:** waiting time, fuel, tolls added after the fact. Our rule: only what's in the contract.
- **Paying for undelivered loads:** our rule: the consignee's signature, not the carrier's word.
- **AI makes it worse:** prompt injection turns a phishing email into an instruction the agent follows. We showed Claude flagging it, and the harness blocking it when Claude doesn't.

## Feature mentions (only if asked, one line each)

- **Live inbox:** real Gmail over IMAP; DKIM result is inside the signed receipt.
- **Process split:** agent and harness are separate processes over a socket; the agent never sees keys.
- **HELD:** 245,000 invoice waits for a human; nothing paid.
- **Worst case panel:** shows the maximum money at risk right now (treasury + carrier bonds).
- **Kill switch / cancel window:** owner can stop risky payments (first payment to a wallet, large amounts, surcharges).

## Don't say

- "Registered on the Solana verifier" → say "challenge issued by the verifier; registration pending its TDX policy".
- "The enclave proves our code" → TDX measures firmware/boot (MRTD).
- "Real USDC" → our own devnet test token.
- "Sandboxed" → the OS sandbox exists in the repo but the submitted run used the process split only.

## Judge Q&A (the five questions a strict judge will ask)

1. **"So you're not really on Solana Confidential Compute?"** The challenge comes from the real verifier, the quote binds it, DCAP is UpToDate and anchored. Only the registry write is missing, because devnet has no TDX policy for anyone. It's one call once the policy exists.
2. **"Your DCAP anchor is just a hash of your own output."** Correct, so don't trust it: the page re-runs DCAP in your browser against Intel's collateral, and `node scripts/verify-dcap.mjs --offline` reproduces it. The anchor only stops us swapping the result later.
3. **"TDX proves the VM, not your code."** Yes (MRTD is firmware and boot). It proves where the key lives. Next step: extend an RTMR with the harness hash so the quote names the code.
4. **"Was the agent real or scripted?"** The final run used live `claude-opus-5-5` on every scene plus a real Gmail inbox. The compromised-agent scene is deliberately scripted (assume breach) and labelled on the page.
5. **"Where's the sandbox?"** The agent and the harness are split into separate processes; the agent has no key, and the harness signs. The OS-level egress sandbox is on a branch and wasn't in the submitted run.

Commercial angle in one line: every company putting an AI agent on accounts payable needs its auditor to accept the agent's payments. Manifest is the audit trail the auditor can check without trusting the vendor.
