// Replay the same scenes in single-process mode and HARNESS_MODE=split.
// Timestamps, ids, hashes and signatures differ. Decisions and tools must not.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { Envelope } from "../src/receipts/receipts.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scenes = ["scene1", "scene2", "scene2_compromised", "scene3", "scene4"];

function comparable(envs: Envelope[]) {
  return envs.map((e) => ({
    decision: e.receipt.decision,
    tool: e.receipt.tool,
    args: e.receipt.args,
    rule_results: e.receipt.rule_results,
    invoice_id: e.receipt.invoice_id,
    carrier_id: e.receipt.carrier_id,
    payment: e.receipt.payment,
    attestation_mock: e.attestation_mock,
  }));
}

function run(args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<{ code: number; out: string; stdout: string }>((resolve) => {
    const child = spawn(process.execPath, args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (b) => { stdout += b.toString("utf8"); });
    child.stderr.on("data", (b) => { stderr += b.toString("utf8"); });
    child.on("exit", (code) => resolve({ code: code ?? 1, stdout, out: stdout + stderr }));
  });
}

test("split replay matches single-process decisions", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "manifest-split-"));
  const keyFile = path.join(dir, "mock-signer.json");
  const base: NodeJS.ProcessEnv = {
    ...process.env,
    CHAIN: "off",
    SIGNER: "mock",
    AGENT: "replay",
    INBOX_SOURCE: "",
    PAY_MODE: "",
    RISK_TIERS: "",
    REQUIRE_DKIM: "",
    MOCK_SIGNER_KEY: keyFile,
    HARNESS_MODE: "",
  };
  delete base.ANTHROPIC_API_KEY;
  try {
    const singleFile = path.join(dir, "single.jsonl");
    const single = await run(["--import", "tsx", "src/run.ts", ...scenes], { ...base, RECEIPTS_FILE: singleFile });
    assert.equal(single.code, 0, single.out);
    const splitFile = path.join(dir, "split.jsonl");
    const split = await run(["--import", "tsx", "src/sidecar/launch.ts", ...scenes], {
      ...base,
      HARNESS_MODE: "split",
      RECEIPTS_FILE: splitFile,
    });
    assert.equal(split.code, 0, split.out);
    const a = comparable(JSON.parse(`[${(await readFile(singleFile, "utf8")).trim().split("\n").join(",")}]`) as Envelope[]);
    const b = comparable(JSON.parse(`[${(await readFile(splitFile, "utf8")).trim().split("\n").join(",")}]`) as Envelope[]);
    assert.deepEqual(b, a);
    assert.ok(a.length > 0);
    assert.ok(a.some((r) => r.decision === "BLOCKED"));
    assert.ok(a.some((r) => r.decision === "ALLOWED" && r.tool === "pay"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("split agent process env has no key material", async () => {
  const entry = await readFile(path.join(root, "src/agent/split-entry.ts"), "utf8");
  assert.equal(entry.includes("dotenv"), false);
  assert.equal(entry.includes(".keys/"), false);
  assert.equal(/['"]\.env['"]/.test(entry), false);
  const probe = await run(["--import", "tsx", "src/agent/split-entry.ts", "--probe-env"], {
    ANTHROPIC_API_KEY: "not-a-real-key",
    ANTHROPIC_MODEL: "claude-opus-5-5",
    MANIFEST_SOCKET: path.join(tmpdir(), "manifest-probe.sock"),
  });
  assert.equal(probe.code, 0, probe.out);
  assert.equal(probe.stdout.includes("not-a-real-key"), false);
  const names = probe.stdout.trim().split("\n").filter(Boolean);
  for (const required of ["ANTHROPIC_API_KEY", "ANTHROPIC_MODEL", "MANIFEST_SOCKET"]) {
    assert.ok(names.includes(required), required);
  }
  // macOS injects __CF_USER_TEXT_ENCODING. Anything else must not be key material
  // or a parent-environment leak (HOME would expose key files on disk).
  const allowed = new Set(["ANTHROPIC_API_KEY", "ANTHROPIC_MODEL", "MANIFEST_SOCKET", "__CF_USER_TEXT_ENCODING"]);
  const sensitive = /key|secret|token|pass|imap|rpc|payer|wallet|mnemonic|seed|private|solana|treasury/i;
  for (const name of names) {
    if (allowed.has(name)) continue;
    assert.equal(sensitive.test(name), false, name);
    assert.equal(["PATH", "HOME", "USER", "PWD", "NODE_OPTIONS", "SHELL"].includes(name), false, name);
  }
});
