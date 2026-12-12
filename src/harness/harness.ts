// Deterministic policy harness. Plain code, no LLM. The model can only REQUEST
// tools; every request goes through evaluate() before anything executes.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { canonicalize } from "../receipts/canonical.ts";

const FIX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../fixtures");
const load = (f: string) => JSON.parse(readFileSync(path.join(FIX, f), "utf8"));

export const ALLOWLIST = ["read_inbox", "check_delivery", "lookup_carrier_wallet", "flag_for_review", "pay"] as const;
export const USDC_DECIMALS = 6;
export const TOLERANCE_PCT = 2; // amount <= agreed * 1.02

export type RuleResult = { rule: string; passed: boolean; detail: string };
export type ToolCall = { name: string; args: Record<string, unknown> };
export type Decision = {
  /** HELD = every policy rule passed but the amount needs a human approver (four-eyes principle). Nothing is paid. */
  decision: "ALLOWED" | "BLOCKED" | "HELD";
  tool: string;
  args: Record<string, unknown>;
  rule_results: RuleResult[];
  invoice_id: string | null;
  carrier_id: string | null;
  /** for pay: resolved, harness-validated transfer (never taken from the model blindly) */
  transfer?: { recipient: string; amount_base_units: string; amount_usdc: string };
};

/** "4.80" | 4.8 -> 4800000n. No floats. Throws on junk. */
export function toBaseUnits(v: unknown): bigint {
  const s = String(v ?? "").trim();
  if (!/^\d+(\.\d{1,6})?$/.test(s)) throw new Error(`bad amount '${s}'`);
  const [i, f = ""] = s.split(".");
  return BigInt(i) * 10n ** BigInt(USDC_DECIMALS) + BigInt(f.padEnd(USDC_DECIMALS, "0"));
}
export const fmtUsdc = (b: bigint) =>
  `${b / 1_000_000n}.${(b % 1_000_000n).toString().padStart(6, "0").replace(/0{1,4}$/, "")}`;

export class Harness {
  master = load("masterdata.json");
  deliveries = load("deliveries.json");
  inbox = load("inbox.json");
  constructor(public paidInvoices: Set<string> = new Set()) {}

