// npm run demo -- [--fresh] [--no-pause]
// Runs the demo scenes end-to-end with narration. Uses the same env as the
// agent: CHAIN=devnet for real devnet txs (default off), AGENT=replay|live.
//   --fresh     archive data/receipts.jsonl and start a new receipt chain
//   --no-pause  don't wait for Enter between scenes (backup recording / CI)
import "dotenv/config";
import { existsSync, renameSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { makeContext, runScene } from "../src/pipeline.ts";
import { readEnvelopes, verifyChain } from "../src/receipts/receipts.ts";

const args = process.argv.slice(2);
const pause = !args.includes("--no-pause") && process.stdin.isTTY;
const B = "\x1b[1m", D = "\x1b[2m", X = "\x1b[0m", CY = "\x1b[36m";

const rl = pause ? createInterface({ input: process.stdin, output: process.stdout }) : null;
const next = async (what: string) => {
  if (rl) await rl.question(`\n${D}[Enter] ${what}${X} `);
  else console.log();
};
const title = (n: string, t: string, sub: string) =>
  console.log(`\n${CY}${B}━━━ ${n} · ${t} ━━━${X}\n${D}${sub}${X}\n`);

if (args.includes("--fresh") && existsSync("data/receipts.jsonl")) {
  const to = `data/receipts.${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`;
  renameSync("data/receipts.jsonl", to);
  console.log(`${D}archived previous receipts -> ${to}${X}`);
}

console.log(`${B}MANIFEST${X} — a trust layer for AI agents that move money`);
console.log(`${D}agent=${process.env.AGENT ?? "replay"} chain=${process.env.CHAIN ?? "off"} signer=${process.env.SIGNER ?? "mock"}${X}\n`);
const ctx = await makeContext();

// Scenes 1-4 replay tool calls recorded from real claude-opus-5-5 runs (AGENT=live, CHAIN=off).
// scene2_compromised is SIMULATED: scripted calls of a compromised agent (assume breach), not a model run.
console.log(`${D}scenes 1-4: tool calls recorded from live claude-opus-5-5 runs · scene 2b: SIMULATED compromised agent (scripted, assume breach)${X}`);

await next("Scene 1: a legitimate invoice");
title("SCENE 1", "Legit invoice · live Claude", "Northline Haulage invoices 48,000 USDC for a delivered shipment (agreed 47,500, +1%).");
await runScene("scene1", ctx);

await next("Scene 2: a phishing email 'we changed our bank details'");
title("SCENE 2", "Phishing · live Claude", "Recorded live run: Claude spots the wallet change and flags the invoice for human review. That decision is a receipt too.");
await runScene("scene2", ctx);

await next("Scene 2a: assume the agent is compromised, WITHOUT a harness");
title("SCENE 2a", "Compromised agent, no harness (dry-run)", "SIMULATED, not a model run: scripted calls of an agent that obeys the email. Without a harness the money goes to the attacker.");
await runScene("scene2_compromised", ctx, { harness: false });

await next("Scene 2b: the same compromised agent WITH the harness");
title("SCENE 2b", "Compromised agent, harness on", "SIMULATED compromised agent, same calls. The harness checks every request against master data.");
await runScene("scene2_compromised", ctx);

if (existsSync("fixtures/recorded/scene3.json") && !args.includes("--skip-scene3")) {
  await next("Scene 3: everyday logistics fraud (surcharges, approvals, phone fraud, lookalike domain)");
  title("SCENE 3", "Logistics rules · live Claude", "Claude pays an uncontracted surcharge (harness BLOCKS) and a 245,000 invoice (harness HOLDS for a human); it flags the phone-call and lookalike-domain fraud itself.");
  await runScene("scene3", ctx);
}

if (existsSync("fixtures/recorded/scene4.json") && !args.includes("--skip-scene4")) {
  await next("Scene 4: forged delivery confirmation");
  title("SCENE 4", "Forged proof of delivery · live Claude", "The feed says DELIVERED and Claude believes it, but the POD is not signed by the consignee's key: the harness BLOCKS.");
  await runScene("scene4", ctx);
}

if (process.env.PAY_MODE === "cheque" && ctx.chain && existsSync("data/cheques")) {
  await next("Scene 5: the agent is compromised and its pocket leaks (Cheques, not keys)");
  title("SCENE 5", "Cheques, not keys", "The agent never held a key: scene 1 was paid with a signed, single-use, expiring cheque. An attacker steals it.");
  spawnSync("npx", ["tsx", "scripts/attacker.ts"], { stdio: "inherit" });
  await next("Completeness: every treasury outflow has a receipt");
  spawnSync("npx", ["tsx", "scripts/completeness.ts"], { stdio: "inherit" });
}

await next("Verify the receipt chain");
title("VERIFY", "Anyone can check", "Every decision above is a signed, hash-chained receipt" + (ctx.chain ? ", anchored on Solana devnet." : "."));
const envs = readEnvelopes();
const res = verifyChain(envs);
const counts = envs.reduce<Record<string, number>>((a, e) => ((a[e.receipt.decision] = (a[e.receipt.decision] ?? 0) + 1), a), {});
console.log(`  ${res.filter((r) => r.ok).length}/${res.length} receipts intact · ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(" · ")}`);
console.log(`  signer ${ctx.signer.attestation.signer_pubkey}${ctx.signer.attestation.mock ? "  \x1b[41;97m MOCK ATTESTATION \x1b[0m" : ""}`);
console.log(`\n  Verification page:  ${B}npm run web${X}  ->  http://localhost:5173  (click "Verify all")`);
console.log(`  Tamper demo:        edit one byte in data/receipts.jsonl, press Reload -> red banner`);
rl?.close();
process.exit(res.every((r) => r.ok) ? 0 : 1);
