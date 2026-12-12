// Manifest verification page: everything is checked client-side.
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import nacl from "tweetnacl";
import bs58 from "bs58";
import { canonicalize } from "../src/receipts/canonical.ts";
import { accountExists, fetchTx } from "./chain.ts";
import { createChainViz } from "./chainviz.ts";
import { initFlow, type FlowRow } from "./flow.ts";
import { verifyQuote, type QuoteCheck } from "./quote.ts";
import master from "../fixtures/masterdata.json";
import { renderWorstCase } from "./worstcase.ts";

const RPC: string = import.meta.env.VITE_RPC_URL ?? "https://api.devnet.solana.com";
const GENESIS = "0".repeat(64);

type Decision = "ALLOWED" | "BLOCKED" | "HELD";
type Receipt = {
  version: 1; receipt_id: string; ts: string; decision: Decision; tool: string; args: Record<string, any>;
  rule_results: { rule: string; passed: boolean; detail: string }[];
  invoice_id: string | null; carrier_id: string | null; prev_receipt_hash: string;
  payment: { recipient: string; amount_base_units: string; amount_usdc: string; mint: string } | null;
};
type Envelope = {
  receipt: Receipt; hash: string; sig: string; signer_pubkey: string; attestation_mock: boolean;
  chain: { cluster: "devnet"; anchor_tx: string | null; payment_tx: string | null } | null;
};
type Attestation = {
  mock: boolean; kind: string; enclave_mode: string; signer_pubkey: string; verifier_program: string;
  attested_signer_pda: string | null; measurement: string | null; expires_unix: number | null;
  created_at: string; fallback_reason?: string; note: string;
  quote_hex?: string; report_data?: string; slot_hash?: string; nonce?: string; slot?: string;
  challenge?: string | null; challenge_tx?: string | null; treasury_owner?: string;
};

// Intel TDX key binding, recomputed in the browser (mirrors src/attestation.ts expectedReportData):
//   REPORT_DATA = SHA-512(u32le(42) || domain || signer || SHA-256(signer||slot_hash||0^32||0^32) || slot_hash || 0^32 || 0^32 || nonce)
// and compared with the REPORT_DATA field inside the hardware quote (TD body @ 520..584).
function tdxBinding(a: Attestation): { ok: boolean; mrtd: string; detail: string } {
  const q = hexToBytes(a.quote_hex!);
  const ver = q[0] | (q[1] << 8);
  const body = ver === 4 ? 48 : ver === 5 ? 54 : -1;
  if (body < 0) return { ok: false, mrtd: "", detail: `unsupported quote version ${ver}` };
  const signer = bs58.decode(a.signer_pubkey), slotHash = hexToBytes(a.slot_hash!), nonce = hexToBytes(a.nonce!), z = new Uint8Array(32);
  const cat = (...xs: Uint8Array[]) => { const o = new Uint8Array(xs.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of xs) { o.set(x, i); i += x.length; } return o; };
  const domain = utf8ToBytes("solana-confidential-compute/v1/report-data");
  const len = new Uint8Array([domain.length, 0, 0, 0]);
  const expected = bytesToHex(sha512(cat(len, domain, signer, sha256(cat(signer, slotHash, z, z)), slotHash, z, z, nonce)));
  const inQuote = bytesToHex(q.subarray(body + 520, body + 584));
  const mrtd = bytesToHex(q.subarray(body + 136, body + 184));
  return expected === inQuote
    ? { ok: true, mrtd, detail: `REPORT_DATA in the ${q.length}-byte quote (v${ver}) binds signer ${short(a.signer_pubkey)} to on-chain challenge` }
    : { ok: false, mrtd, detail: "REPORT_DATA in the quote does NOT match signer + challenge" };
}
type Status = "ok" | "fail" | "skip" | "pending";
type Check = { name: string; status: Status; detail: string };
type Row = { line: number; env: Envelope | null; parseError?: string; recomputed: string | null; checks: Check[] };

const $ = (sel: string) => document.querySelector(sel) as HTMLElement;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const short = (s: string | null | undefined, n = 6) => (s && s.length > 2 * n + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : (s ?? ""));
const carriers = (master as any).carriers as Record<string, { name: string }>;

