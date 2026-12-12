// npx tsx src/run.ts scene1 [--harness-off]
import { makeContext, runScene } from "./pipeline.ts";
const folder = process.argv.find((a) => a.startsWith("scene")) ?? "scene1";
const ctx = await makeContext();
await runScene(folder, ctx, { harness: !process.argv.includes("--harness-off") });
