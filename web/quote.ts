// "Verify hardware quote »": every check runs in the visitor's browser.
// Green only for what was actually recomputed or fetched; missing inputs are grey.
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import bs58 from "bs58";
import { rpc } from "./chain.ts";

export type QuoteStatus = "ok" | "fail" | "skip" | "pending";
export type QuoteCheck = { name: string; status: QuoteStatus; detail: string };
export type QuoteAttestation = {
  signer_pubkey: string; verifier_program: string; measurement: string | null;
  quote_hex?: string; report_data?: string; slot_hash?: string; nonce?: string; challenge_tx?: string | null; challenge?: string | null;
};
type Dcap = {
  verified?: unknown; tcb_status?: unknown; pck_chain_ok?: unknown; quote_signature_ok?: unknown;
  qe_report_ok?: unknown; tool?: unknown; mrtd?: unknown; report_data?: unknown;
};

const DOMAIN = "solana-confidential-compute/v1/report-data";
const cat = (...xs: Uint8Array[]) => {
  const o = new Uint8Array(xs.reduce((n, x) => n + x.length, 0));
  let i = 0;
  for (const x of xs) { o.set(x, i); i += x.length; }
  return o;
};
const short = (s: string, n = 8) => (s.length > 2 * n + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : s);
const norm = (h: unknown) => String(h ?? "").toLowerCase().replace(/^0x/, "");

/** Mirrors src/attestation.ts expectedReportData (gpu_rim = model = 0^32 for a CPU-only workload):
 *  SHA-512(u32le(len(domain)) || domain || signer || SHA-256(signer||slot_hash||0^32||0^32) || slot_hash || 0^32 || 0^32 || nonce) */
export function expectedReportData(signerB58: string, slotHashHex: string, nonceHex: string): string {
  const signer = bs58.decode(signerB58), slot = hexToBytes(slotHashHex), nonce = hexToBytes(nonceHex), z = new Uint8Array(32);
  const domain = utf8ToBytes(DOMAIN);
  const len = new Uint8Array([domain.length & 0xff, (domain.length >> 8) & 0xff, 0, 0]);
  return bytesToHex(sha512(cat(len, domain, signer, sha256(cat(signer, slot, z, z)), slot, z, z, nonce)));
}

/** Version-aware TD report body offset (like reportDataFromQuote, which assumes v4):
 *  v4: 48-byte header then body; v5: header + u16 body type + u32 body size = 54.
 *  Body: MRTD @136..184, REPORTDATA @520..584. */
export function parseQuote(hex: string): { version: number; bytes: number; mrtd: string; reportData: string } | { error: string } {
  let q: Uint8Array;
  try { q = hexToBytes(hex); } catch { return { error: "quote_hex is not valid hex" }; }
  if (q.length < 2) return { error: "quote is empty" };
  const version = q[0] | (q[1] << 8);
  const body = version === 4 ? 48 : version === 5 ? 54 : -1;
  if (body < 0) return { error: `unsupported quote version ${version}` };
  if (q.length < body + 584) return { error: `quote too short (${q.length} bytes) for a v${version} TD report` };
  return { version, bytes: q.length, mrtd: bytesToHex(q.subarray(body + 136, body + 184)), reportData: bytesToHex(q.subarray(body + 520, body + 584)) };
}

