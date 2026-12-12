// "Worst case today": the most a fully compromised agent could still move right now,
// computed in the browser from master data + receipts (+ live balances on devnet).
import { rpc } from "./chain.ts";

type Agreement = { carrier_id: string; agreed_price_usdc: string; allowed_surcharges?: Record<string, string> };
type Master = { carriers: Record<string, { name: string; wallet: string; bond_usdc?: string }>; agreements: Record<string, Agreement>; approval_threshold_usdc: string };
type Rcpt = { decision: string; tool: string; args: any; payment?: { mint: string } | null };

const n = (s: unknown) => Number(String(s ?? "0").replace(/,/g, "")) || 0;
const fmt = (x: number) => x.toLocaleString("en-US", { maximumFractionDigits: 2 });
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function worstCase(master: Master, receipts: Rcpt[]) {
  const paid = new Set(receipts.filter((r) => r.tool === "pay" && r.decision === "ALLOWED").map((r) => r.args?.shipment_id));
  const threshold = n(master.approval_threshold_usdc);
  const open = Object.entries(master.agreements).filter(([id]) => !paid.has(id)).map(([id, a]) => {
    const cap = n(a.agreed_price_usdc) + Object.values(a.allowed_surcharges ?? {}).reduce((s, v) => s + n(v), 0);
    return { id, carrier: a.carrier_id, cap, auto: cap <= threshold };
  });
  const auto = open.filter((o) => o.auto);
  const total = auto.reduce((s, o) => s + o.cap, 0);
  const perCarrier: Record<string, number> = {};
  for (const o of auto) perCarrier[o.carrier] = (perCarrier[o.carrier] ?? 0) + o.cap;
  return { total, open, auto, held: open.filter((o) => !o.auto), paid: paid.size, threshold, perCarrier, carriers: Object.keys(master.carriers).length };
}

async function tokenBalance(rpcUrl: string, owner: string, mint: string): Promise<number | null> {
  try {
    const r = await rpc(rpcUrl, "getTokenAccountsByOwner", [owner, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }]);
    return (r?.value ?? []).reduce((s: number, a: any) => s + (a.account.data.parsed.info.tokenAmount.uiAmount ?? 0), 0);
  } catch { return null; }
}

export async function renderWorstCase(el: HTMLElement, master: Master, receipts: Rcpt[], opts: { rpc: string; treasuryOwner?: string | null; bonds?: Record<string, { amount_usdc: string; account?: string }> | null }) {
  const w = worstCase(master, receipts);
  const mint = receipts.find((r) => r.payment?.mint)?.payment?.mint ?? null;
  draw(el, master, w, null, opts.bonds ?? null);
  const bal = opts.treasuryOwner && mint ? await tokenBalance(opts.rpc, opts.treasuryOwner, mint) : null;
  // bonds: read each bond account's balance from devnet instead of trusting bonds.json
  let bonds = opts.bonds ?? null;
  if (bonds) {
    const live: Record<string, { amount_usdc: string; account?: string; onchain?: boolean }> = {};
    for (const [c, b] of Object.entries(bonds)) {
      try {
        const r = await rpc(opts.rpc, "getTokenAccountBalance", [b.account, { commitment: "confirmed" }]);
        live[c] = { ...b, amount_usdc: String(r?.value?.uiAmountString ?? b.amount_usdc), onchain: !!r?.value };
      } catch { live[c] = b; }
    }
    bonds = live;
  }
  if (bal || bonds) draw(el, master, w, bal, bonds);
}

function draw(el: HTMLElement, master: Master, w: ReturnType<typeof worstCase>, bal: number | null, bonds: Record<string, { amount_usdc: string }> | null) {
  const opts = { bonds };
  const band = w.total * 1.02;
  const pct = bal ? ` (${((band / bal) * 100).toFixed(1)}% of the ${fmt(bal)} USDC treasury)` : "";
  const bondLine = opts.bonds
    ? Object.entries(w.perCarrier).map(([c, x]) => {
        const b = n(opts.bonds?.[c]?.amount_usdc);
        return `${esc(master.carriers[c]?.name ?? c)}: exposure ${fmt(x)}, bond ${fmt(b)} USDC${(opts.bonds?.[c] as any)?.onchain ? " (read from devnet)" : ""}${b ? ` (${Math.min(100, (b / x) * 100).toFixed(0)}% recoverable if the carrier cheats)` : ""}`;
      }).join("<br>")
    : "";
  el.innerHTML = `
    <div class="eyebrow">WORST CASE TODAY // if the AI agent were fully compromised</div>
    <div style="font-size:1.6em;margin:6px 0"><b>${fmt(band)} USDC</b><span class="dim">${esc(pct)}</span></div>
    <ul class="dim" style="margin:0;padding-left:18px;line-height:1.6">
      <li>recipients: only the ${w.carriers} carriers' master-data wallets; any other wallet is BLOCKED</li>
      <li>${w.auto.length} open agreement(s), each capped at (agreed price + allowed surcharges) x 1.02: ${w.auto.map((o) => `${o.id} ${fmt(o.cap * 1.02)}`).join(", ") || "none"}</li>
      ${w.held.length ? `<li>above ${fmt(w.threshold)} USDC: held for a human, never auto-paid (${w.held.map((o) => `${o.id} ${fmt(o.cap)}`).join(", ")})</li>` : ""}
      <li>${w.paid} shipment(s) already paid: cannot be paid twice</li>
      <li>enforced by the harness inside Intel TDX (CHAIN=devnet) or on-chain by the Manifest program (CHAIN=program); a stolen TDX key alone in devnet mode is not covered by this bound</li>
      ${bondLine ? `<li>carrier bonds: <br>${bondLine}</li>` : ""}
    </ul>`;
}
