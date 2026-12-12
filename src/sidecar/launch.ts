// Starts the harness sidecar, then the agent, for HARNESS_MODE=split.
// The agent receives only the Anthropic key, the model name, and the socket path.
import { execFileSync, spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync, unlinkSync } from "node:fs";

if (process.env.HARNESS_MODE !== "split") {
  throw new Error("refusing to start: set HARNESS_MODE=split (npm run split)");
}

const scenes = process.argv.slice(2);
const socketPath = process.env.MANIFEST_SOCKET ?? join(tmpdir(), `manifest-${process.pid}.sock`);
if (existsSync(socketPath)) unlinkSync(socketPath);

const sidecarEnv: NodeJS.ProcessEnv = { ...process.env, HARNESS_MODE: "split", MANIFEST_SOCKET: socketPath };
delete sidecarEnv.ANTHROPIC_API_KEY;
if (scenes.includes("--harness-off")) sidecarEnv.SIDECAR_HARNESS = "0";

const node = process.execPath;
const sidecar = spawn(node, ["--import", "tsx", "src/sidecar/server.ts"], {
  env: sidecarEnv,
  stdio: ["ignore", "pipe", "inherit"],
});

let ready = "";
const readyWait = new Promise<void>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("sidecar did not become ready")), 60_000);
  sidecar.stdout!.on("data", (buf: Buffer) => {
    ready += buf.toString("utf8");
    process.stdout.write(buf);
    if (ready.includes("ready ")) {
      clearTimeout(timer);
      resolve();
    }
  });
  sidecar.once("exit", (code) => {
    clearTimeout(timer);
    reject(new Error(`sidecar exited before ready (${code})`));
  });
});

function stopSidecar() {
  if (!sidecar.killed) sidecar.kill("SIGTERM");
}

try {
  await readyWait;
  const agentEnv: NodeJS.ProcessEnv = {
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? "",
    ANTHROPIC_MODEL: process.env.ANTHROPIC_MODEL ?? "claude-opus-5-5",
    MANIFEST_SOCKET: socketPath,
  };
  const agentArgs = ["--import", "tsx", "src/agent/split-entry.ts", ...scenes.filter((a) => a !== "--harness-off")];
  if ((process.env.AGENT ?? "replay") === "live") agentArgs.push("--live");
  const uid = process.env.MANIFEST_AGENT_UID ? Number(process.env.MANIFEST_AGENT_UID) : undefined;
  let gid = process.env.MANIFEST_AGENT_GID ? Number(process.env.MANIFEST_AGENT_GID) : undefined;
  // spawn sets one gid. It does not apply supplementary groups, so the agent
  // must be started in the socket group or it cannot connect to a 0660 socket.
  if (uid !== undefined && process.env.MANIFEST_SOCKET_GROUP) {
    const line = execFileSync("getent", ["group", process.env.MANIFEST_SOCKET_GROUP], { encoding: "utf8" }).trim();
    const ipc = Number(line.split(":")[2]);
    if (!Number.isInteger(ipc)) throw new Error(`group ${process.env.MANIFEST_SOCKET_GROUP} has no gid`);
    gid = ipc;
  }
  const agent = spawn(node, agentArgs, { env: agentEnv, stdio: "inherit", uid, gid });
  const code = await new Promise<number>((resolve) => agent.once("exit", (c) => resolve(c ?? 1)));
  stopSidecar();
  process.exit(code);
} catch (e) {
  stopSidecar();
  console.error((e as Error).message);
  process.exit(1);
}