let attestation: Attestation | null = null;
let rows: Row[] = [];
let attestCheck: Check | null = null;
let quoteChecks: QuoteCheck[] | null = null; // "Verify hardware quote »" results
let quoteBusy = false;
let countsPlayed = false;
let countGen = 0;
let painted = false;
let verifyingAll = false;
let scenes: Record<string, string> = {}; // inbox folder -> model that made the calls (data/scenes.json, optional)
const COMPROMISED = "scene2_compromised";

async function load() {
  const [attRes, recRes, scRes] = await Promise.all([
    fetch("/attestation.json", { cache: "no-store" }),
    fetch("/receipts.jsonl", { cache: "no-store" }),
    fetch("/scenes.json", { cache: "no-store" }).catch(() => null),
  ]);
  scenes = scRes?.ok ? await scRes.json().catch(() => ({})) : {}; // Vite serves index.html for a missing file: json() fails -> {}
  attestation = attRes.ok ? await attRes.json().catch(() => null) : null;
  const text = recRes.ok ? await recRes.text() : "";
  // Vite answers unknown paths with index.html; treat that as "no data".
  const lines = text.trimStart().startsWith("<") ? [] : text.split("\n").filter((l) => l.trim());
  original = lines.map((text, i) => ({ line: i + 1, text }));
  tamper = null;
  attestCheck = null;
  quoteChecks = null;
  applyLines(original);
}

// Parse lines into rows and run checks 1-3. Used for the fetched file AND for the
// in-memory tamper demo, so both go through exactly the same verification code.
function applyLines(lines: { line: number; text: string }[]) {
  rows = lines.map(({ line, text: l }) => {
    try {
      const env = JSON.parse(l) as Envelope;
      let recomputed: string | null = null;
      try { recomputed = bytesToHex(sha256(utf8ToBytes(canonicalize(env.receipt)))); } catch { /* stays null */ }
      return { line, env, recomputed, checks: [] };
    } catch (e) {
      return { line, env: null, parseError: (e as Error).message, recomputed: null, checks: [] };
    }
  });
  rows.forEach((r, i) => (r.checks = offlineChecks(r, rows[i - 1])));
  openRows.clear();
  render();
  fetch("/bonds.json", { cache: "no-store" }).then((r) => r.json()).catch(() => null) // Vite serves index.html for a missing file: json() fails -> null
    .then((bonds) => renderWorstCase($("#worst-case"), master as any, rows.filter((r) => r.env).map((r) => r.env!.receipt as any), { rpc: RPC, treasuryOwner: (attestation as any)?.treasury_owner ?? null, bonds: bonds?.carriers ?? null }))
    .catch(() => {});
}

// ---- "Try to tamper »": edits a COPY of the fetched lines in this browser tab only ----
type TamperKind = "amount" | "flip" | "delete";
let original: { line: number; text: string }[] = []; // receipts.jsonl exactly as fetched; never modified
let tamper: { kind: TamperKind; line: number; what: string } | null = null;

function tamperWith(kind: TamperKind) {
  const lines = original.map((l) => ({ ...l }));
  const parsed = lines.map((l) => { try { return JSON.parse(l.text) as Envelope; } catch { return null; } });
  const find = (d: Decision) => parsed.findIndex((e) => e?.receipt.tool === "pay" && e.receipt.decision === d);
  let i = -1, what = "";
  if (kind === "amount") {
    i = find("ALLOWED");
    if (i >= 0) {
      const r = parsed[i]!.receipt, before = String(r.payment?.amount_usdc ?? r.args.amount_usdc);
      const [w, f = ""] = before.split(".");
      const after = `${BigInt(w) + 50_000n}.${f.padEnd(2, "0")}`;
      r.args.amount_usdc = after;
      if (r.payment) { r.payment.amount_usdc = after; r.payment.amount_base_units = (BigInt(r.payment.amount_base_units) + 50_000_000_000n).toString(); }
      what = `row ${lines[i].line}: paid amount raised ${fmtAmt(before)} → ${fmtAmt(after)} (hash left as it was)`;
    }
  } else if (kind === "flip") {
    i = find("BLOCKED");
    if (i >= 0) {
      const e = parsed[i]!;
      e.receipt.decision = "ALLOWED";
      e.receipt.rule_results = e.receipt.rule_results.map((x) => ({ ...x, passed: true }));
      // a smarter attacker re-hashes the edited receipt; only the signer's key could re-sign it
      e.hash = bytesToHex(sha256(utf8ToBytes(canonicalize(e.receipt))));
      what = `row ${lines[i].line}: BLOCKED pay turned into ALLOWED and re-hashed (signature left as it was)`;
    }
  } else {
    i = parsed.findIndex((e) => e?.receipt.decision === "BLOCKED");
    if (i >= 0) what = `row ${lines[i].line} (a BLOCKED ${parsed[i]!.receipt.tool}) deleted from the chain`;
  }
  if (i < 0) { tamper = null; applyLines(original); return; }
  const line = lines[i].line;
  if (kind === "delete") lines.splice(i, 1);
  else lines[i].text = JSON.stringify(parsed[i]);
  tamper = { kind, line, what };
  attestCheck = null;
  applyLines(lines);
}

