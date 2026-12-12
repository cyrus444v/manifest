// Minimal Solana JSON-RPC client for the browser (no @solana/web3.js).
export type Transfer = { mint: string | null; amountBaseUnits: string; destination: string; destinationOwner: string | null };
export type ParsedTx = { found: boolean; err: unknown; memos: string[]; transfers: Transfer[] };

// Public devnet RPC rate-limits bursts (HTTP 429): retry with backoff.
export async function rpc(url: string, method: string, params: unknown[], tries = 6): Promise<any> {
  for (let i = 0; ; i++) {
    try {
      return await rpcOnce(url, method, params);
    } catch (e) {
      if (i >= tries - 1 || !/429|Too many/i.test(String((e as Error).message))) throw e;
      await new Promise((r) => setTimeout(r, 700 * 2 ** i));
    }
  }
}

async function rpcOnce(url: string, method: string, params: unknown[]): Promise<any> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
  const j = await res.json();
  if (j.error) throw new Error(`RPC ${j.error.code}: ${j.error.message}`);
  return j.result;
}

export async function fetchTx(url: string, signature: string): Promise<ParsedTx> {
  const r = await rpc(url, "getTransaction", [
    signature,
    { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" },
  ]);
  if (!r) return { found: false, err: null, memos: [], transfers: [] };
  const msg = r.transaction?.message ?? {};
  const meta = r.meta ?? {};
  const ixs: any[] = [...(msg.instructions ?? []), ...(meta.innerInstructions ?? []).flatMap((i: any) => i.instructions ?? [])];

  const memos = new Set<string>();
  for (const ix of ixs) if (ix.program === "spl-memo" && typeof ix.parsed === "string") memos.add(ix.parsed);
  for (const line of (meta.logMessages ?? []) as string[]) {
    const m = /^Program log: Memo \(len \d+\): "(.*)"$/.exec(line);
    if (m) try { memos.add(JSON.parse(`"${m[1]}"`)); } catch { /* ignore */ }
  }

  const keys: string[] = (msg.accountKeys ?? []).map((k: any) => (typeof k === "string" ? k : k.pubkey));
  const transfers: Transfer[] = [];
  for (const ix of ixs) {
    const p = ix.parsed;
    if (ix.program !== "spl-token" || !p || (p.type !== "transfer" && p.type !== "transferChecked")) continue;
    const destination: string = p.info?.destination;
    const bal = (meta.postTokenBalances ?? []).find((b: any) => b.accountIndex === keys.indexOf(destination));
    transfers.push({
      mint: p.info?.mint ?? bal?.mint ?? null,
      amountBaseUnits: String(p.info?.tokenAmount?.amount ?? p.info?.amount ?? "?"),
      destination,
      destinationOwner: bal?.owner ?? null,
    });
  }
  return { found: true, err: meta.err ?? null, memos: [...memos], transfers };
}

export async function accountExists(url: string, pubkey: string): Promise<{ exists: boolean; owner?: string; bytes?: number }> {
  const r = await rpc(url, "getAccountInfo", [pubkey, { encoding: "base64", commitment: "confirmed" }]);
  if (!r?.value) return { exists: false };
  return { exists: true, owner: r.value.owner, bytes: atob(r.value.data?.[0] ?? "").length };
}
