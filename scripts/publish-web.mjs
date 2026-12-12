// npm run publish:web — rebuild the static verification page from the current
// data/ and deploy it. Only data/receipts.jsonl + data/attestation.json are
// bundled; the build is rejected if anything else ends up in web/dist.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DIST = path.join(ROOT, "web/dist");
const DATA_FILES = ["receipts.jsonl", "attestation.json"];
// optional public config (T13 program addresses) + generated flow info (T14); never key material
const OPTIONAL_FILES = ["program.json", "scenes.json"];
// T17: Intel DCAP verification result + its collateral (public Intel certs/CRLs/TCB info), shipped as-is if present.
// T23: + the devnet DCAP anchor record and the carrier bond ledger (public tx ids and addresses, no keys).
const DCAP_FILES = ["dcap.json", "dcap-collateral.json", "dcap-anchor.json", "bonds.json"];
const GENERATED_FILES = ["flow.json"];
const die = (m) => { console.error(`publish:web: ${m}`); process.exit(1); };

// 1. stage exactly the two data files (validated)
const stage = mkdtempSync(path.join(tmpdir(), "manifest-web-"));
for (const f of DATA_FILES) {
  const src = path.join(ROOT, "data", f);
  if (!existsSync(src)) die(`missing data/${f}: run the agent scenes first`);
  const text = readFileSync(src, "utf8");
  try {
    if (f.endsWith(".jsonl")) text.split("\n").filter(Boolean).forEach((l) => JSON.parse(l));
    else JSON.parse(text);
  } catch { die(`data/${f} is not valid JSON (tampered demo copy?); regenerate before publishing`); }
  cpSync(src, path.join(stage, f));
}

for (const f of OPTIONAL_FILES) {
  const src = path.join(ROOT, "data", f);
  if (!existsSync(src)) continue;
  let j;
  try { j = JSON.parse(readFileSync(src, "utf8")); } catch { die(`data/${f} is not valid JSON`); }
  if (typeof j !== "object" || Array.isArray(j) || Object.values(j).some((v) => typeof v === "object" && v !== null)) die(`data/${f} must be a flat object of public addresses/numbers`);
  cpSync(src, path.join(stage, f));
}
for (const f of DCAP_FILES) {
  const src = path.join(ROOT, "data", f);
  if (!existsSync(src)) continue;
  try { JSON.parse(readFileSync(src, "utf8")); } catch { die(`data/${f} is not valid JSON`); }
  cpSync(src, path.join(stage, f));
}
const chequeDir = path.join(ROOT, "data/cheques");
const cheques = existsSync(chequeDir) ? readdirSync(chequeDir).filter((n) => n.endsWith(".json")).length : 0;
writeFileSync(path.join(stage, "flow.json"), JSON.stringify({ pay_mode: cheques ? "cheque" : "direct", cheques }) + "\n");

// 2. build
execFileSync("npx", ["vite", "build", "web"], { cwd: ROOT, stdio: "inherit", env: { ...process.env, WEB_PUBLIC_DIR: stage } });
rmSync(stage, { recursive: true, force: true });

// 3. allowlist the output
const files = [];
const walk = (d) => readdirSync(d).forEach((n) => { const p = path.join(d, n); statSync(p).isDirectory() ? walk(p) : files.push(path.relative(DIST, p)); });
walk(DIST);
const allowed = (f) => f === "index.html" || DATA_FILES.includes(f) || OPTIONAL_FILES.includes(f) || DCAP_FILES.includes(f) || GENERATED_FILES.includes(f) || /^assets\/[\w.-]+\.(js|css)$/.test(f);
const bad = files.filter((f) => !allowed(f));
if (bad.length) die(`unexpected files in web/dist: ${bad.join(", ")}`);

// 4. no secret material: no .env value and no key file content may appear in the bundle (values are never printed)
const secrets = [];
const envFile = path.join(ROOT, ".env");
if (existsSync(envFile))
  for (const l of readFileSync(envFile, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*["']?(.*?)["']?\s*$/.exec(l);
    if (m && m[1] !== "USDC_MINT" && m[2].length >= 16) secrets.push([`.env:${m[1]}`, m[2]]);
  }
const keysDir = path.join(ROOT, ".keys");
if (existsSync(keysDir))
  for (const n of readdirSync(keysDir)) {
    const raw = readFileSync(path.join(keysDir, n), "utf8").replace(/\s/g, "");
    if (raw.length >= 32) secrets.push([`.keys/${n}`, raw.slice(1, 40)]); // inner slice of the key array/string
  }
for (const f of files) {
  const body = readFileSync(path.join(DIST, f), "utf8");
  for (const [name, val] of secrets) if (body.includes(val)) die(`secret from ${name} found in web/dist/${f}; aborting`);
  // PEM keys or 64-byte number arrays (Solana/nacl keypair files) anywhere; base58 64-byte secrets in code.
  // (signatures in receipts.jsonl are base58 too, so that last check skips the data files)
  if (/PRIVATE KEY/.test(body) || (!DCAP_FILES.includes(f) && /\[\s*\d{1,3}(\s*,\s*\d{1,3}){63}\s*\]/.test(body))) die(`key-like content in web/dist/${f}; aborting`);
  if (!DATA_FILES.includes(f) && !DCAP_FILES.includes(f) && /["'`][1-9A-HJ-NP-Za-km-z]{86,88}["'`]/.test(body)) die(`base58 secret-length string in web/dist/${f}; aborting`);
}
console.log(`publish:web: web/dist OK (${files.length} files, checked against ${secrets.length} secret values):`);
for (const f of files.sort()) console.log(`  ${f}  ${statSync(path.join(DIST, f)).size} B`);

// 5. deploy
if (process.argv.includes("--build-only")) process.exit(0);
// Target: Hetzner host behind demo3.ai-vance.de. Caddy proxies demo3 -> container manifest-web
// (nginx:alpine, serves /var/www/manifest-demo3 read-only). Needs your SSH access to that host.
const TARGET = process.env.PUBLISH_WEB_TARGET ?? "root@46.224.24.118:/var/www/manifest-demo3/";
console.log(`publish:web: uploading to ${TARGET}`);
try {
  execFileSync("rsync", ["-rz", "--delete", "--chmod=Du=rwx,Dgo=rx,Fu=rw,Fgo=r", "-e", "ssh -o BatchMode=yes", `${DIST}/`, TARGET], { stdio: "inherit" });
} catch { die("upload failed (no SSH access to the host?)"); }
console.log("publish:web: live at https://demo3.ai-vance.de");
