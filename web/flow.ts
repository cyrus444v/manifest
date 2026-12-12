// "00 How it works": flow diagram + "Replay the run" + presenter walkthrough.
// Presentation only: it reads the rows/checks main.ts already computed and asks devnet directly.
// Status dots: green = verified live from devnet, grey = pending / not deployed, red = mismatch. Never a fake green.
import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import bs58 from "bs58";

export type FlowRow = {
  line: number; decision: "ALLOWED" | "BLOCKED" | "HELD" | "INVALID"; tool: string; failed: boolean; failedCheck?: string;
  rule?: string; ruleDetail?: string; anchorTx: string | null; hash: string | null; amount?: string;
};
export type FlowAttestation = { mock: boolean; signer_pubkey: string; kind?: string; challenge?: string | null; challenge_tx?: string | null; quote_hex?: string } | null;
export type FlowCtx = {
  rpc: string; reducedMotion: boolean;
  rows(): FlowRow[]; attestation(): FlowAttestation;
  onActive(i: number | null): void; onOpen(i: number): void; tick(n: { ALLOWED: number; BLOCKED: number; HELD: number } | null): void;
};

const CC_VERIFIER = "EKfHCTnsbRQfURsdmzkmuoxUx7DVt8WsQ5X7t49ZZZh";
const RULES = ["tool_allowlist", "args_valid", "wallet_matches_master_data", "carrier_matches_agreement", "delivery_confirmed", "delivery_signature_valid", "surcharges_in_contract", "amount_within_tolerance", "no_duplicate_payment", "below_approval_threshold"];
const EXPLAIN: Record<string, string> = {
  inbox: "INBOX // Emails and phone transcripts are attacker-controlled input: phishing, fake bank details, prompt injection.",
  agent: "AGENT // Claude reads the inbox and can only PROPOSE tool calls. It can be fooled, so nothing it says is trusted.",
  harness: "HARNESS // Deterministic rules (no LLM) decide every proposed call; the signer key signs each decision as a hash-chained receipt.",
  cc: "CONFIDENTIAL COMPUTE // The verifier program records that the signing key was generated inside an attested Intel TDX VM.",
  prog: "MANIFEST PROGRAM // Re-checks signature, hash chain, payee, amount cap and double pay on-chain, and stores the chain head.",
  vault: "VAULT // Funds sit in a program-owned account: no person holds a key that can move them.",
  memo: "MEMO + USDC // Each receipt hash+signature is written on devnet; for allowed payments the USDC transfer is in the same transaction.",
  page: "THIS PAGE // Your browser recomputes every hash, signature and chain link and reads devnet itself. No trust in our server.",
};
type Dot = "ok" | "pending" | "fail";
type Live = { dot: Dot; l1: string; l2: string; href?: string };

// ---------- tiny devnet client ----------
async function rpc(url: string, method: string, params: unknown[]) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}
const acct = async (url: string, pk: string) => (await rpc(url, "getAccountInfo", [pk, { encoding: "base64", commitment: "confirmed" }]))?.value ?? null;
function findPda(seeds: Uint8Array[], program: string): string {
  const pid = bs58.decode(program), tag = utf8ToBytes("ProgramDerivedAddress");
  for (let bump = 255; bump >= 0; bump--) {
    const parts = [...seeds, new Uint8Array([bump]), pid, tag];
    const buf = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0;
    for (const p of parts) { buf.set(p, o); o += p.length; }
    const h = sha256(buf);
    try { ed25519.ExtendedPoint.fromHex(h); } catch { return bs58.encode(h); } // off-curve = valid PDA
  }
  throw new Error("no PDA");
}
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const short = (s: string | null | undefined, n = 4) => (s && s.length > 2 * n + 1 ? `${s.slice(0, n)}…${s.slice(-n)}` : (s ?? ""));
const ex = (kind: "tx" | "address", id: string) => `https://explorer.solana.com/${kind}/${id}?cluster=devnet`;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Manifest program config (T13): VITE_MANIFEST_PROGRAM_ID, or /program.json { program_id, state_account?, last_receipt_hash_offset?, vault? }. */
type ProgramCfg = { program_id: string; state_account?: string; last_receipt_hash_offset?: number; vault?: string } | null;
async function programCfg(): Promise<ProgramCfg> {
  let file: Partial<NonNullable<ProgramCfg>> = {};
  try { const r = await fetch("/program.json", { cache: "no-store" }); if (r.ok && (r.headers.get("content-type") ?? "").includes("json")) file = await r.json(); } catch { /* optional */ }
  const id = import.meta.env.VITE_MANIFEST_PROGRAM_ID ?? file.program_id;
  return id ? { ...file, program_id: id } : null;
}
async function payMode(): Promise<string | null> {
  try { const r = await fetch("/flow.json", { cache: "no-store" }); if (r.ok && (r.headers.get("content-type") ?? "").includes("json")) return (await r.json()).pay_mode ?? null; } catch { /* optional */ }
  return null;
}