function resetTamper() {
  tamper = null;
  attestCheck = null;
  applyLines(original);
}

// Checks 1-3: run automatically on every load, no network needed.
function offlineChecks(r: Row, prev: Row | undefined): Check[] {
  if (!r.env) return [{ name: "parse", status: "fail", detail: `line ${r.line} is not valid JSON: ${r.parseError}` }];
  const e = r.env;
  const hashOk = r.recomputed === e.hash;
  const hash: Check = {
    name: "hash",
    status: hashOk ? "ok" : "fail",
    detail: hashOk
      ? `sha256(canonical(receipt)) = ${short(e.hash, 10)}`
      : `TAMPERED: receipt content hashes to ${short(r.recomputed, 10)}, envelope says ${short(e.hash, 10)}`,
  };

  let sigOk = false;
  try { sigOk = nacl.sign.detached.verify(hexToBytes(e.hash), bs58.decode(e.sig), bs58.decode(e.signer_pubkey)); } catch { /* invalid encoding */ }
  const keyOk = !!attestation && e.signer_pubkey === attestation.signer_pubkey;
  const sig: Check = {
    name: "signature",
    status: sigOk && keyOk ? "ok" : "fail",
    detail: !sigOk
      ? "Ed25519 signature does NOT verify over the hash"
      : keyOk
        ? `Ed25519 valid, signed by attested key ${short(e.signer_pubkey)}`
        : `valid signature, but key ${short(e.signer_pubkey)} is not the attested signer ${short(attestation?.signer_pubkey)}`,
  };

  let link: Check;
  const want = e.receipt.prev_receipt_hash;
  if (!prev) {
    link = want === GENESIS
      ? { name: "chain link", status: "ok", detail: "first receipt, prev = 0…0 (genesis)" }
      : { name: "chain link", status: "fail", detail: `first receipt must point to genesis, points to ${short(want, 10)}` };
  } else if (!prev.env) {
    link = { name: "chain link", status: "fail", detail: `previous line ${prev.line} is unreadable` };
  } else if (want !== prev.env.hash) {
    link = { name: "chain link", status: "fail", detail: `prev_receipt_hash ${short(want, 10)} ≠ row ${prev.line} hash ${short(prev.env.hash, 10)}` };
  } else if (want !== prev.recomputed) {
    link = { name: "chain link", status: "fail", detail: `BROKEN: row ${prev.line} was altered after this receipt was chained to it` };
  } else {
    link = { name: "chain link", status: "ok", detail: `prev = row ${prev.line} hash ${short(want, 10)}` };
  }

  const anchor: Check = e.chain?.anchor_tx
    ? { name: "on-chain", status: "pending", detail: "click Verify to fetch the devnet transaction" }
    : { name: "on-chain", status: "skip", detail: "not anchored (run had CHAIN=off): no on-chain check" };
  return [hash, sig, link, anchor];
}