export async function verifyQuote(a: QuoteAttestation, rpcUrl: string): Promise<QuoteCheck[]> {
  const out: QuoteCheck[] = [];

  // (1) REPORT_DATA recomputed from signer + on-chain challenge
  let expected: string | null = null;
  if (!a.slot_hash || !a.nonce) out.push({ name: "REPORT_DATA binding", status: "skip", detail: "attestation has no slot_hash/nonce: nothing to recompute" });
  else {
    try {
      expected = expectedReportData(a.signer_pubkey, a.slot_hash, a.nonce);
      const stored = norm(a.report_data);
      out.push(!stored
        ? { name: "REPORT_DATA binding", status: "skip", detail: `recomputed ${short(expected)}, but attestation.json has no report_data to compare` }
        : stored === expected
          ? { name: "REPORT_DATA binding", status: "ok", detail: `SHA-512(domain, signer ${short(a.signer_pubkey, 6)}, slot_hash, nonce) = ${short(expected)} = attestation.report_data` }
          : { name: "REPORT_DATA binding", status: "fail", detail: `recomputed ${short(expected)} ≠ attestation.report_data ${short(stored)}` });
    } catch (e) {
      out.push({ name: "REPORT_DATA binding", status: "fail", detail: `cannot recompute: ${(e as Error).message}` });
    }
  }

  // (2) fields extracted from the raw quote bytes
  let fromQuote: { mrtd: string; reportData: string } | null = null;
  if (!a.quote_hex) out.push({ name: "quote fields", status: "skip", detail: "no quote_hex in attestation.json" });
  else {
    const p = parseQuote(a.quote_hex);
    if ("error" in p) out.push({ name: "quote fields", status: "fail", detail: p.error });
    else {
      fromQuote = p;
      const rdRef = expected ?? norm(a.report_data);
      const rdOk = !!rdRef && p.reportData === rdRef;
      const m = norm(a.measurement);
      const mOk = !!m && p.mrtd === m;
      const parts = [
        rdRef ? `REPORT_DATA ${rdOk ? "=" : "≠"} ${expected ? "recomputed" : "stored"} value` : "REPORT_DATA: nothing to compare",
        m ? `MRTD ${short(p.mrtd)} ${mOk ? "=" : "≠"} attestation.measurement` : `MRTD ${short(p.mrtd)} (no measurement to compare)`,
      ];
      const status: QuoteStatus = (rdRef && !rdOk) || (m && !mOk) ? "fail" : rdOk || mOk ? "ok" : "skip";
      out.push({ name: "quote fields", status, detail: `${p.bytes}-byte v${p.version} quote: ${parts.join("; ")}` });
    }
  }

  // (3) challenge tx exists on devnet and called the verifier program
  if (!a.challenge_tx) out.push({ name: "challenge tx", status: "skip", detail: "no challenge_tx (offline run)" });
  else {
    try {
      const t = await rpc(rpcUrl, "getTransaction", [a.challenge_tx, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }]);
      if (!t) out.push({ name: "challenge tx", status: "fail", detail: `${short(a.challenge_tx)} not found on devnet` });
      else {
        const ixs: any[] = [...(t.transaction?.message?.instructions ?? []), ...(t.meta?.innerInstructions ?? []).flatMap((i: any) => i.instructions ?? [])];
        const called = ixs.some((ix) => ix.programId === a.verifier_program);
        out.push(t.meta?.err
          ? { name: "challenge tx", status: "fail", detail: `${short(a.challenge_tx)} failed on-chain` }
          : called
            ? { name: "challenge tx", status: "ok", detail: `${short(a.challenge_tx)} confirmed in slot ${t.slot}, calls verifier ${short(a.verifier_program, 6)}` }
            : { name: "challenge tx", status: "fail", detail: `${short(a.challenge_tx)} does not call verifier ${short(a.verifier_program, 6)}` });
      }
    } catch (e) {
      out.push({ name: "challenge tx", status: "skip", detail: `could not reach devnet RPC (${(e as Error).message}); retry` });
    }
  }

  // (3b) the challenge ACCOUNT still exists, is owned by the Solana CC verifier, and holds our slot_hash + nonce
  if (a.challenge) out.push(await challengeAccountCheck(a, rpcUrl));

  // (4) Intel DCAP result produced off-chain (data/dcap.json), cross-checked against the quote
  out.push(await dcapCheck(fromQuote));

  // (4b) the same quote, verified in this browser against the published Intel collateral
  out.push(await browserDcapCheck(a.quote_hex));

  // (5) the exact dcap.json bytes were anchored on devnet (data/dcap-anchor.json -> memo with sha256)
  out.push(await dcapAnchorCheck(a, rpcUrl));
  return out;
}