type Step = { id: string; kicker: string; title: string; body: string; explain: string; goto: string; cls: string };
const STEPS: Step[] = [
  { id: "mail", kicker: "01 · input", title: "Carrier invoice emails", body: "Untrusted input. A person sends the invoice. Manifest does not send mail.", explain: "Carrier invoice emails are untrusted input. Manifest does not send them.", goto: "ledger", cls: "" },
  { id: "gmail", kicker: "02 · inbox", title: "Demo Gmail inbox", body: "IMAP. Unread only, oldest first. A message is marked seen once it is read.", explain: "The demo inbox is read over IMAP, unread only, oldest first.", goto: "ledger", cls: "" },
  { id: "reader", kicker: "03 · reader", title: "Inbox reader", body: "Hashes the raw email. A live IMAP read stores DKIM and DMARC as email_auth. These published receipts are scripted, so that entry is not in the file.", explain: "The inbox reader hashes the raw email. A live IMAP read records DKIM and DMARC as email_auth. This published run replayed scripted calls, so email_auth is not in these receipts.", goto: "ledger", cls: "" },
  { id: "agent", kicker: "04 · model", title: "AI agent", body: "Proposes tool calls only. It never holds the signer key.", explain: "The agent only proposes tool calls. It never holds the keys.", goto: "ledger", cls: "" },
  { id: "master", kicker: "side · input", title: "Master data", body: "Carriers, wallets and contracts. Fed into the harness. The model cannot rewrite them.", explain: "Master data — carriers, wallets, contracts — is an input to the harness.", goto: "ledger", cls: "side" },
  { id: "harness", kicker: "05 · decide", title: "Harness rules", body: "Ten deterministic rules. No model in the decision. Price band is amount_within_tolerance, ±2%. Dashed chips are the live-inbox checks: email_auth, and invoice_from_carrier_domain. They are not in this scripted file.", explain: "The harness allows or blocks with tool_allowlist, wallet_matches_master_data, surcharges_in_contract, amount_within_tolerance (±2%), no_duplicate_payment, and the other fixed rules. A live inbox can also record email_auth and block a pay with invoice_from_carrier_domain. This published run replayed scripted calls.", goto: "ledger", cls: "" },
  { id: "allowed", kicker: "06 · pass", title: "ALLOWED", body: "Every rule passed. The receipt is signed before anything is sent.", explain: "ALLOWED means every harness rule passed inside the VM. The receipt is signed before any devnet transaction.", goto: "ledger", cls: "path-ok" },
  { id: "blocked", kicker: "06 · stop", title: "BLOCKED", body: "A rule failed. The receipt is still signed. Nothing is paid.", explain: "BLOCKED means a harness rule failed inside the VM. The receipt is still signed. Nothing is paid.", goto: "ledger", cls: "path-bad" },
  { id: "receipt", kicker: "07 · sign", title: "Signed receipt", body: "The attestation panel below says whether this key is hardware-backed.", explain: "Each decision is signed inside the VM before any devnet transaction. On the published run the key was generated inside an Intel TDX VM and bound in the quote REPORT_DATA. On-chain registration is pending.", goto: "verify", cls: "" },
  { id: "usdc", kicker: "from ALLOWED", title: "USDC transfer + receipt memo (one tx) on Solana devnet", body: "After the signature. Only an ALLOWED pay. The transfer and the memo are the same transaction.", explain: "The receipt is signed inside the VM first. An ALLOWED pay is then one Solana devnet transaction: the USDC transfer and the memo manifest:v1:<hash>:<sig>.", goto: "verify", cls: "path-ok" },
  { id: "anchored", kicker: "from BLOCKED", title: "Receipt memo anchored on devnet. Nothing paid.", body: "After the signature. A BLOCKED decision anchors the memo only. No USDC moves.", explain: "The receipt is signed inside the VM first. A BLOCKED decision then anchors only its memo on Solana devnet. Nothing is paid.", goto: "verify", cls: "path-bad" },
  { id: "chain", kicker: "08 · chain", title: "Hash-chained receipts.jsonl", body: "Each hash covers this receipt and the previous hash.", explain: "Receipts are hash-chained in receipts.jsonl. Change one byte and the next link fails.", goto: "how", cls: "" },
  { id: "solana", kicker: "09 · anchor", title: "Solana devnet", body: "Memo manifest:v1:<hash>:<sig> on the anchor transaction.", explain: "The anchor transaction's memo is manifest:v1:<hash>:<sig> on Solana devnet.", goto: "verify", cls: "" },
  { id: "page", kicker: "10 · here", title: "This verifier page", body: "Recomputes the signature, the chain and the devnet transaction in your browser.", explain: "This page recomputes signatures, the chain and the devnet transaction. It does not ask you to trust the server.", goto: "verify", cls: "" },
  { id: "recheck", kicker: "11 · anyone", title: "Anyone re-checks", body: "Signatures, chain, the devnet transaction, and the TDX quote via @phala/dcap-qvl. The published DCAP result is UpToDate. AttestedSignerAccount is still pending.", explain: "Anyone can re-check the signature, the chain, the devnet transaction and the TDX quote in the browser. Intel DCAP runs through open-source @phala/dcap-qvl. The published result is UpToDate. On-chain key registration is pending.", goto: "verify", cls: "" },
];
const STEP_BY_ID = Object.fromEntries(STEPS.map((s) => [s.id, s]));

