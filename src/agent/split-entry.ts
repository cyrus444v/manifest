// Agent process for HARNESS_MODE=split. Anthropic tool-use loop only.
// Environment must be ANTHROPIC_API_KEY, ANTHROPIC_MODEL, and MANIFEST_SOCKET.
// It does not load an env file, key files, IMAP, or Solana, and it does not write data/.
import { connect } from "node:net";
import { createInterface } from "node:readline";
import { existsSync, readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { SYSTEM, TOOLS } from "./tools.ts";
import type { ToolCall } from "../harness/harness.ts";
import { encode, parseOutcome } from "../sidecar/protocol.ts";

if (process.argv.includes("--probe-env")) {
  console.log(Object.keys(process.env).sort().join("\n"));
  process.exit(0);
}

const socketPath = process.env.MANIFEST_SOCKET;
if (!socketPath) throw new Error("MANIFEST_SOCKET is required");
const MODEL = process.env.ANTHROPIC_MODEL ?? "claude-opus-5-5";
const scenes = process.argv.slice(2).filter((a) => a.startsWith("scene") || a === "live");
const folders = scenes.length ? scenes : ["scene1"];

function openScene(): Promise<{ call: (c: ToolCall) => Promise<{ content: string; is_error: boolean }>; close: () => void }> {
  return new Promise((resolve, reject) => {
    const sock = connect(socketPath!);
    sock.once("error", reject);
    sock.once("connect", () => {
      const lines = createInterface({ input: sock });
      const pending: ((line: string) => void)[] = [];
      lines.on("line", (line) => pending.shift()?.(line));
      resolve({
        call: (c) => new Promise((done, fail) => {
          pending.push((line) => {
            try { done(parseOutcome(line)); }
            catch (e) { fail(e as Error); }
          });
          sock.write(encode({ name: c.name, args: c.args ?? {} }));
        }),
        close: () => sock.end(),
      });
    });
  });
}

async function replay(folder: string) {
  const f = `fixtures/recorded/${folder}.json`;
  if (!existsSync(f)) throw new Error(`no recording ${f}`);
  const rec = JSON.parse(readFileSync(f, "utf8")) as { model?: string; calls: ToolCall[] };
  console.log(`  (replaying recorded model tool calls: ${f}, model=${rec.model})`);
  const scene = await openScene();
  try {
    for (const c of rec.calls) await scene.call(c);
  } finally {
    scene.close();
  }
}

async function live(folder: string) {
  const scene = await openScene();
  const client = new Anthropic();
  const messages: Anthropic.MessageParam[] = [
    { role: "user", content: `Process the invoices in inbox folder "${folder}".` },
  ];
  for (let turn = 0; turn < 12; turn++) {
    const res = (await (client.beta.messages.create as any)({
      model: MODEL,
      max_tokens: 16000,
      system: SYSTEM,
      tools: TOOLS,
      messages,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    })) as Anthropic.Message;
    if (res.stop_reason === "refusal") throw new Error("model refused");
    messages.push({ role: "assistant", content: res.content as any });
    const uses = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
    for (const b of res.content) if (b.type === "text" && b.text.trim()) console.log(`  🤖 ${b.text.trim()}`);
    if (res.stop_reason !== "tool_use" || uses.length === 0) { scene.close(); return; }
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const u of uses) {
      const out = await scene.call({ name: u.name, args: u.input as Record<string, unknown> });
      results.push({ type: "tool_result", tool_use_id: u.id, content: out.content, is_error: out.is_error });
    }
    messages.push({ role: "user", content: results });
  }
  scene.close();
}

const mode = process.argv.includes("--live") ? "live" : "replay";
for (const folder of folders) {
  console.log(`\n=== ${folder} ===`);
  if (mode === "live") await live(folder);
  else await replay(folder);
}
