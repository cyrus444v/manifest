# AGENTS.md — rules for every AI agent on this repo (Claude Code, Cursor/Grok, …)

Manifest: freight-invoice payment agent. Claude (tool use) only REQUESTS tools; a
deterministic harness decides; every decision becomes a signed, hash-chained
receipt anchored on Solana devnet. Deadline: submissions close 17:45 today.
Priority: a working 5-minute live demo. Small, runnable steps.

## Coordination protocol (models are swapped at random — any agent may pick up any task)
0. **Start of session:** read the `HANDOFF` block at the top of `TASKS.md`, run `git status` + `git log --oneline -5`.
   If the tree is dirty, a previous agent was cut off: inspect `git diff`, finish or commit it as `wip:` first.
1. **Git is the sync layer.** Default: one folder `manifest/` on `main`, agents take turns.
   Only if two agents run AT THE SAME TIME, the second uses worktree `manifest-grok/` on a `<agent>/<task>` branch,
   rebases on `main` before each commit (`git rebase main`; shared .git, no push needed) and whoever is in `main` merges it.
2. **Claim before you code:** in `TASKS.md` set `owner: <agent-name>` + `status: in-progress`. Touch only paths under the task's `owns`;
   need another file → add `needs:` under the task. A claim older than your session with no matching commits is stale: take it over.
3. **Small commits** prefixed with the task id (`T3: verify button`). Keep `npm test` green.
4. **End of session (mandatory, even if out of tokens soon):** commit everything, then rewrite the `HANDOFF` block
   (≤8 lines: done / next / gotchas / how to run). Next agent must be able to continue without re-reading code.
5. **Frozen contracts** (below) change only with a TASKS.md note. Don't refactor code outside your task.
6. All repo content (code, comments, docs, TASKS/HANDOFF, commits) in English only.
7. Never commit or print secrets: keys in `.keys/` and `.env` (gitignored).

## Layout
```
src/harness/   deterministic rules (no LLM)
src/agent/     Claude tool-use loop (AGENT=live|replay)
src/signer/    Signer: MockSigner | EnclaveSigner (SIGNER=mock|enclave)
src/receipts/  canonical JSON, receipts, offline verify (FROZEN contract)
src/solana/    devnet memo anchor + USDC pay
src/attestation/ Mode A registration (time-boxed)
web/           verification page (Vite, vanilla TS)
fixtures/      seeded emails, master data, recorded runs
data/          runtime output: receipts.jsonl, attestation.json (gitignored)
```
Commands: `npm test` · `npm run agent -- scene1|scene2|scene3 [--harness-off]` · `npm run verify` · `npm run web` · `npm run demo`

## FROZEN contract: data/receipts.jsonl (one Envelope per line)
```ts
type Envelope = {
  receipt: {               // ← this object is what gets hashed
    version: 1; receipt_id: string; ts: string;
    decision: "ALLOWED" | "BLOCKED" | "HELD"; tool: string; args: object;   // HELD = all rules passed, amount above threshold -> human approval, nothing paid
    rule_results: { rule: string; passed: boolean; detail: string }[];
    invoice_id: string | null; carrier_id: string | null;
    prev_receipt_hash: string;          // hex; first = "0"*64
    payment: { recipient: string; amount_base_units: string; amount_usdc: string; mint: string } | null;
  };
  hash: string;            // hex sha256(utf8(canonicalize(receipt)))
  sig: string;             // base58 Ed25519 signature over the 32 raw hash BYTES (not the hex string)
  signer_pubkey: string;   // base58
  attestation_mock: boolean;
  chain: { cluster: "devnet"; anchor_tx: string | null; payment_tx: string | null } | null; // NOT hashed
};
```
- `canonicalize` = recursively sorted keys, no whitespace: `src/receipts/canonical.ts` (browser-safe; import it, don't copy).
- On-chain memo (SPL Memo program `MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`): `manifest:v1:<hash>:<sig>`.
  For ALLOWED pay, the same tx also holds the USDC transfer; `payment_tx == anchor_tx`.
- "Rule that fired" = first `rule_results` entry with `passed:false` (for HELD that is `below_approval_threshold`).
- `pay` args include `surcharges: {type, amount_usdc}[]` (may be absent in old receipts). Agreements in fixtures/masterdata.json carry `allowed_surcharges`; top-level `approval_threshold_usdc`.
- `data/attestation.json` = `src/signer/types.ts#Attestation`. `mock:true` ⇒ every UI shows a red **MOCK ATTESTATION** badge.
