// Claude tool-use loop. The model only REQUESTS tools; onToolCall (harness +
// receipts + solana) decides and executes. The model never sees keys.
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { SYSTEM, TOOLS } from "./tools.ts";
import type { ToolCall } from "../harness/harness.ts";

export type ToolOutcome = { content: string; is_error: boolean };
export type OnToolCall = (c: ToolCall) => Promise<ToolOutcome>;
export const MODEL = process.env.ANTHROPIC_MODEL ?? "claude-opus-5-5";

const recFile = (folder: string) => `fixtures/recorded/${folder}.json`;

export async function runAgent(folder: string, onToolCall: OnToolCall, log = console.log): Promise<string> {
  const mode = process.env.AGENT ?? "replay";
  if (mode === "replay") {
    if (existsSync(recFile(folder))) noteScene(folder, JSON.parse(readFileSync(recFile(folder), "utf8")).model);
    return replay(folder, onToolCall, log);
  }
  noteScene(folder, MODEL);

  const client = new Anthropic();
  const messages: Anthropic.MessageParam[] = [
    { role: "user", content: `Process the invoices in inbox folder "${folder}".` },
  ];
  const recorded: ToolCall[] = [];
  for (let turn = 0; turn < 12; turn++) {
    // server-side refusal fallback (beta) enabled by default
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
    for (const b of res.content) if (b.type === "text" && b.text.trim()) log(`  🤖 ${b.text.trim()}`);
    if (res.stop_reason !== "tool_use" || uses.length === 0) {
      const summary = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
      saveRecording(folder, recorded, summary);
      return summary;
    }
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const u of uses) {
      const call = { name: u.name, args: u.input as Record<string, unknown> };
      recorded.push(call);
      const out = await onToolCall(call);
      results.push({ type: "tool_result", tool_use_id: u.id, content: out.content, is_error: out.is_error });
    }
    messages.push({ role: "user", content: results });
  }
  saveRecording(folder, recorded);
  return "(turn limit)";
}

// data/scenes.json: inbox folder -> model that produced its tool calls, so the
// page can label live-model rows vs. the simulated compromised agent.
function noteScene(folder: string, model: string) {
  const f = "data/scenes.json";
  mkdirSync("data", { recursive: true });
  const m = existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {};
  m[folder] = String(model);
  writeFileSync(f, JSON.stringify(m, null, 2));
}

function saveRecording(folder: string, calls: ToolCall[], summary?: string) {
  mkdirSync("fixtures/recorded", { recursive: true });
  writeFileSync(recFile(folder) + ".live", JSON.stringify({ model: MODEL, recorded_at: new Date().toISOString(), calls, summary }, null, 2));
}

async function replay(folder: string, onToolCall: OnToolCall, log: (s: string) => void) {
  const f = recFile(folder);
  if (!existsSync(f)) throw new Error(`no recording ${f}`);
  const rec = JSON.parse(readFileSync(f, "utf8"));
  log(`  (replaying recorded model tool calls: ${f}, model=${rec.model})`);
  for (const c of rec.calls as ToolCall[]) await onToolCall(c);
  return rec.summary ?? "(replay done)";
}