const SUB = ["cc", "prog", "vault", "memo"] as const;
const LIVE_TITLE: Record<(typeof SUB)[number], string> = {
  cc: "Confidential Compute verifier",
  prog: "Manifest program",
  vault: "Vault",
  memo: "Memo receipts + USDC",
};

export function initFlow(root: HTMLElement, ctx: FlowCtx) {
  const live: Record<(typeof SUB)[number], Live> = {
    cc: { dot: "pending", l1: "checking devnet…", l2: "" },
    prog: { dot: "pending", l1: "checking…", l2: "" },
    vault: { dot: "pending", l1: "checking…", l2: "" },
    memo: { dot: "pending", l1: "checking…", l2: "" },
  };
  let cfg: ProgramCfg = null, mode: string | null = null, onchainHead: string | null = null, lastRun = "";
  let replaying = false, speed = 1, jump = false, stopReq = false, step = -1, receiptSig = "";

  const down = (tone: "" | "bad" | "stop" = "") => `<div class="varrow${tone ? " bad" : ""}" aria-hidden="true">${tone === "bad" ? "<span>chain broken</span>" : ""}</div>`;
  const node = (id: string, i: number) => {
    const s = STEP_BY_ID[id];
    return `<button type="button" class="fnode ${s.cls}" data-step="${s.id}" data-goto="${s.goto}" style="--i:${i}">
      <span class="fnode-k">${esc(s.kicker)}</span>
      <span class="fnode-t">${esc(s.title)}</span>
      <span class="fnode-b"${id === "receipt" ? ' id="flow-receipt-body"' : ""}>${esc(s.body)}</span>
    </button>`;
  };

  root.innerHTML = `
    <div class="flow-ctl">
      <button type="button" id="flow-walk">Walk me through it</button>
      <button type="button" id="flow-play" class="cta">Replay the run</button>
      <button type="button" id="flow-speed" title="replay speed">1×</button>
      <button type="button" id="flow-jump">Jump to blocked</button>
      <span class="hud" id="flow-status">Right arrow · next step</span>
    </div>
    <div class="flow-board vflow" id="flow-board">
      ${node("mail", 0)}${down()}
      ${node("gmail", 1)}${down()}
      ${node("reader", 2)}${down()}
      ${node("agent", 3)}${down()}
      ${node("master", 4)}
      <div class="varrow vm-in" aria-hidden="true"><span>into the VM</span></div>
      <div class="vm" id="flow-vm">
        <p class="vm-k" id="flow-vm-k">Inside the Intel TDX VM</p>
        <p class="vm-note" id="flow-vm-note">The harness decides here. The signing key is generated in this VM, kept in memory, and bound into the hardware quote. On-chain registration of the key is pending.</p>
        <button type="button" class="fnode" data-step="harness" data-goto="ledger" style="--i:5">
          <span class="fnode-k">${esc(STEP_BY_ID.harness.kicker)}</span>
          <span class="fnode-t">${esc(STEP_BY_ID.harness.title)}</span>
          <span class="rules">${RULES.map((r) => `<span class="rule" data-rule="${r}">${esc(r)}</span>`).join("")}<span class="rule live-rule" data-rule="email_auth">email_auth</span><span class="rule live-rule" data-rule="invoice_from_carrier_domain">invoice_from_carrier_domain</span></span>
          <span class="fnode-b">${esc(STEP_BY_ID.harness.body)}</span>
        </button>
        <div class="vsplit">
          <div class="vbranch ok">
            ${down()}
            ${node("allowed", 6)}
          </div>
          <div class="vbranch bad">
            ${down("stop")}
            ${node("blocked", 7)}
            <p class="vstop">Nothing is paid</p>
          </div>
        </div>
        ${down()}
        ${node("receipt", 9)}
      </div>
      ${down()}
      <div class="vsplit">
        <div class="vbranch ok">${node("usdc", 8)}</div>
        <div class="vbranch bad">${node("anchored", 14)}</div>
      </div>
      ${down()}
      <p class="vlabel">This published run, in chain order. Each hash is the one stored with that receipt.</p>
      <div id="flow-receipts"></div>
      ${down()}
      ${node("chain", 10)}${down()}
      ${node("solana", 11)}${down()}
      ${node("page", 12)}${down()}
      ${node("recheck", 13)}
      <span id="flow-walker" hidden></span>
    </div>
    <p class="flow-legend">Read top to bottom. The frame is the Intel TDX VM: the harness decides there, and the receipt is signed there. Outside the frame, an ALLOWED pay is one devnet transaction with the USDC transfer and the memo. A BLOCKED receipt is anchored and nothing is paid. Click a receipt to open it in the ledger. Dots in the devnet cards are live reads: green only when this browser sees it on-chain, grey means pending.</p>
    <p class="flow-explain" id="flow-explain" aria-live="polite">Hover any stage, or press Walk me through it. Right arrow moves to the next step.</p>
    <p class="flow-note">This published run replayed scripted agent calls. On-chain key registration (AttestedSignerAccount) is pending.</p>
    <p class="flow-note" id="flow-mode" hidden></p>
    <p class="hud flow-live-label">Checked live on Solana devnet</p>
    <div class="flow-lane" id="flow-live"></div>
    <ol class="flow-steps" id="flow-steps"></ol>`;
  const $ = (s: string) => root.querySelector(s) as HTMLElement;

  function paintWalk() {
    const current = step >= 0 ? STEPS[step] : null;
    root.querySelectorAll<HTMLElement>("[data-step]").forEach((el) => {
      const i = STEPS.findIndex((s) => s.id === el.dataset.step);
      el.classList.toggle("walk", !!current && el.dataset.step === current.id);
      el.classList.toggle("seen", !!current && i >= 0 && i < step);
    });
    if (!current) {
      $("#flow-walker").hidden = true;
      return;
    }
    $("#flow-explain").textContent = current.explain;
    $("#flow-status").textContent = `STEP ${step + 1}/${STEPS.length} · ${current.title}`;
    const walker = $("#flow-walker");
    walker.classList.toggle("bad", current.cls === "path-bad");
    if (ctx.reducedMotion) { walker.hidden = true; return; }
    const board = $("#flow-board");
    const nodeEl = root.querySelector<HTMLElement>(`[data-step="${current.id}"]`);
    if (!nodeEl) return;
    const was = !walker.hidden;
    const br = board.getBoundingClientRect();
    const nr = nodeEl.getBoundingClientRect();
    walker.hidden = false;
    if (!was) walker.style.transition = "none";
    walker.style.transform = `translate(${nr.left - br.left + nr.width / 2}px, ${nr.top - br.top + 18}px)`;
    if (!was) { walker.getBoundingClientRect(); walker.style.transition = ""; }
  }

  function focusStep(id: string, jumpToSection: boolean) {
    const i = STEPS.findIndex((s) => s.id === id);
    if (i < 0) return;
    if (replaying) stopReq = true;
    step = i;
    paintWalk();
    const behavior = ctx.reducedMotion ? "auto" : "smooth";
    if (jumpToSection) document.getElementById(STEPS[i].goto)?.scrollIntoView({ behavior, block: "start" });
    else root.querySelector<HTMLElement>(`[data-step="${id}"]`)?.scrollIntoView({ behavior, block: "nearest" });
  }

  function nextWalk() {
    focusStep(STEPS[(step + 1) % STEPS.length].id, false);
  }

  const HASH = /^[0-9a-f]{64}$/i;
  const TX = /^[1-9A-HJ-NP-Za-km-z]{32,128}$/;
  function paintReceipts() {
    const rows = ctx.rows();
    const sig = rows.map((r) => [r.line, r.decision, r.hash ?? "", r.tool, r.anchorTx ?? "", r.failed ? 1 : 0, r.amount ?? ""].join("\u001f")).join("\n");
    if (sig === receiptSig) return;
    receiptSig = sig;
    const box = $("#flow-receipts");
    if (!box) return;
    if (!rows.length) {
      box.innerHTML = `<p class="flow-note">Receipts appear here once the file has loaded.</p>`;
      return;
    }
    box.innerHTML = rows.map((r, i) => {
      const hash = r.hash && HASH.test(r.hash) ? r.hash : "unreadable";
      const tx = r.anchorTx && TX.test(r.anchorTx) ? r.anchorTx : null;
      const cls = r.failed || r.decision === "BLOCKED" ? "path-bad" : r.decision === "HELD" ? "side" : r.decision === "ALLOWED" ? "path-ok" : "";
      const link = i < rows.length - 1 ? down(r.failed ? "bad" : "") : "";
      const anchor = tx ? `<span class="rcpt-tx" title="${esc(tx)}">anchor ${esc(tx.slice(0, 8))}…${esc(tx.slice(-8))}</span>` : "";
      return `<button type="button" class="fnode rcpt ${cls}" data-receipt="${i}" title="${esc(hash)}">
        <span class="fnode-k"><span>#${r.line}</span> <span class="rcpt-d ${esc(r.decision.toLowerCase())}">${esc(r.decision)}</span> <span class="rcpt-tool">${esc(r.tool)}</span></span>
        <code class="rcpt-hash">${esc(hash)}</code>
        ${r.amount ? `<span class="fnode-b">${esc(r.amount)}</span>` : ""}
        ${anchor}
      </button>${link}`;
    }).join("");
  }

  function draw() {
    const a = ctx.attestation(), rows = ctx.rows();
    paintReceipts();
    const vm = $("#flow-vm"), vmK = $("#flow-vm-k"), vmNote = $("#flow-vm-note");
    if (vm && vmK && vmNote) {
      vm.classList.toggle("is-tdx", !!a && !a.mock);
      vm.classList.toggle("is-mock", !!a && a.mock);
      if (!a) {
        vmK.textContent = "Signer boundary";
        vmNote.textContent = "No attestation file loaded.";
      } else if (a.mock) {
        vmK.textContent = "Mock signer · normal host";
        vmNote.textContent = "This file is not a hardware VM. The key was not generated in Intel TDX.";
      } else {
        vmK.textContent = "Inside the Intel TDX VM";
        vmNote.textContent = "The harness decides here. The signing key is generated in this VM, kept in memory, and bound into the hardware quote. On-chain registration of the key is pending.";
      }
    }
    const receiptBody = $("#flow-receipt-body");
    if (receiptBody) {
      receiptBody.textContent = !a
        ? "No attestation file loaded."
        : a.mock
          ? "Mock signer on a normal host. Not a hardware key."
          : "Key generated inside the Intel TDX VM and bound in the hardware quote REPORT_DATA. On-chain registration (AttestedSignerAccount) is pending.";
    }
    const modeEl = $("#flow-mode");
    if (modeEl) {
      modeEl.hidden = mode !== "cheque";
      modeEl.textContent = mode === "cheque" ? "Pay path on this run: a single-use cheque that expires in about 60 seconds." : "";
    }
    const liveRoot = $("#flow-live");
    if (liveRoot) {
      liveRoot.innerHTML = SUB.map((k) => {
        const L = live[k];
        const line2 = L.href
          ? `<a href="${esc(L.href)}" target="_blank" rel="noopener">${esc(L.l2 || "explorer")} ↗</a>`
          : `<span class="dim">${esc(L.l2)}</span>`;
        return `<div class="fnode live" data-explain="${k}">
          <span class="fnode-k"><i class="live-dot ${L.dot}"></i>${esc(LIVE_TITLE[k])}</span>
          <span class="fnode-t${L.dot === "fail" ? " bad-text" : ""}">${esc(L.l1)}</span>
          <span class="fnode-b">${line2}</span>
        </div>`;
      }).join("");
    }
    const bad = rows.filter((r) => r.failed).length;
    const boundary = !a ? "NO ATTESTATION FILE" : a.mock ? "MOCK · normal host" : `INTEL TDX VM · attested key ${short(a.signer_pubkey)}`;
    $("#flow-steps").innerHTML = [
      ...STEPS.map((s) => s.explain),
      `HARNESS + SIGNER (${boundary}): ${RULES.length} deterministic rules decide; every decision is signed and hash-chained.`,
      ...SUB.map((k) => `${LIVE_TITLE[k]}: ${live[k].l1} ${live[k].l2}`),
      `THIS PAGE: ${rows.length - bad}/${rows.length} receipts verify locally.`,
    ].map((s) => `<li>${esc(s)}</li>`).join("");
  }

  // ---------- live devnet status ----------
  async function liveChecks() {
    const a = ctx.attestation(), rows = ctx.rows();
    const key = JSON.stringify([cfg?.program_id, mode, a?.signer_pubkey, rows.map((r) => `${r.hash}${r.failed}`).join()]);
    if (key === lastRun) return;
    lastRun = key;
    const jobs: Promise<void>[] = [];
    // a. Confidential Compute verifier
    jobs.push((async () => {
      if (!a) { live.cc = { dot: "pending", l1: "no attestation file", l2: "" }; return; }
      const pda = findPda([utf8ToBytes("attested_signer_v2"), bs58.decode(a.signer_pubkey)], CC_VERIFIER);
      const info = await acct(ctx.rpc, pda);
      const ch = a.challenge_tx ? `challenge issued ${short(a.challenge_tx)}` : a.challenge ? "challenge issued (offline)" : "no challenge issued";
      live.cc = info && info.owner === CC_VERIFIER
        ? { dot: "ok", l1: "attested signer PDA registered", l2: `${ch} · PDA ${short(pda)}`, href: ex("address", pda) }
        : { dot: "pending", l1: `signer PDA not registered${a.mock ? " (mock key)" : ""}`, l2: a.challenge_tx ? `${ch}` : `${ch} · PDA ${short(pda)}`, href: a.challenge_tx ? ex("tx", a.challenge_tx) : undefined };
    })().catch((e) => { live.cc = { dot: "pending", l1: "devnet unreachable", l2: String(e.message).slice(0, 40) }; }));
    // b + c. Manifest program + vault (T13)
    jobs.push((async () => {
      if (!cfg) {
        live.prog = { dot: "pending", l1: "pending: program not deployed yet", l2: "sig · chain · payee · cap · double pay" };
        live.vault = { dot: "pending", l1: "pending: no program vault yet", l2: "USDC held by a PDA, no human key" };
        return;
      }
      const p = await acct(ctx.rpc, cfg.program_id);
      if (!p || !p.executable) { live.prog = { dot: "fail", l1: `program ${short(cfg.program_id)} not found / not executable`, l2: "", href: ex("address", cfg.program_id) }; }
      else if (!cfg.state_account) { live.prog = { dot: "pending", l1: "program deployed; no state account configured", l2: `program ${short(cfg.program_id)}`, href: ex("address", cfg.program_id) }; }
      else {
        const st = await acct(ctx.rpc, cfg.state_account);
        if (!st || st.owner !== cfg.program_id) live.prog = { dot: "fail", l1: "state account missing or not owned by the program", l2: short(cfg.state_account), href: ex("address", cfg.state_account) };
        else {
          const raw = Uint8Array.from(atob(st.data[0]), (c) => c.charCodeAt(0)), off = cfg.last_receipt_hash_offset ?? 8;
          onchainHead = hex(raw.subarray(off, off + 32));
          const last = [...rows].reverse().find((r) => r.hash);
          const intact = rows.every((r) => !r.failed);
          const match = !!last && last.hash === onchainHead && intact;
          live.prog = match
            ? { dot: "ok", l1: `chain head matches on-chain ${onchainHead.slice(0, 10)}…`, l2: `program ${short(cfg.program_id)}`, href: ex("address", cfg.state_account) }
            : { dot: "fail", l1: `chain head MISMATCH: on-chain ${onchainHead.slice(0, 10)}…${intact ? "" : " (local chain broken)"}`, l2: `local head ${last?.hash?.slice(0, 10) ?? "?"}…`, href: ex("address", cfg.state_account) };
        }
      }
      if (!cfg.vault) live.vault = { dot: "pending", l1: "pending: vault address not configured", l2: "" };
      else {
        const v = await acct(ctx.rpc, cfg.vault);
        if (!v) live.vault = { dot: "fail", l1: "vault account not found", l2: short(cfg.vault), href: ex("address", cfg.vault) };
        else {
          const bal = await rpc(ctx.rpc, "getTokenAccountBalance", [cfg.vault]).catch(() => null);
          const owned = v.owner === cfg.program_id || v.owner === "TokenkegQfeZyiNwAJbNbGqPFXCWuBvf9Ss623VQ5DA";
          live.vault = { dot: owned ? "ok" : "fail", l1: bal ? `balance ${Number(bal.value.uiAmountString).toLocaleString("en-US")} USDC` : "balance n/a", l2: `vault ${short(cfg.vault)}`, href: ex("address", cfg.vault) };
        }
      }
    })().catch((e) => { live.prog = { dot: "pending", l1: "devnet unreachable", l2: String(e.message).slice(0, 40) }; }));
    // d. memo receipts + transfers
    jobs.push((async () => {
      const anchored = rows.filter((r) => r.anchorTx);
      if (!anchored.length) { live.memo = { dot: "pending", l1: `0/${rows.length} anchored (offline run, CHAIN=off)`, l2: "" }; return; }
      const latest = anchored[anchored.length - 1].anchorTx!;
      const st = (await rpc(ctx.rpc, "getSignatureStatuses", [[latest], { searchTransactionHistory: true }]))?.value?.[0];
      live.memo = st && !st.err
        ? { dot: "ok", l1: `${anchored.length}/${rows.length} receipts anchored · latest confirmed`, l2: `latest ${short(latest, 6)}`, href: ex("tx", latest) }
        : { dot: "fail", l1: `latest anchor tx ${st ? "failed" : "not found"} on devnet`, l2: short(latest, 6), href: ex("tx", latest) };
    })().catch((e) => { live.memo = { dot: "pending", l1: "devnet unreachable", l2: String(e.message).slice(0, 40) }; }));
    await Promise.all(jobs);
    draw();
  }

  // ---------- replay (highlights the decision cards; same row + counter hooks as before) ----------
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms / speed));
  function clearReplay() {
    root.querySelectorAll(".rule").forEach((el) => el.classList.remove("hit"));
    root.querySelectorAll(".fnode, [data-receipt]").forEach((el) => el.classList.remove("replay", "replay-bad"));
  }
  async function replay() {
    if (replaying) { stopReq = true; return; }
    replaying = true; stopReq = false;
    step = -1;
    paintWalk();
    $("#flow-play").textContent = "Stop";
    const rows = ctx.rows(), n = { ALLOWED: 0, BLOCKED: 0, HELD: 0 };
    ctx.tick(n);
    for (let i = 0; i < rows.length && !stopReq; i++) {
      const r = rows[i];
      const fast = jump && r.decision !== "BLOCKED" && !r.failed;
      ctx.onActive(i);
      clearReplay();
      if (r.rule) root.querySelector(`[data-rule="${r.rule}"]`)?.classList.add("hit");
      const blocked = r.failed || r.decision === "BLOCKED";
      const focus = blocked ? "blocked" : r.decision === "ALLOWED" ? "allowed" : "harness";
      root.querySelector(`[data-step="${focus}"]`)?.classList.add(blocked ? "replay-bad" : "replay");
      if (r.decision === "ALLOWED") root.querySelector('[data-step="usdc"]')?.classList.add("replay");
      else if (blocked) root.querySelector('[data-step="anchored"]')?.classList.add("replay-bad");
      const shown = root.querySelector<HTMLElement>(`[data-receipt="${i}"]`);
      shown?.classList.add(blocked ? "replay-bad" : "replay");
      shown?.scrollIntoView({ behavior: ctx.reducedMotion ? "auto" : "smooth", block: "center" });
      $("#flow-status").textContent = `RECEIPT ${r.line}/${rows.length} · ${r.tool}${r.amount ? ` ${r.amount}` : ""}`;
      $("#flow-explain").textContent = r.failed
        ? `Check failed: ${r.failedCheck ?? "verification"}.`
        : r.decision === "ALLOWED"
          ? `ALLOWED${r.amount ? ` · ${r.amount}` : ""}.`
          : `${r.decision}${r.rule ? ` · ${r.rule}` : ""}${r.ruleDetail ? ` — ${r.ruleDetail}` : ""}.`;
      if (r.decision in n) n[r.decision as keyof typeof n]++;
      ctx.tick({ ...n });
      if (jump && (r.decision === "BLOCKED" || r.failed)) { jump = false; $("#flow-jump").classList.remove("on"); speed = 1; $("#flow-speed").textContent = "1×"; }
      await sleep(fast ? 40 : 280);
    }
    clearReplay();
    $("#flow-status").textContent = stopReq ? "STOPPED" : `REPLAYED ${rows.length} RECEIPTS`;
    ctx.onActive(null); ctx.tick(null);
    replaying = false; stopReq = false;
    $("#flow-play").textContent = "Replay the run";
  }

  root.addEventListener("click", (ev) => {
    const t = ev.target as Element;
    if (t.closest("#flow-play")) { void replay(); return; }
    if (t.closest("#flow-speed")) { speed = speed === 1 ? 3 : 1; $("#flow-speed").textContent = `${speed}×`; return; }
    if (t.closest("#flow-jump")) { jump = true; $("#flow-jump").classList.add("on"); if (!replaying) void replay(); return; }
    if (t.closest("#flow-walk")) { nextWalk(); return; }
    if (t.closest("a")) return;
    const rcpt = t.closest<HTMLElement>("[data-receipt]");
    if (rcpt?.dataset.receipt != null) { ctx.onOpen(Number(rcpt.dataset.receipt)); return; }
    const stepped = t.closest<HTMLElement>("[data-step]");
    if (stepped?.dataset.step) { focusStep(stepped.dataset.step, true); return; }
    const k = t.closest("[data-explain]")?.getAttribute("data-explain");
    if (k && EXPLAIN[k]) $("#flow-explain").textContent = EXPLAIN[k];
  });
  root.addEventListener("pointerover", (ev) => {
    if (replaying || step >= 0) return;
    const t = ev.target as Element;
    const stepped = t.closest<HTMLElement>("[data-step]");
    if (stepped?.dataset.step && STEP_BY_ID[stepped.dataset.step]) {
      $("#flow-explain").textContent = STEP_BY_ID[stepped.dataset.step].explain;
      return;
    }
    const k = t.closest("[data-explain]")?.getAttribute("data-explain");
    if (k && EXPLAIN[k]) $("#flow-explain").textContent = EXPLAIN[k];
  });
  window.addEventListener("keydown", (ev) => {
    if (ev.key !== "ArrowRight" || ev.altKey || ev.metaKey || ev.ctrlKey || ev.repeat) return;
    const tag = (ev.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (ev.target as HTMLElement | null)?.isContentEditable) return;
    ev.preventDefault();
    nextWalk();
  });
  window.addEventListener("resize", () => { if (step >= 0) paintWalk(); });
  if (ctx.reducedMotion) {
    $("#flow-play").hidden = true;
    $("#flow-speed").hidden = true;
    $("#flow-jump").hidden = true;
    root.classList.add("static");
  }

  void (async () => { [cfg, mode] = await Promise.all([programCfg(), payMode()]); draw(); void liveChecks(); })();
  return { update() { if (!replaying) draw(); void liveChecks(); } };
}
