// One operation on the harness socket: a tool call in, a tool result out.
// One JSON object per line. Nothing else is a valid request.
import type { ToolOutcome } from "../agent/agent.ts";

export type ToolRequest = { name: string; args: Record<string, unknown> };

export function encode(msg: unknown): string {
  return JSON.stringify(msg) + "\n";
}

export function parseRequest(line: string): ToolRequest | { error: string } {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { error: "request is not JSON" };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { error: "request must be an object" };
  const name = (value as { name?: unknown }).name;
  const args = (value as { args?: unknown }).args;
  if (typeof name !== "string" || !name) return { error: "request needs a tool name" };
  if (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args))) return { error: "args must be an object" };
  return { name, args: (args as Record<string, unknown>) ?? {} };
}

export function parseOutcome(line: string): ToolOutcome {
  const value = JSON.parse(line) as Partial<ToolOutcome>;
  if (typeof value.content !== "string" || typeof value.is_error !== "boolean") throw new Error("sidecar reply is not a tool result");
  return { content: value.content, is_error: value.is_error };
}
