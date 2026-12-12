// Treasury-owner controls for RISK_TIERS=1 runs (same machine as the harness):
//   npx tsx scripts/cancel.ts INV-NL-2041   cancel one payment still in its window
//   npx tsx scripts/cancel.ts --kill        kill switch: block every payment
//   npx tsx scripts/cancel.ts --unkill      lift the kill switch
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { KILL_FILE, cancelFile } from "../src/harness/risk.ts";
const a = process.argv[2];
if (!a) { console.error("usage: cancel.ts <invoice_id> | --kill | --unkill"); process.exit(1); }
mkdirSync("data/cancel", { recursive: true });
if (a === "--kill") { writeFileSync(KILL_FILE, new Date().toISOString() + "\n"); console.log("kill switch ON: every payment will be BLOCKED"); }
else if (a === "--unkill") { rmSync(KILL_FILE, { force: true }); console.log("kill switch OFF"); }
else { writeFileSync(cancelFile(a), new Date().toISOString() + "\n"); console.log(`cancel requested for ${a}`); }
