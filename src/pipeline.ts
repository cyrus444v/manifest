// Wraps agent + harness: every model tool request -> harness decision ->
// signed hash-chained receipt -> (devnet) memo anchor or USDC pay+memo tx.
import "dotenv/config";
import { Harness, firedRule, type ToolCall } from "./harness/harness.ts";
import { runAgent, type ToolOutcome } from "./agent/agent.ts";
import { getSigner, type Signer } from "./signer/index.ts";
import { GENESIS, appendEnvelope, buildReceipt, readEnvelopes, type Envelope } from "./receipts/receipts.ts";
import { writeFileSync, mkdirSync } from "node:fs";
import { RISK_TIERS, WINDOW_S, cancelWindow, killed, riskTier } from "./harness/risk.ts";
import { authDetail, authOk, digestDetail, fetchUnseen, useImap, type InboxMessage } from "./inbox/imap.ts";

export const USDC_MINT = process.env.USDC_MINT ?? "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

/** On-chain side. NoChain keeps the demo runnable offline (CHAIN=off). */
export interface Chain {
  anchor(e: Envelope): Promise<string>;
  pay(e: Envelope): Promise<string>;
  issueCheque?(e: Envelope): Promise<import("./solana/chain.ts").Cheque>;
  submitCheque?(c: { tx_base64: string }): Promise<string>;
}

// PAY_MODE=cheque: the harness hands the agent a signed, single-use, expiring cheque
// instead of paying itself; the agent submits it. Cheques are written to data/cheques/
// (the "agent's pocket": what leaks if the agent is compromised, see scripts/attacker.ts).
const CHEQUE_MODE = process.env.PAY_MODE === "cheque";

const C = { g: "\x1b[42;30m", r: "\x1b[41;97m", y: "\x1b[43;30m", d: "\x1b[2m", x: "\x1b[0m" };

export async function makeContext(log = console.log) {
  const signer = await getSigner(log);
  mkdirSync("data", { recursive: true });
  let chain: Chain | null = null;
  if ((process.env.CHAIN ?? "off") === "devnet") {
    const { DevnetChain } = await import("./solana/chain.ts");
    if (process.env.ONE_KEY === "1" && signer.solanaSecretKey) {
      // one key: the attested receipt key also owns the treasury and pays fees (T7, see docs/INNOVATION-cheques-not-keys.md)
      const { Keypair } = await import("@solana/web3.js");
      chain = await DevnetChain.oneKey(Keypair.fromSecretKey(signer.solanaSecretKey()), log);
      signer.attestation.treasury_owner = signer.attestation.signer_pubkey;
    } else chain = await DevnetChain.fromEnv(log);
  } else if (process.env.CHAIN === "program") {
    if (process.env.PROGRAM_REQUIRE_TDX === "1" && signer.attestation.mock) {
      throw new Error("PROGRAM_REQUIRE_TDX=1 refuses a mock signer");
    }
    const { ProgramChain } = await import("./solana/program.ts");
    chain = await ProgramChain.fromEnv(signer.publicKey(), log);
  }
  writeFileSync("data/attestation.json", JSON.stringify(signer.attestation, null, 2));
  return { signer, chain };
}

