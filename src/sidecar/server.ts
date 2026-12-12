// Harness sidecar. Holds the signer, chain keys, IMAP credentials, master data
// and the rules. The only thing a connected process can do is submit a tool call.
// Start this as root only when a TDX quote is required: the quote is fetched
// during makeContext(), then privileges drop before the socket accepts work.
import "dotenv/config";
import { createServer, type Socket } from "node:net";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, unlinkSync, writeSync } from "node:fs";
import { createInterface } from "node:readline";
import { makeContext } from "../pipeline.ts";
import { createSession } from "./session.ts";
import { encode, parseRequest } from "./protocol.ts";

// dotenv may have reloaded this from .env. The agent is the only process that may see it.
delete process.env.ANTHROPIC_API_KEY;

if (process.env.HARNESS_MODE !== "split") {
  throw new Error("sidecar refuses to start unless HARNESS_MODE=split");
}

const socketPath = process.env.MANIFEST_SOCKET;
if (!socketPath) throw new Error("MANIFEST_SOCKET is required");
const socket: string = socketPath;

function dropToHarnessUser() {
  if (process.env.MANIFEST_DROP_PRIVS !== "1") return;
  if (typeof process.getuid !== "function" || process.getuid() !== 0) {
    throw new Error("MANIFEST_DROP_PRIVS=1 requires the sidecar to start as root");
  }
  const uid = Number(execFileSync("id", ["-u", "manifest-harness"], { encoding: "utf8" }).trim());
  const gid = Number(execFileSync("id", ["-g", "manifest-harness"], { encoding: "utf8" }).trim());
  if (!Number.isInteger(uid) || !Number.isInteger(gid)) throw new Error("manifest-harness uid/gid missing");
  // Drop root's extra groups. Keep the harness gid and, when set, the socket group
  // so this process can chgrp the socket after it is no longer root.
  const groups = [gid];
  if (process.env.MANIFEST_SOCKET_GROUP) {
    const line = execFileSync("getent", ["group", process.env.MANIFEST_SOCKET_GROUP], { encoding: "utf8" }).trim();
    const ipc = Number(line.split(":")[2]);
    if (!Number.isInteger(ipc)) throw new Error(`group ${process.env.MANIFEST_SOCKET_GROUP} has no gid`);
    groups.push(ipc);
  }
  const setgroups = process.setgroups;
  if (typeof setgroups !== "function" || typeof process.setgid !== "function" || typeof process.setuid !== "function") {
    throw new Error("privilege drop is not available on this platform");
  }
  setgroups(groups);
  process.setgid(gid);
  process.setuid(uid);
  if (process.getuid() === 0) throw new Error("privilege drop failed: still root");
  console.error(`[sidecar] dropped to manifest-harness uid=${uid} gid=${gid}`);
}

const harnessOn = process.env.SIDECAR_HARNESS !== "0";
const ctx = await makeContext();
dropToHarnessUser();

if (existsSync(socket)) unlinkSync(socket);
const server = createServer((sock: Socket) => {
  const session = createSession(ctx, { harness: harnessOn });
  const lines = createInterface({ input: sock });
  let queue = Promise.resolve();
  lines.on("line", (line) => {
    queue = queue.then(async () => {
      const req = parseRequest(line);
      if ("error" in req) {
        sock.write(encode({ content: JSON.stringify({ error: req.error }), is_error: true }));
        return;
      }
      try {
        const out = await session(req);
        sock.write(encode(out));
      } catch (e) {
        sock.write(encode({ content: JSON.stringify({ error: (e as Error).message }), is_error: true }));
      }
    });
  });
});

await new Promise<void>((resolve, reject) => {
  server.once("error", reject);
  server.listen(socket, () => {
    chmodSync(socket, process.env.MANIFEST_SOCKET_GROUP ? 0o660 : 0o600);
    if (process.env.MANIFEST_SOCKET_GROUP) {
      try {
        execFileSync("chgrp", [process.env.MANIFEST_SOCKET_GROUP, socket]);
      } catch (e) {
        console.error(`[sidecar] chgrp ${process.env.MANIFEST_SOCKET_GROUP} failed: ${(e as Error).message}`);
      }
    }
    resolve();
  });
});
writeSync(1, `ready ${socket}\n`);

function shutdown() {
  server.close();
  try { unlinkSync(socket); } catch { /* already gone */ }
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