// ChallengeAccount (borsh): disc 8 | source 1 | challenge_slot 8 | slot_hash 32 | nonce 32 | expires_slot 8 | bump 1
async function challengeAccountCheck(a: QuoteAttestation, rpcUrl: string): Promise<QuoteCheck> {
  const name = "Solana CC challenge account";
  try {
    const r = await rpc(rpcUrl, "getAccountInfo", [a.challenge, { encoding: "base64", commitment: "confirmed" }]);
    if (!r?.value) return { name, status: "fail", detail: `${short(String(a.challenge))} not found on devnet` };
    const data = Uint8Array.from(atob(r.value.data[0]), (c) => c.charCodeAt(0));
    const owner = r.value.owner as string;
    const slotHash = bytesToHex(data.subarray(17, 49)), nonce = bytesToHex(data.subarray(49, 81));
    const ok = owner === a.verifier_program && data[8] === 5 && slotHash === norm(a.slot_hash) && nonce === norm(a.nonce);
    return {
      name, status: ok ? "ok" : "fail",
      detail: `${short(String(a.challenge))} owned by ${owner === a.verifier_program ? "the Solana CC verifier" : `${short(owner)} (NOT the verifier)`}, source ${data[8]} (Intel TDX), slot_hash ${slotHash === norm(a.slot_hash) ? "=" : "≠"} attestation, nonce ${nonce === norm(a.nonce) ? "=" : "≠"} attestation. Key registration (AttestedSignerAccount) pending: devnet verifier has no TDX policy`,
    };
  } catch (e) {
    return { name, status: "skip", detail: `could not reach devnet RPC (${(e as Error).message}); retry` };
  }
}

async function dcapAnchorCheck(a: QuoteAttestation, rpcUrl: string): Promise<QuoteCheck> {
  const name = "DCAP result anchored on Solana";
  const anchor = (await fetchJson("/dcap-anchor.json")) as { tx?: string; memo?: string } | null;
  if (!anchor?.tx) return { name, status: "pending", detail: "This exact dcap.json isn't anchored; the same check (same quote and challenge) is anchored on devnet: https://explorer.solana.com/tx/59BmfNoHNM8yoVa1dL1Mz943MusDsnrY6mpskqkbm6LLE3gqx4zpELRZeCuLP7KDh4rNNA91BidNKxaybippeqXg?cluster=devnet" };
  let text = "";
  try { const r = await fetch("/dcap.json", { cache: "no-store" }); text = r.ok ? await r.text() : ""; } catch { /* empty */ }
  if (!text || text.trimStart().startsWith("<")) return { name, status: "fail", detail: "dcap-anchor.json present but dcap.json missing" };
  const sha = bytesToHex(sha256(utf8ToBytes(text)));
  try {
    const t = await rpc(rpcUrl, "getTransaction", [anchor.tx, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }]);
    if (!t) return { name, status: "fail", detail: `${short(anchor.tx)} not found on devnet` };
    const memos: string[] = (t.transaction?.message?.instructions ?? []).filter((ix: any) => ix.program === "spl-memo").map((ix: any) => String(ix.parsed));
    const m = memos.find((x) => x.startsWith("manifest:dcap:v1:")) ?? "";
    const [, , , h, tcb, signer, challenge] = m.split(":");
    const ok = h === sha && signer === a.signer_pubkey && (!a.challenge || challenge === a.challenge);
    return {
      name, status: ok ? "ok" : "fail",
      detail: ok
        ? `tx ${short(anchor.tx)} (slot ${t.slot}) memo = sha256(dcap.json) ${short(sha)}, TCB ${tcb}, signer + challenge match: the published DCAP result can't be swapped`
        : `memo ${m ? `hash ${short(h ?? "")} / signer ${short(signer ?? "")}` : "missing"} does not match dcap.json ${short(sha)} / signer ${short(a.signer_pubkey)}`,
    };
  } catch (e) {
    return { name, status: "skip", detail: `could not reach devnet RPC (${(e as Error).message}); retry` };
  }
}

async function fetchJson(path: string): Promise<unknown | null> {
  try {
    const r = await fetch(path, { cache: "no-store" });
    if (!r.ok) return null;
    return await r.json(); // Vite answers a missing file with index.html: json() throws -> null
  } catch { return null; }
}

async function dcapCheck(fromQuote: { mrtd: string; reportData: string } | null): Promise<QuoteCheck> {
  const d = (await fetchJson("/dcap.json")) as Dcap | null;
  if (!d || typeof d !== "object") return { name: "Intel signature check", status: "pending", detail: "pending: no Intel DCAP result published (data/dcap.json)" };
  const hasCollateral = (await fetchJson("/dcap-collateral.json")) !== null;
  const flags = { verified: d.verified, pck_chain_ok: d.pck_chain_ok, quote_signature_ok: d.quote_signature_ok, qe_report_ok: d.qe_report_ok };
  const flagText = Object.entries(flags).map(([k, v]) => `${k}=${v === true ? "true" : v === false ? "false" : "missing"}`).join(", ");
  const tool = typeof d.tool === "string" && d.tool ? d.tool : "unknown tool";
  const head = `verified off-chain with ${tool}${hasCollateral ? "; collateral published for the in-browser check" : " (no collateral file published)"}; tcb_status=${String(d.tcb_status ?? "missing")}; ${flagText}`;
  if (!fromQuote) return { name: "Intel signature check", status: "fail", detail: `${head}; cannot cross-check: quote fields unavailable` };
  const mOk = norm(d.mrtd) === fromQuote.mrtd, rOk = norm(d.report_data) === fromQuote.reportData;
  const cross = `mrtd ${mOk ? "=" : "≠"} quote, report_data ${rOk ? "=" : "≠"} quote`;
  const allTrue = Object.values(flags).every((v) => v === true);
  return { name: "Intel signature check", status: allTrue && mOk && rOk ? "ok" : "fail", detail: `${head}; ${cross}` };
}

