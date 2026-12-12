// npx tsx src/run.ts scene1 [scene2 ...] [--harness-off]
// All scenes run in ONE process so every receipt is signed by the same key
// (with SIGNER=tdx a new process means a new in-memory key).
import { makeContext, runScene } from "./pipeline.ts";
const scenes = process.argv.slice(2).filter((a) => a.startsWith("scene"));
const ctx = await makeContext();
for (const s of scenes.length ? scenes : ["scene1"]) {
  console.log(`\n=== ${s} ===`);
  await runScene(s, ctx, { harness: !process.argv.includes("--harness-off") });
}
