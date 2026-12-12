// Intel DCAP verification of our TDX quote (closes "nobody checks Intel's signature").
// Checks, via Phala's open-source @phala/dcap-qvl (pure JS):
//   quote signature (attestation key) -> QE report signed by the PCK key -> PCK cert chain
//   up to Intel's SGX Root CA (+ CRLs) -> TCB status from Intel's signed TCB info / QE identity.
// Then compares MRTD and REPORT_DATA from the VERIFIED quote with data/attestation.json and
// recomputes the REPORT_DATA binding of our signer key.
//
//   node scripts/verify-dcap.mjs                 # fetch collateral from Intel PCS, write data/dcap*.json
//   node scripts/verify-dcap.mjs --offline       # re-run against saved data/dcap-collateral.json (no network)
//   node scripts/verify-dcap.mjs path/attestation.json
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import bs58 from "bs58";

const require = createRequire(import.meta.url);
const qvl = require("@phala/dcap-qvl");
const { version } = require("@phala/dcap-qvl/package.json");

const args = process.argv.slice(2);
const OFFLINE = args.includes("--offline");
const attPath = args.find((a) => !a.startsWith("--")) ?? "data/attestation.json";
const COLLATERAL = "data/dcap-collateral.json";
const OUT = "data/dcap.json";

const a = JSON.parse(readFileSync(attPath, "utf8"));
if (!a.quote_hex) {
  console.error("no quote_hex in attestation (mock run?)");
  process.exit(1);
}
const quote = Buffer.from(a.quote_hex, "hex");
const hex = (v) => (typeof v === "string" ? v.replace(/^0x/, "") : Buffer.from(v).toString("hex"));
const now = Math.floor(Date.now() / 1000);

const collateral = OFFLINE
  ? JSON.parse(readFileSync(COLLATERAL, "utf8"))
  : await qvl.getCollateralFromPcs(quote); // Intel PCS: https://api.trustedservices.intel.com
if (!OFFLINE) writeFileSync(COLLATERAL, JSON.stringify(collateral, null, 2));
const tcbInfo = JSON.parse(collateral.tcb_info);

let report = null, status = null, advisories = [], error = null;
try {
  const r = qvl.verify(quote, collateral, now);
  report = r.report?.data ?? r.report;
  status = r.status;
  advisories = r.advisory_ids ?? [];
} catch (e) {
  error = String(e?.message ?? e);
}
const verified = !error;

// negative control: a one-bit change in the signed TD report must be rejected
let tamperRejected = false;
try {
  const bad = Buffer.from(quote);
  bad[48 + 136] ^= 1; // first byte of MRTD inside the signed body
  qvl.verify(bad, collateral, now);
} catch {
  tamperRejected = true;
}

// our key binding, recomputed from the VERIFIED quote's REPORT_DATA (mirrors src/attestation.ts)
const mrtd = verified ? hex(report.mrTd) : null;
const reportData = verified ? hex(report.reportData) : null;
let bindingOk = false;
if (verified && a.slot_hash && a.nonce) {
  const signer = Buffer.from(bs58.decode(a.signer_pubkey));
  const slotHash = Buffer.from(a.slot_hash, "hex"), nonce = Buffer.from(a.nonce, "hex"), z = Buffer.alloc(32);
  const composite = createHash("sha256").update(Buffer.concat([signer, slotHash, z, z])).digest();
  const domain = Buffer.from("solana-confidential-compute/v1/report-data");
  const len = Buffer.alloc(4); len.writeUInt32LE(domain.length);
  const expected = createHash("sha512").update(Buffer.concat([len, domain, signer, composite, slotHash, z, z, nonce])).digest("hex");
  bindingOk = expected === reportData;
}

const out = {
  verified,
  tcb_status: status,
  advisory_ids: advisories,
  fmspc: tcbInfo.fmspc ?? null,
  // dcap-qvl verifies all of these in one call and throws on the first failure,
  // so each flag below is true only if the whole chain verified.
  pck_chain_ok: verified,
  quote_signature_ok: verified,
  qe_report_ok: verified,
  tamper_test_rejected: tamperRejected,
  mrtd,
  report_data: reportData,
  mrtd_matches_attestation: verified && mrtd === a.measurement,
  report_data_matches_attestation: verified && reportData === a.report_data,
  signer_pubkey: a.signer_pubkey,
  signer_bound_in_verified_quote: bindingOk,
  collateral_source: OFFLINE ? `${COLLATERAL} (saved)` : "Intel PCS https://api.trustedservices.intel.com",
  tcb_info_issue_date: tcbInfo.issueDate ?? null,
  tcb_info_next_update: tcbInfo.nextUpdate ?? null,
  tool: `@phala/dcap-qvl ${version} (github.com/Phala-Network/dcap-qvl)`,
  verified_at: new Date().toISOString(),
  ...(error ? { error } : {}),
};
writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");

const ok = (b) => (b ? "✅" : "❌");
console.log(`${ok(verified)} Intel DCAP: quote signature, QE report, PCK chain to Intel root, CRLs${error ? `  (${error})` : ""}`);
console.log(`   TCB status ${status ?? "n/a"}${advisories.length ? ` advisories ${advisories.join(",")}` : ""}  FMSPC ${out.fmspc}`);
console.log(`${ok(out.mrtd_matches_attestation)} MRTD from verified quote = attestation.json`);
console.log(`${ok(bindingOk)} REPORT_DATA in verified quote binds signer ${a.signer_pubkey}`);
console.log(`${ok(tamperRejected)} negative control: 1-bit change in the quote is rejected`);
console.log(`wrote ${OUT}${OFFLINE ? "" : ` and ${COLLATERAL}`}`);
process.exit(verified && bindingOk && tamperRejected ? 0 : 1);
