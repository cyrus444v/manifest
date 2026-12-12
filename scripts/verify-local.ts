// Offline chain check of data/receipts.jsonl (hash, signature, links).
import { readEnvelopes, verifyChain } from "../src/receipts/receipts.ts";
const envs = readEnvelopes();
const res = verifyChain(envs);
for (const r of res) {
  const e = envs[r.index];
  console.log(`${r.ok ? "✅" : "❌"} #${r.index} ${e.receipt.decision.padEnd(7)} ${e.receipt.tool.padEnd(22)} ${r.checks.filter((c) => !c.ok).map((c) => c.name + (c.detail ? `(${c.detail})` : "")).join(", ")}`);
}
process.exit(res.every((r) => r.ok) ? 0 : 1);
