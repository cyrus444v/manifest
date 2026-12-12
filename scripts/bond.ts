// Carrier bonds on devnet (economic layer): each carrier backs its invoices with a bond held
// in its own bond account. Proven fraud or error -> slash: bond USDC moves to the treasury,
// with a memo citing the evidence (receipt hash). Pays out without freezing any payment.
// Devnet demo custody: the bond accounts are owned by operator keys in .keys/bond-<carrier>.json;
// production: a program PDA that only releases to the treasury on a proven claim.
//   npx tsx scripts/bond.ts deposit [CAR-ID=amount ...]   (default: every carrier 50000)
//   npx tsx scripts/bond.ts slash CAR-NORTHLINE 500.00 <evidence receipt hash>
//   npx tsx scripts/bond.ts status
import "dotenv/config";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { createMintToCheckedInstruction, createTransferCheckedInstruction, getOrCreateAssociatedTokenAccount, getAccount } from "@solana/spl-token";
import { RPC_URL, loadKeypair, memoIx, withRetry } from "../src/solana/chain.ts";
import { toBaseUnits, fmtUsdc } from "../src/harness/harness.ts";

const master = JSON.parse(readFileSync("fixtures/masterdata.json", "utf8"));
const conn = new Connection(RPC_URL, "confirmed");
const fee = loadKeypair(process.env.FEE_PAYER_KEYPAIR ?? ".keys/fee-payer.json");
const mint = new PublicKey(process.env.USDC_MINT ?? (() => { throw new Error("USDC_MINT not set"); })());
const OUT = "data/bonds.json";
const DEC = 6;
const state = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : { mint: mint.toBase58(), carriers: {} as Record<string, any> };

function bondKey(id: string): Keypair {
  const f = `.keys/bond-${id}.json`;
  if (!existsSync(f)) writeFileSync(f, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  return loadKeypair(f);
}
const send = (tx: Transaction, signers: Keypair[], label: string) =>
  withRetry(async () => { const { blockhash } = await conn.getLatestBlockhash(); tx.recentBlockhash = blockhash; tx.feePayer = fee.publicKey; tx.sign(...signers); return conn.sendRawTransaction(tx.serialize()).then(async (s) => (await conn.confirmTransaction(s, "confirmed"), s)); }, label);
const save = () => writeFileSync(OUT, JSON.stringify(state, null, 2) + "\n");

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "deposit") {
  const amounts: Record<string, string> = Object.fromEntries(Object.keys(master.carriers).map((c) => [c, "50000.00"]));
  for (const a of rest) { const [c, v] = a.split("="); amounts[c] = v; }
  for (const [id, amt] of Object.entries(amounts)) {
    const kp = bondKey(id);
    const ata = await withRetry(() => getOrCreateAssociatedTokenAccount(conn, fee, mint, kp.publicKey), `bond ata ${id}`);
    const units = toBaseUnits(amt);
    const tx = new Transaction().add(createMintToCheckedInstruction(mint, ata.address, fee.publicKey, units, DEC), memoIx(`manifest:bond:v1:deposit:${id}:${fmtUsdc(units)}`));
    const sig = await send(tx, [fee], `bond deposit ${id}`);
    const prev = state.carriers[id]?.amount_usdc ?? "0";
    state.carriers[id] = { name: master.carriers[id].name, account: ata.address.toBase58(), owner: kp.publicKey.toBase58(), amount_usdc: fmtUsdc(toBaseUnits(prev) + units), deposit_tx: sig, history: [...(state.carriers[id]?.history ?? []), { kind: "deposit", amount_usdc: fmtUsdc(units), tx: sig }] };
    console.log(`bond ${id}: +${fmtUsdc(units)} USDC  tx ${sig}`);
  }
  save();
} else if (cmd === "slash") {
  const [id, amt, evidence] = rest;
  if (!id || !amt || !evidence) throw new Error("usage: slash <CAR-ID> <amount_usdc> <evidence receipt hash>");
  const b = state.carriers[id]; if (!b) throw new Error(`no bond for ${id}`);
  const kp = bondKey(id);
  const treasury = new PublicKey(process.env.TREASURY_PUBKEY ?? loadKeypair(".keys/treasury.json").publicKey.toBase58());
  const dst = await withRetry(() => getOrCreateAssociatedTokenAccount(conn, fee, mint, treasury), "treasury ata");
  const units = toBaseUnits(amt);
  const tx = new Transaction().add(createTransferCheckedInstruction(new PublicKey(b.account), mint, dst.address, kp.publicKey, units, DEC), memoIx(`manifest:bond:v1:slash:${id}:${fmtUsdc(units)}:${evidence}`));
  const sig = await send(tx, [fee, kp], `bond slash ${id}`);
  b.amount_usdc = fmtUsdc(toBaseUnits(b.amount_usdc) - units);
  b.history.push({ kind: "slash", amount_usdc: fmtUsdc(units), evidence, tx: sig });
  save();
  console.log(`slashed ${fmtUsdc(units)} USDC from ${id} bond to treasury ${treasury.toBase58()}  tx ${sig}`);
} else if (cmd === "status") {
  for (const [id, b] of Object.entries<any>(state.carriers)) {
    const a = await getAccount(conn, new PublicKey(b.account)).catch(() => null);
    console.log(`${id}: recorded ${b.amount_usdc}, on-chain ${a ? fmtUsdc(a.amount) : "?"} USDC  (${b.account})`);
  }
} else {
  console.error("usage: bond.ts deposit [CAR=amt ...] | slash <CAR> <amt> <evidence> | status"); process.exit(1);
}
