// Risk tiers (RISK_TIERS=1): low-risk payments go out instantly; risky ones wait a short
// cancel window in which the treasury owner can stop them. Plus an owner kill switch.
// Money is never frozen in escrow: a risky payment is simply not sent until the window passes.
//   kill switch : file data/kill exists          -> every pay BLOCKED (rule kill_switch)
//   cancel      : file data/cancel/<invoice_id>   -> that pay BLOCKED (rule owner_cancelled)
//   scripts/cancel.ts <invoice_id> | --kill | --unkill
import { existsSync } from "node:fs";
import type { Envelope } from "../receipts/receipts.ts";

export const RISK_TIERS = process.env.RISK_TIERS === "1";
export const WINDOW_S = Number(process.env.CANCEL_WINDOW_S ?? "45");
const LARGE = Number(process.env.RISK_LARGE_USDC ?? "50000");
export const KILL_FILE = "data/kill";
export const cancelFile = (invoice: string) => `data/cancel/${invoice.replace(/[^A-Za-z0-9._-]/g, "_")}`;

export type Tier = { tier: "instant" | "window"; reasons: string[] };

/** Prior receipts decide trust: a carrier wallet with an earlier ALLOWED payment is "known". */
export function riskTier(args: Record<string, any>, prior: Envelope[]): Tier {
  const wallet = String(args.recipient_wallet ?? "");
  const amount = Number(String(args.amount_usdc ?? "0").replace(/,/g, ""));
  const known = prior.some((e) => e.receipt.tool === "pay" && e.receipt.decision === "ALLOWED" && e.receipt.payment?.recipient === wallet);
  const reasons: string[] = [];
  if (!known) reasons.push("first payment to this carrier wallet");
  if (amount > LARGE) reasons.push(`amount ${amount} > ${LARGE}`);
  if (Array.isArray(args.surcharges) && args.surcharges.length) reasons.push("surcharges claimed");
  return reasons.length ? { tier: "window", reasons } : { tier: "instant", reasons: ["known carrier wallet, contract amount, no surcharges"] };
}

export const killed = () => existsSync(KILL_FILE);
export const cancelled = (invoice: string) => existsSync(cancelFile(invoice));

/** Waits up to WINDOW_S seconds; returns "cancelled" | "killed" | "released". */
export async function cancelWindow(invoice: string, tick: (left: number) => void): Promise<"cancelled" | "killed" | "released"> {
  const end = Date.now() + WINDOW_S * 1000;
  let last = -1;
  while (Date.now() < end) {
    if (killed()) return "killed";
    if (cancelled(invoice)) return "cancelled";
    const left = Math.ceil((end - Date.now()) / 1000);
    if (left !== last && (left % 5 === 0 || left <= 3)) tick(left);
    last = left;
    await new Promise((r) => setTimeout(r, 500));
  }
  return killed() ? "killed" : cancelled(invoice) ? "cancelled" : "released";
}
