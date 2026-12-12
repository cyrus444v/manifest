// Completeness check: "no money leaves the treasury without a receipt".
// Lists every devnet transaction touching the treasury's USDC account; each OUTGOING
// transfer must carry a manifest memo whose hash is a receipt in the given receipt files.
//   npx tsx scripts/completeness.ts [receipts.jsonl ...]   (default data/receipts.jsonl)
import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";
import { Connection, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { loadKeypair } from "../src/solana/chain.ts";

const conn = new Connection(process.env.RPC_URL ?? "https://api.devnet.solana.com", "confirmed");
const mint = new PublicKey(process.env.USDC_MINT ?? "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
const treasury = process.env.TREASURY_PUBKEY
  ? new PublicKey(process.env.TREASURY_PUBKEY)
  : loadKeypair(process.env.TREASURY_KEYPAIR ?? ".keys/treasury.json").publicKey;
const ata = getAssociatedTokenAddressSync(mint, treasury);

const files = process.argv.slice(2).length ? process.argv.slice(2) : ["data/receipts.jsonl"];
const hashes = new Set<string>();
for (const f of files) if (existsSync(f)) for (const l of readFileSync(f, "utf8").split("\n")) if (l.trim()) hashes.add(JSON.parse(l).hash);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sigs = await conn.getSignaturesForAddress(ata, { limit: 100 });
console.log(`treasury ${treasury.toBase58()} USDC account ${ata.toBase58()}: ${sigs.length} txs, ${hashes.size} receipts loaded\n`);
let out = 0, missing = 0;
for (const s of sigs.reverse()) {
  await sleep(250);
  const tx = await conn.getParsedTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
  if (!tx || tx.meta?.err) continue;
  const bal = (b: { owner?: string; mint: string; uiTokenAmount: { uiAmount: number | null } }[] | null | undefined) => Number(b?.find((x) => x.owner === treasury.toBase58() && x.mint === mint.toBase58())?.uiTokenAmount.uiAmount ?? 0);
  const delta = bal(tx.meta!.postTokenBalances) - bal(tx.meta!.preTokenBalances);
  if (delta >= 0) { console.log(`  ·  in  +${delta.toFixed(2)} USDC ${s.signature.slice(0, 16)}… (deposit)`); continue; }
  out++;
  const memo = (tx.meta!.logMessages ?? []).join("\n").match(/manifest:v1:([0-9a-f]{64}):/)?.[1];
  const ok = !!memo && hashes.has(memo);
  if (!ok) missing++;
  console.log(`  ${ok ? "✅" : "❌"} out ${delta.toFixed(2)} USDC ${s.signature.slice(0, 16)}… ${ok ? `receipt ${memo!.slice(0, 12)}…` : memo ? "memo hash not in receipt files" : "NO RECEIPT MEMO"}`);
}
console.log(`\n${missing ? "❌" : "✅"} ${out - missing}/${out} outgoing treasury transfers have a signed receipt`);
process.exit(missing ? 1 : 0);