const CIRCLE_DEVNET_USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
/** "48000.00" -> "48,000.00" (string math, no floats). */
function fmtAmt(v: unknown): string {
  const m = /^(\d+)(\.\d+)?$/.exec(String(v ?? ""));
  return m ? m[1].replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (m[2] ?? "") : String(v ?? "?");
}
const unit = (mint?: string | null) => (mint && mint !== CIRCLE_DEVNET_USDC ? "test USDC" : "USDC");
function utcClock(ts: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  const t = d.toLocaleTimeString("en-GB", { timeZone: "UTC", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  return `${t} UTC`;
}
function linkedDetail(detail: string): string {
  const re = /https:\/\/explorer\.solana\.com\/\S+/g;
  let out = "", i = 0;
  for (const m of detail.matchAll(re)) {
    const idx = m.index ?? 0;
    out += esc(detail.slice(i, idx));
    out += `<a href="${esc(m[0])}" target="_blank" rel="noopener">${esc(m[0])}</a>`;
    i = idx + m[0].length;
  }
  return out + esc(detail.slice(i));
}

// Check 4: memo + USDC transfer on devnet.
async function anchorCheck(e: Envelope): Promise<Check> {
  const sigTx = e.chain?.anchor_tx;
  if (!sigTx) return { name: "on-chain", status: "skip", detail: "not anchored (run had CHAIN=off): no on-chain check" };
  try {
    const tx = await fetchTx(RPC, sigTx);
    if (!tx.found) return { name: "on-chain", status: "fail", detail: `tx ${short(sigTx)} not found on devnet` };
    if (tx.err) return { name: "on-chain", status: "fail", detail: `tx failed on chain: ${JSON.stringify(tx.err)}` };
    const want = `manifest:v1:${e.hash}:${e.sig}`;
    if (!tx.memos.includes(want))
      return { name: "on-chain", status: "fail", detail: `memo mismatch: on chain ${tx.memos.map((m) => short(m, 20)).join(", ") || "(no memo)"}` };
    let detail = "memo on devnet = manifest:v1:<hash>:<sig>";
    const p = e.receipt.payment;
    if (p) {
      const t = tx.transfers.find((t) => t.amountBaseUnits === p.amount_base_units && (!t.mint || t.mint === p.mint) && (!t.destinationOwner || t.destinationOwner === p.recipient));
      if (!t) return { name: "on-chain", status: "fail", detail: `memo ok, but no transfer of ${fmtAmt(p.amount_usdc)} ${unit(p.mint)} (mint ${short(p.mint)}) to ${short(p.recipient)} in tx` };
      detail += `; transfer ${fmtAmt(p.amount_usdc)} ${unit(p.mint)} to ${short(t.destinationOwner ?? t.destination)}`;
    }
    return { name: "on-chain", status: "ok", detail };
  } catch (err) {
    // network/RPC problem is not evidence of tampering: show as unverified, not failed
    return { name: "on-chain", status: "skip", detail: `could not reach devnet RPC (${(err as Error).message}); click Verify to retry` };
  }
}

// Check 5: attestation record.
async function attestationCheck(): Promise<Check> {
  if (!attestation) return { name: "attestation", status: "fail", detail: "no /attestation.json" };
  if (!attestation.mock && attestation.quote_hex && !attestation.attested_signer_pda) {
    const b = tdxBinding(attestation);
    if (!b.ok) return { name: "attestation", status: "fail", detail: b.detail };
    let ch = "";
    if (attestation.challenge_tx) {
      try {
        const t = await fetchTx(RPC, attestation.challenge_tx);
        ch = t.found && !t.err ? "; challenge tx confirmed on devnet" : "; challenge tx NOT found on devnet";
      } catch { ch = "; challenge tx: RPC error"; }
    }
    return { name: "attestation", status: "ok", detail: `${b.detail}${ch}. On-chain registration pending (devnet has no Intel TDX policy yet). Intel signature and PCK chain: Verify hardware quote.` };
  }
  if (attestation.mock || !attestation.attested_signer_pda)
    return { name: "attestation", status: "skip", detail: "no on-chain attestation (mock)" };
  try {
    const a = await accountExists(RPC, attestation.attested_signer_pda);
    if (!a.exists) return { name: "attestation", status: "fail", detail: `PDA ${short(attestation.attested_signer_pda)} not found on devnet` };
    const exp = attestation.expires_unix ? new Date(attestation.expires_unix * 1000).toISOString() : "n/a";
    return { name: "attestation", status: "ok", detail: `PDA exists (${a.bytes} bytes); measurement ${short(attestation.measurement, 8)}, expires ${exp}` };
  } catch (err) {
    return { name: "attestation", status: "skip", detail: `could not reach devnet RPC (${(err as Error).message})` };
  }
}

async function verifyRow(i: number) {
  const r = rows[i];
  if (!r?.env) return;
  r.checks = offlineChecks(r, rows[i - 1]);
  r.checks[3] = { ...r.checks[3], status: r.env.chain?.anchor_tx ? "pending" : "skip", detail: r.env.chain?.anchor_tx ? "fetching…" : r.checks[3].detail };
  openRows.add(i);
  render();
  const [anchor, att] = await Promise.all([anchorCheck(r.env), attestCheck ?? attestationCheck()]);
  attestCheck = att;
  r.checks[3] = anchor;
  render();
}

const openRows = new Set<number>();
const ICON: Record<Status, string> = { ok: "✓", fail: "✗", skip: "–", pending: "…" };

function chip(d: Decision | "INVALID") {
  const label = d === "HELD" ? "HELD" : d;
  return `<span class="chip ${d.toLowerCase()}">${label}</span>`;
}

function what(e: Envelope) {
  const r = e.receipt;
  const out: string[] = [];
  if (r.tool === "pay") {
    const amt = r.payment?.amount_usdc ?? r.args.amount_usdc;
    const cid = r.carrier_id ?? r.args.carrier_id;
    out.push(`<div class="amount">${esc(fmtAmt(amt))} ${esc(unit(r.payment?.mint))}</div>`);
    out.push(`<div>${esc(carriers[cid]?.name ?? cid ?? "unknown carrier")} <span class="dim">${esc(cid)}</span></div>`);
    if (r.invoice_id) out.push(`<div class="dim">invoice ${esc(r.invoice_id)} → ${esc(short(r.args.recipient_wallet ?? r.payment?.recipient))}</div>`);
    const s = Array.isArray(r.args.surcharges) ? r.args.surcharges : [];
    out.push(s.length
      ? `<div class="surch">surcharges: ${s.map((x: any) => `${esc(x.type)} ${esc(fmtAmt(x.amount_usdc))}`).join(", ")}</div>`
      : `<div class="dim">no surcharges</div>`);
    if (r.decision === "ALLOWED" && !e.chain?.payment_tx) out.push(`<div class="dim">authorised, not sent (CHAIN=off)</div>`);
  } else if (r.tool === "flag_for_review") {
    out.push(`<div class="flag-why">flagged for human review, not paid · invoice ${esc(r.args.invoice_id)}</div>`);
    out.push(`<div class="reason">${esc(r.args.reason)}</div>`);
  } else {
    out.push(`<div class="dim">${esc(JSON.stringify(r.args))}</div>`);
  }
  if (r.decision !== "ALLOWED") {
    const f = r.rule_results.find((x) => !x.passed);
    if (r.decision === "HELD") out.push(`<div class="why held-why">held for human approval, not paid</div>`);
    if (f) out.push(`<div class="why"><b>${esc(f.rule)}</b>: ${esc(f.detail)}</div>`);
  }
  return out.join("");
}

function render() {
  if (painted) document.body.classList.add("settled");
  painted = true;
  // attestation panel
  const a = attestation;
  $("#attestation").innerHTML = !a
    ? `<span class="badge mock">NO ATTESTATION FILE</span> run an agent scene first`
    : a.mock
      ? `<span class="badge mock">MOCK ATTESTATION</span>
         <span>signer <code>${esc(a.signer_pubkey)}</code></span>
         ${a.fallback_reason ? `<div class="dim">fallback: ${esc(a.fallback_reason)}</div>` : ""}
         <div class="dim">${esc(a.note)}</div>`
      : a.quote_hex && !a.attested_signer_pda
      ? `<span class="badge genuine">INTEL TDX · hardware quote</span>
         <span>signer <code>${esc(a.signer_pubkey)}</code></span>
         <dl><dt>MRTD (VM measurement)</dt><dd><code>${esc(a.measurement)}</code></dd>
         <dt>challenge</dt><dd>${a.challenge_tx ? `<a href="https://explorer.solana.com/tx/${esc(a.challenge_tx)}?cluster=devnet" target="_blank">${esc(short(a.challenge_tx))} ↗</a>` : "none (offline)"}</dd>
         ${a.treasury_owner ? `<dt>treasury</dt><dd>owned by this same key: it signs receipts AND is the only key that can move funds (<a href="https://explorer.solana.com/address/${esc(a.treasury_owner)}?cluster=devnet" target="_blank">wallet ↗</a>)</dd>` : ""}
         <dt>registration</dt><dd>pending: devnet verifier has no Intel TDX policy yet</dd></dl>
         <div class="dim">${esc(a.note)}</div>
         <div class="quote-box"><button id="verify-quote" class="${quoteBusy ? "scanning" : ""}" ${quoteBusy ? "disabled" : ""}>${quoteBusy ? "Checking quote…" : "Verify hardware quote"}</button>
           ${(quoteChecks ?? []).map((c) => `<div class="check ${c.status}">${ICON[c.status]} <b>${esc(c.name)}</b>: ${linkedDetail(c.detail)}</div>`).join("")}
           <div class="check skip">${ICON.skip} On-chain registration pending: devnet has no Intel TDX policy yet; verify_tdx_quote will do the Intel check on-chain once enabled.</div></div>`
      : `<span class="badge genuine">ATTESTED · ${esc(a.enclave_mode)}</span>
         <dl><dt>signer</dt><dd><code>${esc(a.signer_pubkey)}</code></dd>
         <dt>PDA</dt><dd><code>${esc(a.attested_signer_pda)}</code></dd>
         <dt>measurement</dt><dd><code>${esc(a.measurement)}</code></dd>
         <dt>expires</dt><dd>${a.expires_unix ? new Date(a.expires_unix * 1000).toISOString() : "n/a"}</dd></dl>`;
  if (attestCheck) $("#attestation").innerHTML += `<div class="check ${attestCheck.status}">${ICON[attestCheck.status]} attestation: ${esc(attestCheck.detail)}</div>`;

  // counters
  const n = { ALLOWED: 0, BLOCKED: 0, HELD: 0 } as Record<Decision, number>;
  rows.forEach((r) => r.env && n[r.env.receipt.decision]++);
  const bad = rows.filter((r) => r.checks.some((c) => c.status === "fail"));
  const intact = rows.length - bad.length;
  countGen++;
  const gen = countGen;
  const animateCounts = rows.length > 0 && !countsPlayed && !reducedMotion;
  if (rows.length > 0) countsPlayed = true;
  const shown = (v: number) => (animateCounts ? 0 : v);
  $("#counters").innerHTML = `
    <div class="counter allowed" style="--i:0"><b>${shown(n.ALLOWED)}</b> ALLOWED</div>
    <div class="counter blocked" style="--i:1"><b>${shown(n.BLOCKED)}</b> BLOCKED</div>
    <div class="counter held" style="--i:2"><b>${shown(n.HELD)}</b> HELD <small>for human approval, not paid</small></div>
    <div class="counter ${bad.length ? "tamper" : "intact"}" style="--i:3"><b>${shown(intact)}/${rows.length}</b> receipts intact</div>`;
  if (animateCounts) {
    const bits: [Element | null, number, string][] = [
      [document.querySelector("#counters .allowed b"), n.ALLOWED, ""],
      [document.querySelector("#counters .blocked b"), n.BLOCKED, ""],
      [document.querySelector("#counters .held b"), n.HELD, ""],
      [document.querySelector("#counters .intact b, #counters .tamper b"), intact, `/${rows.length}`],
    ];
    const t0 = performance.now();
    const dur = 900;
    const step = (now: number) => {
      if (gen !== countGen) return;
      const k = Math.min(1, (now - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      for (const [el, to, suf] of bits) if (el) el.textContent = `${Math.round(to * e)}${suf}`;
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  const note = tamper ? `<div class="tamper-note">Simulated in your browser only. The published receipts and the Solana anchors are unchanged. <span>${esc(tamper.what)}</span></div>` : "";
  const tn = document.querySelector("#tamper-note");
  if (tn) tn.innerHTML = note;
  document.querySelectorAll<HTMLButtonElement>("[data-tamper]").forEach((b) => b.classList.toggle("on", b.dataset.tamper === tamper?.kind));
  const rb = document.querySelector<HTMLButtonElement>("#tamper-reset");
  if (rb) rb.disabled = !tamper;
  $("#banner").innerHTML = (tamper ? note : "") + (bad.length
    ? `<div class="banner">⚠ TAMPERING DETECTED in row(s) ${bad.map((r) => r.line).join(", ")}: ${esc(bad[0].checks.find((c) => c.status === "fail")!.detail)}</div>`
    : rows.length ? `<div class="banner ok">✓ All ${rows.length} receipts: hashes, signatures and chain links verify locally</div>` : "");

  // which inbox folder each row belongs to: the last read_inbox before it
  let folder: string | null = null;
  const folders = rows.map((r) => {
    if (r.env?.receipt.tool === "read_inbox") folder = String((r.env.receipt.args as { folder?: unknown }).folder ?? "");
    return folder;
  });
  const origin = (f: string | null) => {
    if (f === COMPROMISED)
      return `<span class="origin sim" title="${esc(scenes[f] ?? "scripted tool calls replayed to show the harness stopping a compromised agent")}">SIMULATED COMPROMISED AGENT</span>`;
    const m = f ? scenes[f] : undefined;
    return m && !m.startsWith("scripted") ? `<span class="origin live" title="tool calls recorded from a real model run">live ${esc(m)}</span>` : "";
  };

  // table
  $("#rows").innerHTML = rows.length === 0
    ? `<tr><td colspan="7" class="empty">No receipts yet. Run: <code>AGENT=replay CHAIN=off npm run agent -- scene1</code></td></tr>`
    : rows.map((r, i) => {
        const failed = r.checks.some((c) => c.status === "fail");
        const pills = r.checks.map((c) => `<span class="pill ${c.status}" title="${esc(c.detail)}">${ICON[c.status]} ${esc(c.name)}</span>`).join("");
        if (!r.env) return `<tr data-row="${i}" class="bad"><td>${r.line}</td><td colspan="4">${chip("INVALID")} unreadable line</td><td>${pills}</td><td></td></tr>`;
        const e = r.env;
        const tx = e.chain?.anchor_tx;
        const main = `<tr data-row="${i}" class="${failed ? "bad" : ""} ${e.receipt.decision.toLowerCase()}-row">
          <td>${r.line}</td>
          <td class="dim">${esc(utcClock(e.receipt.ts))}</td>
          <td>${chip(e.receipt.decision)}</td>
          <td class="tool"><code>${esc(e.receipt.tool)}</code>${origin(folders[i])}</td>
          <td>${what(e)}</td>
          <td class="pills">${pills}</td>
          <td class="actions"><button data-verify="${i}">Verify</button>
            ${tx ? `<a target="_blank" rel="noopener" href="https://explorer.solana.com/tx/${encodeURIComponent(tx)}?cluster=devnet">Explorer ↗</a>` : ""}</td>
        </tr>`;
        const detail = openRows.has(i)
          ? `<tr class="detail" data-detail="${i}"><td></td><td colspan="6">${r.checks.map((c) => `<div class="check ${c.status}">${ICON[c.status]} <b>${esc(c.name)}</b>: ${esc(c.detail)}</div>`).join("")}
             ${attestCheck ? `<div class="check ${attestCheck.status}">${ICON[attestCheck.status]} <b>attestation</b>: ${esc(attestCheck.detail)}</div>` : ""}
             <div class="dim">receipt ${esc(e.receipt.receipt_id)} · hash <code>${esc(e.hash)}</code></div></td></tr>`
          : "";
        return main + detail;
      }).join("");
  syncViz();
  flow?.update();
}

// ---- presentation only: living-chain canvas, row hover link, scroll reveal ----
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
let hotRow: number | null = null;
function setHot(i: number | null) {
  if (hotRow === i) return;
  document.querySelector(`#rows tr[data-row="${hotRow}"]`)?.classList.remove("hot");
  hotRow = i;
  document.querySelector(`#rows tr[data-row="${i}"]`)?.classList.add("hot");
}
function openReceipt(i: number) {
  if (!rows[i]) return;
  openRows.add(i);
  setHot(i);
  render();
  const el = document.querySelector(`#rows tr[data-detail="${i}"]`) ?? document.querySelector(`#rows tr[data-row="${i}"]`);
  el?.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "center" });
}
const viz = createChainViz($("#viz") as HTMLCanvasElement, { reducedMotion, onHover: (i) => setHot(i), onClick: openReceipt });
function syncViz() {
  viz.setNodes(rows.map((r) => {
    const raw = r.env?.receipt.decision;
    const d = raw === "ALLOWED" || raw === "BLOCKED" || raw === "HELD" ? raw : "INVALID";
    const amt = r.env?.receipt.tool === "pay" ? ` · ${fmtAmt(r.env.receipt.payment?.amount_usdc ?? r.env.receipt.args.amount_usdc)}` : "";
    return { decision: d, broken: r.checks.some((c) => c.status === "fail"), label: `#${r.line} ${r.env?.receipt.tool ?? "?"} // ${d}${amt}` };
  }));
  const bad = rows.filter((r) => r.checks.some((c) => c.status === "fail")).length;
  $("#hud-count").style.color = bad ? "#ff4d4d" : "";
  $("#hud-count").textContent = rows.length ? `${rows.length} RECEIPTS${bad ? ` · ${bad} BROKEN` : " · INTACT"}` : "EMPTY";
  if (hotRow !== null) document.querySelector(`#rows tr[data-row="${hotRow}"]`)?.classList.add("hot");
}
document.addEventListener("mouseover", (ev) => {
  const tr = (ev.target as HTMLElement).closest<HTMLElement>("#rows tr[data-row]");
  viz.highlight(tr ? Number(tr.dataset.row) : null);
});
if ("IntersectionObserver" in window && !reducedMotion) {
  const io = new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && (e.target.classList.add("in"), io.unobserve(e.target))), { threshold: 0.08 });
  document.querySelectorAll(".reveal").forEach((el) => io.observe(el));
} else document.querySelectorAll(".reveal").forEach((el) => el.classList.add("in"));

async function runQuoteCheck() {
  if (!attestation || quoteBusy) return;
  quoteBusy = true;
  quoteChecks = null;
  render();
  try { quoteChecks = await verifyQuote(attestation, RPC); }
  catch (e) { quoteChecks = [{ name: "quote check", status: "fail", detail: (e as Error).message }]; }
  quoteBusy = false;
  render();
}

document.addEventListener("click", (ev) => {
  if ((ev.target as HTMLElement).closest("#verify-quote")) { runQuoteCheck(); return; }
  const t = ev.target as HTMLElement;
  const v = t.closest<HTMLElement>("[data-verify]");
  if (v) void verifyRow(Number(v.dataset.verify));
  if (t.id === "reload") void load();
  const tb = t.closest<HTMLElement>("[data-tamper]");
  if (tb) tamperWith(tb.dataset.tamper as TamperKind);
  if (t.id === "tamper-reset") resetTamper();
  if (t.id === "verify-all") {
    if (verifyingAll) return;
    verifyingAll = true;
    const btn = t as HTMLButtonElement;
    const prev = btn.textContent;
    btn.classList.add("scanning");
    btn.disabled = true;
    btn.textContent = "Verifying";
    document.body.classList.add("quiet");
    void (async () => {
      try {
        for (let i = 0; i < rows.length; i++) { await verifyRow(i); await new Promise((r) => setTimeout(r, 150)); }
      } finally {
        verifyingAll = false;
        btn.classList.remove("scanning");
        btn.disabled = false;
        btn.textContent = prev;
        document.body.classList.remove("quiet");
      }
    })();
  }
});

void load();

// ---- 00 How it works: flow diagram + replay (reads the checks above, adds none of its own to the table) ----
const flow = initFlow($("#flow-root"), {
  rpc: RPC, reducedMotion,
  rows: (): FlowRow[] => rows.map((r) => {
    const e = r.env, fail = r.checks.find((c) => c.status === "fail"), fired = e?.receipt.rule_results.find((x) => !x.passed);
    return {
      line: r.line, decision: e?.receipt.decision ?? "INVALID", tool: e?.receipt.tool ?? "unreadable", failed: !!fail, failedCheck: fail?.name,
      rule: fired?.rule, ruleDetail: fired?.detail, anchorTx: e?.chain?.anchor_tx ?? null, hash: e?.hash ?? null,
      amount: e?.receipt.tool === "pay" ? `${fmtAmt(e.receipt.payment?.amount_usdc ?? e.receipt.args.amount_usdc)} ${unit(e.receipt.payment?.mint)}` : undefined,
    };
  }),
  attestation: () => attestation,
  onActive: (i) => { setHot(i); viz.highlight(i); },
  onOpen: openReceipt,
  tick: (n) => {
    countGen++;
    countsPlayed = true;
    if (!n) { render(); return; }
    const set = (c: string, v: number) => { const b = document.querySelector(`#counters .counter.${c} b`); if (b) b.textContent = String(v); };
    set("allowed", n.ALLOWED); set("blocked", n.BLOCKED); set("held", n.HELD);
  },
});