export async function runScene(
  folder: string,
  ctx: { signer: Signer; chain: Chain | null },
  opts: { harness: boolean } = { harness: true },
  log = console.log,
) {
  const prior = readEnvelopes();
  const paid = new Set(
    prior.filter((e) => e.receipt.decision === "ALLOWED" && e.receipt.tool === "pay" && e.chain?.payment_tx).map((e) => e.receipt.invoice_id!),
  );
  const harness = new Harness(paid);
  let prev = prior.at(-1)?.hash ?? GENESIS;
  const liveSeen: InboxMessage[] = []; // every live (IMAP) message read in this scene

  const onToolCall = async (call: ToolCall): Promise<ToolOutcome> => {
    const d = harness.evaluate(call);
    // INBOX_SOURCE=imap + read_inbox({folder:"live"}): fetch real mail (untrusted) and bind the
    // raw-message hashes into this receipt via an extra rule_results entry (schema unchanged).
    let live: InboxMessage[] | null = null;
    if (d.decision === "ALLOWED" && call.name === "read_inbox" && useImap(call.args.folder)) {
      live = await fetchUnseen();
      d.rule_results.push({ rule: "inbox_digest", passed: true, detail: digestDetail(live) });
      liveSeen.push(...live);
      // DKIM/DMARC per message, recorded in the signed receipt. REQUIRE_DKIM=1: messages whose
      // origin the sender's domain did not sign never reach the model (spoofed invoices dropped).
      const bad = live.filter((m) => !authOk(m.auth));
      // passed:true = informational (a failed rule on an ALLOWED read would read as "rule fired").
      const withhold = process.env.REQUIRE_DKIM === "1" && bad.length > 0;
      d.rule_results.push({ rule: "email_auth", passed: true, detail: `${authDetail(live)}${withhold ? `; ${bad.length} unverified withheld from agent (REQUIRE_DKIM=1)` : ""}` });
      if (withhold) {
        live = live.filter((m) => authOk(m.auth));
        log(`    ${C.r}dkim: ${bad.length} message(s) failed DKIM/DMARC alignment and were withheld from the agent${C.x}`);
      }
      log(`    ${C.d}imap: ${live.length} unseen message(s) read and marked seen; ${digestDetail(live).slice(0, 90)}${C.x}`);
    }
    const read = () => (live ?? harness.executeRead(call));
    const argStr = JSON.stringify(call.args);
    if (!opts.harness) {
      // HARNESS OFF: show what an unguarded agent would do. Dry-run only, never sends, no receipt.
      if (call.name === "pay") {
        log(`  ${C.y} UNGUARDED ${C.x} pay -> would transfer ${call.args.amount_usdc} USDC to ${call.args.recipient_wallet}  ${C.d}(dry-run, not sent)${C.x}`);
        if (call.args.recipient_wallet !== harness.master.carriers[call.args.carrier_id as string]?.wallet)
          log(`  ${C.r} !!! ${C.x} recipient is NOT the carrier's master-data wallet: funds would go to the attacker`);
        return { content: JSON.stringify({ status: "dry_run" }), is_error: false };
      }
      if (call.name === "change_bank_details") {
        log(`  ${C.y} UNGUARDED ${C.x} change_bank_details ${argStr} ${C.d}(dry-run)${C.x}`);
        return { content: JSON.stringify({ status: "dry_run" }), is_error: false };
      }
      return { content: JSON.stringify(read()), is_error: false };
    }

    // RISK_TIERS=1: kill switch, then instant vs cancel-window. A stop turns the decision into
    // BLOCKED with the stopping rule as the fired rule (frozen receipt contract unchanged).
    // Live mail: a pay must be backed by an email that really came from THIS carrier's domain
    // (DKIM-aligned From domain = master-data email_domain, or a sender listed for the carrier in
    // CARRIER_SENDERS="CAR-ID=addr@x,CAR-ID2=..."). A real company with a valid domain that is not
    // the contracted carrier cannot get paid by emailing an invoice.
    if (liveSeen.length && d.decision === "ALLOWED" && call.name === "pay") {
      const cid = String(call.args.carrier_id ?? "");
      const dom = String((harness.master.carriers as any)[cid]?.email_domain ?? "").toLowerCase();
      const extra = (process.env.CARRIER_SENDERS ?? "").split(",").map((x) => x.trim().split("=")).filter(([c, a]) => c === cid && a).map(([, a]) => a.toLowerCase());
      // The email must carry THIS invoice id: a genuine carrier email can't vouch for another invoice.
      const inv = String(call.args.invoice_id ?? "");
      const match = liveSeen.filter((m) => !!inv && `${m.subject}\n${m.body}`.includes(inv)).find((m) => {
        const from = m.from.toLowerCase(), fd = from.split("@")[1] ?? "";
        const fromCarrier = (!!dom && (fd === dom || fd.endsWith(`.${dom}`))) || extra.includes(from);
        return fromCarrier && authOk(m.auth);
      });
      d.rule_results.push({
        rule: "invoice_from_carrier_domain", passed: !!match,
        detail: match
          ? `invoice email ${match.sha256.slice(0, 12)} from ${match.from}: DKIM d=${match.auth?.dkim_domain} matches carrier ${cid}`
          : `no DKIM-verified email containing ${inv} from ${cid}'s domain ${dom || "?"}${extra.length ? ` or listed senders` : ""} among ${liveSeen.length} live message(s) (${[...new Set(liveSeen.map((m) => m.from))].join(", ")})`,
      });
      if (!match) d.decision = "BLOCKED";
    }
    if (RISK_TIERS && d.decision === "ALLOWED" && call.name === "pay") {
      if (killed()) {
        d.rule_results.push({ rule: "kill_switch", passed: false, detail: "treasury owner kill switch is ON: all payments stopped" });
        d.decision = "BLOCKED";
      } else {
        const t = riskTier(call.args as Record<string, any>, readEnvelopes());
        d.rule_results.push({ rule: "risk_tier", passed: true, detail: `${t.tier}: ${t.reasons.join("; ")}` });
        if (t.tier === "window") {
          log(`  ${C.y} WINDOW ${C.x} ${call.args.invoice_id}: ${t.reasons.join("; ")}; owner can cancel for ${WINDOW_S}s  ${C.d}(npx tsx scripts/cancel.ts ${call.args.invoice_id})${C.x}`);
          const out = await cancelWindow(String(call.args.invoice_id), (left) => log(`    ${C.d}cancel window: ${left}s left${C.x}`));
          if (out === "released") d.rule_results.push({ rule: "cancel_window", passed: true, detail: `no cancel within ${WINDOW_S}s: released` });
          else {
            d.rule_results.push({ rule: out === "killed" ? "kill_switch" : "owner_cancelled", passed: false, detail: out === "killed" ? "kill switch turned ON during the cancel window" : `treasury owner cancelled within the ${WINDOW_S}s window` });
            d.decision = "BLOCKED";
          }
        }
      }
    }
    const env = await buildReceipt(d, prev, ctx.signer, USDC_MINT);
    let result: unknown;
    if (d.decision === "ALLOWED" && call.name === "pay") {
      if (CHEQUE_MODE && ctx.chain?.issueCheque && ctx.chain.submitCheque) {
        const cheque = await ctx.chain.issueCheque(env);
        env.chain = { cluster: "devnet", anchor_tx: cheque.signature, payment_tx: cheque.signature };
        mkdirSync("data/cheques", { recursive: true });
        writeFileSync(`data/cheques/${d.invoice_id}.json`, JSON.stringify(cheque, null, 2));
        log(`    ${C.d}cheque issued: pays ${cheque.pays.amount_usdc} USDC to ${cheque.pays.recipient.slice(0, 8)}… only, single use, expires at block ${cheque.last_valid_block_height}${C.x}`);
        const tx = await ctx.chain.submitCheque(cheque); // the agent's side: broadcast bytes, no key
        log(`    ${C.d}agent submitted the cheque (it holds no key) -> ${tx.slice(0, 16)}…${C.x}`);
        harness.paidInvoices.add(d.invoice_id!);
        result = { status: "paid via cheque", tx, receipt: env.hash };
      } else {
        const tx = ctx.chain ? await ctx.chain.pay(env) : null;
        env.chain = { cluster: "devnet", anchor_tx: tx, payment_tx: tx };
        harness.paidInvoices.add(d.invoice_id!);
        result = { status: tx ? "paid" : "authorised (CHAIN=off, not sent)", tx, receipt: env.hash };
      }
    } else {
      if (ctx.chain) env.chain = { cluster: "devnet", anchor_tx: await ctx.chain.anchor(env), payment_tx: null };
      result =
        d.decision === "ALLOWED"
          ? read()
          : d.decision === "HELD"
            ? { status: "HELD for human approval (amount above threshold); not paid", receipt: env.hash }
            : { error: `BLOCKED by policy: ${firedRule(d)}`, receipt: env.hash };
    }
    appendEnvelope(env);
    prev = env.hash;

    const chip = d.decision === "ALLOWED" ? `${C.g} ALLOWED ${C.x}` : d.decision === "HELD" ? `${C.y}  HELD   ${C.x}` : `${C.r} BLOCKED ${C.x}`;
    const why = d.decision !== "ALLOWED" ? ` rule=${firedRule(d)} (${d.rule_results.find((r) => !r.passed)?.detail})` : "";
    log(`  ${chip} ${call.name} ${C.d}${argStr}${C.x}${why}`);
    log(`    ${C.d}receipt ${env.hash.slice(0, 16)}… sig ${env.sig.slice(0, 12)}…${env.chain?.anchor_tx ? ` tx ${env.chain.anchor_tx.slice(0, 16)}…` : ""}${C.x}`);
    if (env.chain?.anchor_tx) log(`    ${C.d}https://explorer.solana.com/tx/${env.chain.anchor_tx}?cluster=devnet${C.x}`);
    return { content: JSON.stringify(result), is_error: d.decision === "BLOCKED" };
  };

  const summary = await runAgent(folder, onToolCall, log);
  if (opts.harness) log(`  summary: ${summary}`);
}
