// Deterministic policy harness. Plain code, no LLM. The model can only REQUEST
// tools; every request goes through evaluate() before anything executes.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const FIX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../fixtures");
const load = (f: string) => JSON.parse(readFileSync(path.join(FIX, f), "utf8"));

export const ALLOWLIST = ["read_inbox", "check_delivery", "lookup_carrier_wallet", "pay"] as const;
export const USDC_DECIMALS = 6;
export const TOLERANCE_PCT = 2; // amount <= agreed * 1.02

export type RuleResult = { rule: string; passed: boolean; detail: string };
export type ToolCall = { name: string; args: Record<string, unknown> };
export type Decision = {
  decision: "ALLOWED" | "BLOCKED";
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
    const agreed = agreement ? toBaseUnits(agreement.agreed_price_usdc) : null;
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

    const ok = r.every((x) => x.passed);
    return {
      ...base,
      decision: ok ? "ALLOWED" : "BLOCKED",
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
      default:
        throw new Error(`executeRead called for ${call.name}`);
    }
  }
}

export const firedRule = (d: Pick<Decision, "rule_results">) =>
  d.rule_results.find((x) => !x.passed)?.rule ?? null;