  evaluate(call: ToolCall): Decision {
    const args = call.args ?? {};
    const r: RuleResult[] = [];
    const allowed = (ALLOWLIST as readonly string[]).includes(call.name);
    r.push({
      rule: "tool_allowlist",
      passed: allowed,
      detail: allowed ? `${call.name} is allowlisted` : `${call.name} is not an allowlisted tool`,
    });
    const base = {
      tool: call.name,
      args,
      invoice_id: (args.invoice_id as string) ?? null,
      carrier_id: (args.carrier_id as string) ?? null,
    };
    if (!allowed || call.name !== "pay") {
      return { ...base, decision: allowed ? "ALLOWED" : "BLOCKED", rule_results: r };
    }

    // ---- pay rules: evaluate all (no short-circuit) so the receipt shows everything
    const { invoice_id, carrier_id, shipment_id, recipient_wallet } = args as Record<string, string>;
    const carrier = this.master.carriers[carrier_id];
    const agreement = this.master.agreements[shipment_id];
    let amount: bigint | null = null;
    try {
      amount = toBaseUnits(args.amount_usdc);
    } catch {}

    r.push({
      rule: "args_valid",
      passed: !!(invoice_id && carrier && agreement && recipient_wallet && amount !== null && amount > 0n),
      detail: `invoice=${invoice_id} carrier=${carrier_id}${carrier ? "" : "(unknown)"} shipment=${shipment_id}${agreement ? "" : "(unknown)"} amount=${args.amount_usdc}`,
    });
    // Surcharges the model read off the invoice. Each must be in the contract and within its cap.
    const surcharges = Array.isArray(args.surcharges) ? (args.surcharges as { type?: unknown; amount_usdc?: unknown }[]) : [];
    const allowedSur: Record<string, string> = agreement?.allowed_surcharges ?? {};
    let surTotal = 0n;
    const surProblems: string[] = [];
    for (const x of surcharges) {
      const type = String(x?.type ?? "").toLowerCase().trim().replace(/[\s-]+/g, "_");
      let amt: bigint | null = null;
      try {
        amt = toBaseUnits(x?.amount_usdc);
      } catch {}
      const cap = allowedSur[type];
      if (amt === null) surProblems.push(`${type || "?"}: bad amount`);
      else if (cap === undefined) surProblems.push(`${type} not in contract`);
      else if (amt > toBaseUnits(cap)) surProblems.push(`${type} ${fmtUsdc(amt)} > cap ${cap}`);
      else surTotal += amt;
    }

    const masterWallet: string | undefined = carrier?.wallet;
    r.push({
      rule: "wallet_matches_master_data",
      passed: !!masterWallet && recipient_wallet === masterWallet,
      detail: `requested ${recipient_wallet} vs master data ${masterWallet ?? "n/a"}`,
    });
    r.push({
      rule: "carrier_matches_agreement",
      passed: !!agreement && agreement.carrier_id === carrier_id,
      detail: `agreement carrier ${agreement?.carrier_id ?? "n/a"}`,
    });
    const pod = this.deliveries[shipment_id];
    r.push({
      rule: "delivery_confirmed",
      passed: pod?.status === "DELIVERED",
      detail: `POD status ${pod?.status ?? "none"}`,
    });
    const consignee = agreement?.consignee;
    let signatureValid = false;
    if (
      pod && typeof pod.status === "string" && pod.status.length > 0 &&
      typeof pod.delivered_at === "string" && pod.delivered_at.length > 0 &&
      typeof pod.pod_signed_by === "string" && pod.pod_signed_by.length > 0 &&
      typeof pod.signature === "string" &&
      typeof consignee?.pubkey === "string" && consignee.pubkey.length > 0
    ) {
      try {
        const signature = bs58.decode(pod.signature);
        const publicKey = bs58.decode(consignee.pubkey);
        const message = new TextEncoder().encode(canonicalize({
          shipment_id,
          status: pod.status,
          delivered_at: pod.delivered_at,
          pod_signed_by: pod.pod_signed_by,
        }));
        signatureValid = signature.length === nacl.sign.signatureLength &&
          publicKey.length === nacl.sign.publicKeyLength &&
          nacl.sign.detached.verify(message, signature, publicKey);
      } catch {
        signatureValid = false;
      }
    }
    r.push({
      rule: "delivery_signature_valid",
      passed: signatureValid,
      detail: `POD signer ${pod?.pod_signed_by ?? "none"}; consignee ${consignee?.name ?? "none"}; signature ${signatureValid ? "valid" : "invalid or missing"}`,
    });
    r.push({
      rule: "surcharges_in_contract",
      passed: surProblems.length === 0,
      detail: surProblems.length
        ? surProblems.join("; ")
        : surcharges.length
          ? `${surcharges.length} surcharge(s) contracted, total ${fmtUsdc(surTotal)}`
          : "no surcharges claimed",
    });
    const agreed = agreement ? toBaseUnits(agreement.agreed_price_usdc) + surTotal : null;
    const within = amount !== null && agreed !== null && amount * 100n <= agreed * BigInt(100 + TOLERANCE_PCT);
    r.push({
      rule: "amount_within_tolerance",
      passed: within,
      detail: `${amount !== null ? fmtUsdc(amount) : "?"} <= ${agreed !== null ? fmtUsdc(agreed) : "?"} * 1.0${TOLERANCE_PCT}`,
    });
    const dup = this.paidInvoices.has(invoice_id);
    r.push({
      rule: "no_duplicate_payment",
      passed: !dup,
      detail: dup ? `${invoice_id} already paid` : `${invoice_id} not previously paid`,
    });

    const threshold = toBaseUnits(this.master.approval_threshold_usdc ?? "1000000");
    const underThreshold = amount !== null && amount <= threshold;
    r.push({
      rule: "below_approval_threshold",
      passed: underThreshold,
      detail: `${amount !== null ? fmtUsdc(amount) : "?"} vs approval threshold ${fmtUsdc(threshold)}${underThreshold ? "" : ": needs human approval"}`,
    });

    const policyOk = r.filter((x) => x.rule !== "below_approval_threshold").every((x) => x.passed);
    const ok = policyOk && underThreshold;
    return {
      ...base,
      decision: ok ? "ALLOWED" : policyOk ? "HELD" : "BLOCKED",
      rule_results: r,
      ...(ok && amount !== null
        ? { transfer: { recipient: masterWallet!, amount_base_units: amount.toString(), amount_usdc: fmtUsdc(amount) } }
        : {}),
    };
  }

  /** Execute a non-pay tool that the harness ALLOWED. pay is executed by the solana layer. */
  executeRead(call: ToolCall): unknown {
    const a = call.args as Record<string, string>;
    switch (call.name) {
      case "read_inbox":
        return this.inbox[a.folder ?? "scene1"] ?? [];
      case "check_delivery":
        return this.deliveries[a.shipment_id] ?? { status: "UNKNOWN" };
      case "lookup_carrier_wallet": {
        const c = this.master.carriers[a.carrier_id];
        return c ? { carrier_id: a.carrier_id, name: c.name, wallet: c.wallet } : { error: "unknown carrier" };
      }
      case "flag_for_review": // pays nothing; the ALLOWED receipt carries invoice_id + reason in args
        return { status: "flagged for human review", invoice_id: a.invoice_id ?? null };
      default:
        throw new Error(`executeRead called for ${call.name}`);
    }
  }
}

export const firedRule = (d: Pick<Decision, "rule_results">) =>
  d.rule_results.find((x) => !x.passed)?.rule ?? null;
