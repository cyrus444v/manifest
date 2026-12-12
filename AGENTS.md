# AGENTS.md — rules for every AI agent on this repo (Claude Code, Cursor/Grok, …)

Manifest: freight-invoice payment agent. Claude (tool use) only REQUESTS tools; a
deterministic harness decides; every decision becomes a signed, hash-chained
receipt anchored on Solana devnet. Deadline: submissions close 17:45 today.
Priority: a working 5-minute live demo. Small, runnable steps.

## Coordination protocol (read before every task)
1. **Git is the sync layer.** Each agent works in its OWN git worktree + branch:
   - Claude Code: `manifest/` on `main`
   - Cursor/Grok: `manifest-grok/` on `grok/*` branches (`git worktree list`)
   Never edit the other agent's worktree folder.
2. **Claim before you code.** Pick a task in `TASKS.md`, set `owner` + `status: in-progress`,
   commit that line alone (`chore(tasks): claim T#`). Only touch paths listed under the task's `owns`.
   Need a file you don't own? Add a note under the task (`needs:`) instead of editing it.
3. **Sync often.** Before starting and before each commit: `git fetch . main:main 2>/dev/null; git rebase main`
   (same machine, shared .git: branches are visible instantly, no push needed).
   Claude Code merges `grok/*` into `main` when a task is `status: review`.
4. **Small commits**, message prefix = task id (`T3: verify button`). Keep `npm test` green.
5. **Frozen contracts** (below) change only via a TASKS.md note + owner OK. Don't refactor others' code.
6. Never commit secrets: keys live in `.keys/` and `.env` (gitignored). Never print them.
7. When done: `status: review`, one-line result under the task. Keep notes terse (token budget).

## Layout
```
src/harness/   deterministic rules (no LLM)          owner: claude
src/agent/     Claude tool-use loop (AGENT=live|replay)  owner: claude
src/signer/    Signer: MockSigner | EnclaveSigner (SIGNER=mock|enclave)  owner: claude
src/receipts/  canonical JSON, receipts, offline verify   owner: claude (FROZEN contract)
src/solana/    devnet memo anchor + USDC pay            owner: claude
src/attestation/ Mode A registration (time-boxed)       owner: claude
web/           verification page (Vite, vanilla TS)    owner: see TASKS.md
fixtures/      seeded emails, master data, recorded runs
data/          runtime output: receipts.jsonl, attestation.json (gitignored)
```
Commands: `npm test` · `npm run agent -- scene1|scene2 [--harness-off]` · `npm run verify` · `npm run web` · `npm run demo`

## FROZEN contract: data/receipts.jsonl (one Envelope per line)
```ts
type Envelope = {
  receipt: {               // ← this object is what gets hashed
    version: 1; receipt_id: string; ts: string;
    decision: "ALLOWED" | "BLOCKED"; tool: string; args: object;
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
- "Rule that fired" = first `rule_results` entry with `passed:false`.
- `data/attestation.json` = `src/signer/types.ts#Attestation`. `mock:true` ⇒ every UI shows a red **MOCK ATTESTATION** badge.
