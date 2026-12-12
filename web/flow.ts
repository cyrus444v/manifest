// "00 How it works": live flow diagram (inline SVG) + "Replay the run" animation.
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
  onActive(i: number | null): void; tick(n: { ALLOWED: number; BLOCKED: number; HELD: number } | null): void;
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

// ---------- layout (viewBox units) ----------
const W = 1180, H = 470, MID = 250;
const ST = {
  inbox: { x: 0, y: 160, w: 120, h: 180 },
  agent: { x: 182, y: 160, w: 132, h: 180 },
  harness: { x: 392, y: 70, w: 250, h: 360 },
  sol: { x: 712, y: 18, w: 322, h: 440 },
  page: { x: 1088, y: 160, w: 92, h: 180 },
};
const SUB = ["cc", "prog", "vault", "memo"] as const;
const subBox = (i: number) => ({ x: ST.sol.x + 14, y: ST.sol.y + 40 + i * 101, w: ST.sol.w - 28, h: 91 });

export function initFlow(root: HTMLElement, ctx: FlowCtx) {
  const live: Record<(typeof SUB)[number], Live> = {
    cc: { dot: "pending", l1: "checking devnet…", l2: "" },
    prog: { dot: "pending", l1: "checking…", l2: "" },
    vault: { dot: "pending", l1: "checking…", l2: "" },
    memo: { dot: "pending", l1: "checking…", l2: "" },
  };
  let cfg: ProgramCfg = null, mode: string | null = null, onchainHead: string | null = null, lastRun = "";
  let replaying = false, speed = 1, jump = false, stopReq = false;

  root.innerHTML = `
    <div class="flow-head">
      <div class="flow-ctl">
        <button id="flow-play" class="cta">Replay the run</button>
        <button id="flow-speed" title="replay speed">1×</button>
        <button id="flow-jump">Jump to blocked</button>
        <span class="hud" id="flow-status"></span>
      </div>
    </div>
    <div class="flow-svg"><svg id="flow" viewBox="0 0 ${W} ${H}" role="img" aria-label="Flow: inbox, agent, harness and signer, Solana devnet, this page"></svg></div>
    <p class="flow-explain hud" id="flow-explain">Click any stage to see what it proves.</p>
    <ol class="flow-steps" id="flow-steps"></ol>`;
  const svg = root.querySelector("#flow") as SVGSVGElement;
  const $ = (s: string) => root.querySelector(s) as HTMLElement;

  function box(id: string, b: { x: number; y: number; w: number; h: number }, title: string, lines: string[], cls = "") {
    return `<g class="stage ${cls}" data-explain="${id}" id="st-${id}" tabindex="0">
      <rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="8" />
      <text class="t-eyebrow" x="${b.x + 14}" y="${b.y + 24}">${esc(title)}</text>
      ${lines.map((l, i) => `<text class="t-line ${i === lines.length - 1 && cls.includes("warn") ? "t-warn" : ""}" x="${b.x + 14}" y="${b.y + 52 + i * 20}">${esc(l)}</text>`).join("")}
    </g>`;
  }
  function arrow(x1: number, x2: number, label: string, id: string) {
    return `<g class="arrow" id="ar-${id}"><line x1="${x1 + 4}" y1="${MID}" x2="${x2 - 8}" y2="${MID}" marker-end="url(#ah)" />
      <text class="t-arrow" x="${(x1 + x2) / 2}" y="${MID - 10}" text-anchor="middle">${esc(label)}</text></g>`;
  }

  function draw() {
    const a = ctx.attestation(), rows = ctx.rows();
    const tdx = !!a && !a.mock;
    const boundary = !a ? "NO ATTESTATION FILE" : tdx ? `INTEL TDX VM · attested key ${short(a.signer_pubkey)}` : "MOCK · normal host";
    const hb = ST.harness;
        const subs = SUB.map((k, i) => {
      const b = subBox(i), L = live[k];
      const title = ({ cc: "a // CONFIDENTIAL COMPUTE VERIFIER", prog: "b // MANIFEST PROGRAM (T13)", vault: "c // VAULT (PROGRAM PDA)", memo: "d // MEMO RECEIPTS + USDC" } as const)[k];
      return `<g class="sub" data-explain="${k}" id="sub-${k}" tabindex="0">
        <rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="6" />
        <circle class="dot ${L.dot}" cx="${b.x + 16}" cy="${b.y + 20}" r="5" />
        <text class="t-sub" x="${b.x + 30}" y="${b.y + 24}">${title}</text>
        <text class="t-line ${L.dot === "fail" ? "t-bad" : ""}" x="${b.x + 16}" y="${b.y + 50}">${esc(L.l1)}</text>
        ${L.href ? `<a href="${esc(L.href)}" target="_blank" rel="noopener"><text class="t-link" x="${b.x + 16}" y="${b.y + 72}">${esc(L.l2)} ↗</text></a>` : `<text class="t-dim" x="${b.x + 16}" y="${b.y + 72}">${esc(L.l2)}</text>`}
      </g>`;
    }).join("");
    svg.innerHTML = `
      <defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#8c8c8c"/></marker></defs>
      ${arrow(ST.inbox.x + ST.inbox.w, ST.agent.x, "reads", "1")}
      ${arrow(ST.agent.x + ST.agent.w, hb.x + 18, "proposes", "2")}
      ${arrow(hb.x + hb.w, ST.sol.x, mode === "cheque" ? "cheque" : "signed tx", "3")}
      ${mode === "cheque" ? `<text class="t-arrow" x="${(hb.x + hb.w + ST.sol.x) / 2}" y="${MID + 22}" text-anchor="middle">single-use</text><text class="t-arrow" x="${(hb.x + hb.w + ST.sol.x) / 2}" y="${MID + 36}" text-anchor="middle">expires ~60s</text>` : ""}
      ${arrow(ST.sol.x + ST.sol.w, ST.page.x, "reads", "4")}
      ${box("inbox", ST.inbox, "01 // INBOX", ["emails +", "call", "transcripts", "untrusted"], "warn")}
      ${box("agent", ST.agent, "02 // AGENT", ["Claude", "proposes tool", "calls only", "can be fooled"], "warn")}
      <g class="boundary ${tdx ? "tdx" : "mock"}" data-explain="harness">
        <rect x="${hb.x}" y="${hb.y}" width="${hb.w}" height="${hb.h}" rx="10" />
        <text class="t-bound" x="${hb.x + 12}" y="${hb.y - 8}">${esc(boundary)}</text>
      </g>
      <g class="stage" data-explain="harness" id="st-harness" tabindex="0">
        <rect x="${hb.x + 18}" y="${hb.y + 18}" width="${hb.w - 36}" height="${hb.h - 36}" rx="8" />
        <text class="t-eyebrow" x="${hb.x + 32}" y="${hb.y + 44}">03 // HARNESS + SIGNER</text>
        ${RULES.map((r, i) => `<text class="t-rule" id="rule-${r}" x="${hb.x + 32}" y="${hb.y + 70 + i * 22}">${r}</text>`).join("")}
        <text class="t-verdict" id="verdict" x="${hb.x + hb.w / 2}" y="${hb.y + hb.h - 28}" text-anchor="middle"></text>
      </g>
      <g class="solbox"><rect x="${ST.sol.x}" y="${ST.sol.y}" width="${ST.sol.w}" height="${ST.sol.h}" rx="10" />
        <text class="t-eyebrow" x="${ST.sol.x + 14}" y="${ST.sol.y + 26}">04 // SOLANA DEVNET</text></g>
      ${subs}
      ${box("page", ST.page, "05 // PAGE", ["recomputes", "hash, sig,", "chain;", "reads devnet"])}
      <g id="token" opacity="0"><circle r="9" class="tok-glow" /><circle r="5" class="tok" /><text id="tok-label" class="t-tok" y="-16" text-anchor="middle"></text></g>`;
    const bad = rows.filter((r) => r.failed).length;
    $("#flow-steps").innerHTML = [
      `INBOX: emails and call transcripts, untrusted input.`,
      `AGENT: Claude proposes ${rows.length} tool calls; it can be fooled.`,
      `HARNESS + SIGNER (${esc(boundary)}): ${RULES.length} deterministic rules decide; every decision is signed and hash-chained.`,
      ...SUB.map((k) => `SOLANA ${k === "cc" ? "verifier" : k === "prog" ? "Manifest program" : k === "vault" ? "vault" : "memo receipts"}: ${esc(live[k].l1)} ${esc(live[k].l2)}`),
      `THIS PAGE: ${rows.length - bad}/${rows.length} receipts verify locally.`,
    ].map((s) => `<li>${s}</li>`).join("");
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

  // ---------- replay ----------
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms / speed));
  const center = (b: { x: number; y: number; w: number; h: number }) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
  async function move(to: { x: number; y: number }, ms: number) {
    const tok = svg.querySelector("#token") as SVGGElement;
    const m = /translate\(([-\d.]+),([-\d.]+)\)/.exec(tok.getAttribute("transform") ?? "") ?? [0, String(to.x), String(to.y)];
    const fx = Number(m[1]), fy = Number(m[2]), t0 = performance.now(), dur = ms / speed;
    await new Promise<void>((res) => {
      const step = (now: number) => {
        const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
        tok.setAttribute("transform", `translate(${fx + (to.x - fx) * e},${fy + (to.y - fy) * e})`);
        k < 1 ? requestAnimationFrame(step) : res();
      };
      requestAnimationFrame(step);
    });
  }
  async function replay() {
    if (replaying) { stopReq = true; return; }
    replaying = true; stopReq = false;
    $("#flow-play").textContent = "Stop";
    draw();
    const rows = ctx.rows(), n = { ALLOWED: 0, BLOCKED: 0, HELD: 0 };
    const tok = svg.querySelector("#token") as SVGGElement, label = svg.querySelector("#tok-label") as SVGTextElement;
    const verdict = svg.querySelector("#verdict") as SVGTextElement;
    ctx.tick(n);
    for (let i = 0; i < rows.length && !stopReq; i++) {
      const r = rows[i];
      const fast = jump && r.decision !== "BLOCKED" && !r.failed;
      const sp = fast ? 12 : 1;
      ctx.onActive(i);
      verdict.textContent = ""; svg.querySelectorAll(".t-rule").forEach((el) => el.classList.remove("hit"));
      $("#flow-status").textContent = `RECEIPT ${r.line}/${rows.length} // ${r.tool}`;
      tok.setAttribute("class", "");
      tok.setAttribute("opacity", "1");
      label.textContent = `#${r.line} ${r.tool}`;
      tok.setAttribute("transform", `translate(${center(ST.inbox).x},${MID})`);
      await move({ x: center(ST.agent).x, y: MID }, 220 / sp);
      await move({ x: center(ST.harness).x, y: MID }, 220 / sp);
      // harness decides
      const cls = r.failed ? "fail" : r.decision.toLowerCase();
      tok.setAttribute("class", cls);
      svg.querySelectorAll(".t-rule").forEach((el) => el.classList.remove("hit"));
      if (r.rule) svg.querySelector(`#rule-${r.rule}`)?.classList.add("hit");
      verdict.textContent = r.failed ? `✗ ${r.failedCheck ?? "check"} failed` : r.decision === "ALLOWED" ? "ALLOWED" : `${r.decision} · ${r.rule ?? ""}`;
      verdict.setAttribute("class", `t-verdict ${cls}`);
      label.textContent = `#${r.line} ${r.tool}${r.amount ? ` ${r.amount}` : ""}`;
      if (r.decision in n) n[r.decision as keyof typeof n]++;
      ctx.tick({ ...n });
      if (jump && (r.decision === "BLOCKED" || r.failed)) { jump = false; $("#flow-jump").classList.remove("on"); speed = 1; $("#flow-speed").textContent = "1×"; }
      await sleep(fast ? 20 : 260);
      // to Solana: program block if configured, else memo block; offline receipts fade out
      if (r.anchorTx) {
        await move(center(subBox(cfg ? 1 : 3)), 200 / sp);
      } else {
        label.textContent = `#${r.line} offline`;
        await move({ x: ST.sol.x + 30, y: MID }, 160 / sp);
        tok.setAttribute("opacity", "0.25");
        await sleep(fast ? 10 : 60);
      }
      tok.setAttribute("opacity", "1");
      await move({ x: center(ST.page).x, y: MID }, 180 / sp);
      label.textContent = r.failed ? `#${r.line} ✗ TAMPERED` : `#${r.line} ✓ verified`;
      await sleep(fast ? 10 : 120);
    }
    tok.setAttribute("opacity", "0");
    $("#flow-status").textContent = stopReq ? "STOPPED" : `REPLAYED ${rows.length} RECEIPTS`;
    svg.querySelectorAll(".t-rule").forEach((el) => el.classList.remove("hit"));
    ctx.onActive(null); ctx.tick(null);
    replaying = false; stopReq = false;
    $("#flow-play").textContent = "Replay the run";
  }

  root.addEventListener("click", (ev) => {
    const t = ev.target as Element;
    if (t.closest("#flow-play")) return void replay();
    if (t.closest("#flow-speed")) { speed = speed === 1 ? 3 : 1; $("#flow-speed").textContent = `${speed}×`; return; }
    if (t.closest("#flow-jump")) { jump = true; $("#flow-jump").classList.add("on"); if (!replaying) void replay(); return; }
    const k = t.closest("[data-explain]")?.getAttribute("data-explain");
    if (k && EXPLAIN[k]) $("#flow-explain").textContent = EXPLAIN[k];
  });
  if (ctx.reducedMotion) { $("#flow-play").setAttribute("hidden", ""); $("#flow-speed").setAttribute("hidden", ""); $("#flow-jump").setAttribute("hidden", ""); root.classList.add("static"); }

  void (async () => { [cfg, mode] = await Promise.all([programCfg(), payMode()]); draw(); void liveChecks(); })();
  return { update() { if (!replaying) draw(); void liveChecks(); } };
}