type QvlVerify = (rawQuote: Uint8Array, collateral: unknown, nowSecs: number) => {
  status: string;
  report?: { data?: { mrTd?: Uint8Array; reportData?: Uint8Array }; mrTd?: Uint8Array; reportData?: Uint8Array };
};

function asBytes(v: unknown): Uint8Array {
  if (v instanceof Uint8Array) return v;
  if (Array.isArray(v) && v.every((n) => typeof n === "number")) return Uint8Array.from(v);
  return new Uint8Array();
}

/** Lazy-loads @phala/dcap-qvl and checks the quote against /dcap-collateral.json.
 *  Green only when that result agrees with /dcap.json. A failed load stays grey. */
async function browserDcapCheck(quoteHex: string | undefined): Promise<QuoteCheck> {
  const name = "verified in your browser";
  if (!quoteHex) return { name, status: "skip", detail: "no quote_hex to verify in the browser" };

  let collateral: unknown;
  try {
    const r = await fetch("/dcap-collateral.json", { cache: "no-store" });
    const text = r.ok ? await r.text() : "";
    if (!text || text.trimStart().startsWith("<")) {
      return { name, status: "skip", detail: "no /dcap-collateral.json; click Verify hardware quote to retry" };
    }
    collateral = JSON.parse(text);
  } catch (e) {
    return { name, status: "skip", detail: `could not load collateral (${(e as Error).message}); click Verify hardware quote to retry` };
  }

  let verify: QvlVerify;
  try {
    const mod = await import("@phala/dcap-qvl") as { verify?: QvlVerify; default?: { verify?: QvlVerify } };
    const fn = mod.verify ?? mod.default?.verify;
    if (!fn) throw new Error("verify export missing");
    verify = fn;
  } catch (e) {
    return { name, status: "skip", detail: `could not load the verifier (${(e as Error).message}); click Verify hardware quote to retry` };
  }

  let status = "";
  let mrtd = "";
  let reportData = "";
  try {
    const result = verify(hexToBytes(quoteHex), collateral, Math.floor(Date.now() / 1000));
    const body = result.report?.data ?? result.report;
    status = String(result.status ?? "");
    mrtd = bytesToHex(asBytes(body?.mrTd));
    reportData = bytesToHex(asBytes(body?.reportData));
  } catch (e) {
    const msg = String((e as Error).message ?? e).replace(/\s+/g, " ").slice(0, 180);
    return { name, status: "fail", detail: `browser DCAP rejected the quote (signature, PCK chain, or TCB): ${msg}` };
  }

  const d = (await fetchJson("/dcap.json")) as Dcap | null;
  const tcbOk = !!d && String(d.tcb_status) === status;
  const mOk = !!d && norm(d.mrtd) === mrtd && mrtd.length > 0;
  const rOk = !!d && norm(d.report_data) === reportData && reportData.length > 0;
  const publishedOk = d?.verified === true && d.pck_chain_ok === true && d.quote_signature_ok === true;
  if (publishedOk && tcbOk && mOk && rOk) {
    return {
      name, status: "ok",
      detail: `verified in your browser with @phala/dcap-qvl: TCB ${status}, quote signature and PCK chain; agrees with dcap.json`,
    };
  }
  return {
    name, status: "fail",
    detail: d
      ? `browser TCB ${status}; mrtd ${mOk ? "=" : "≠"} dcap.json, report_data ${rOk ? "=" : "≠"} dcap.json, published verified=${String(d.verified)} tcb=${String(d.tcb_status)}`
      : `browser TCB ${status}, but dcap.json is missing so the result cannot agree`,
  };
}
