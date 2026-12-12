// Creates fee-payer + treasury keypairs (in .keys/, gitignored), airdrops SOL,
// verifies the devnet USDC mint, creates the treasury USDC ATA, prints balances
// and Circle-faucet instructions. Idempotent: safe to re-run.
import "dotenv/config";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { RPC_URL, withRetry } from "../src/solana/chain.ts";

const MINT = new PublicKey(process.env.USDC_MINT ?? "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
const conn = new Connection(RPC_URL, "confirmed");
mkdirSync(".keys", { recursive: true });
const kp = (f: string) => {
  if (!existsSync(f)) writeFileSync(f, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(f, "utf8"))));
};
const fee = kp(".keys/fee-payer.json");
const tre = kp(".keys/treasury.json");
console.log(`RPC        ${RPC_URL}`);
console.log(`fee payer  ${fee.publicKey.toBase58()}`);
console.log(`treasury   ${tre.publicKey.toBase58()}`);

// 1. verify mint
const mi = await withRetry(() => conn.getParsedAccountInfo(MINT), "mint");
const parsed = (mi.value?.data as any)?.parsed;
if (!mi.value || !mi.value.owner.equals(TOKEN_PROGRAM_ID) || parsed?.type !== "mint") throw new Error(`USDC mint ${MINT} not a token mint on devnet`);
console.log(`USDC mint  ${MINT.toBase58()} ✓ decimals=${parsed.info.decimals} mintAuthority=${parsed.info.mintAuthority}`);

// 2. SOL for fees
let bal = await conn.getBalance(fee.publicKey);
if (bal < 0.2 * LAMPORTS_PER_SOL) {
  try {
    const sig = await conn.requestAirdrop(fee.publicKey, 1 * LAMPORTS_PER_SOL);
    await conn.confirmTransaction(sig, "confirmed");
    bal = await conn.getBalance(fee.publicKey);
  } catch (e) {
    console.log(`airdrop failed (${(e as Error).message.slice(0, 80)}). Use https://faucet.solana.com for ${fee.publicKey.toBase58()}`);
  }
}
console.log(`fee payer  ${bal / LAMPORTS_PER_SOL} SOL`);

// 3. treasury ATA
const ata = getAssociatedTokenAddressSync(MINT, tre.publicKey);
if (bal > 0.01 * LAMPORTS_PER_SOL) {
  await withRetry(
    () => sendAndConfirmTransaction(conn, new Transaction().add(createAssociatedTokenAccountIdempotentInstruction(fee.publicKey, ata, tre.publicKey, MINT)), [fee], { commitment: "confirmed" }),
    "ata",
  );
}
const tb = await conn.getTokenAccountBalance(ata).catch(() => null);
console.log(`treasury USDC ATA ${ata.toBase58()} balance=${tb?.value.uiAmountString ?? "n/a"}`);
if (!tb || Number(tb.value.amount) < 10_000_000)
  console.log(`\n>>> Fund USDC: https://faucet.circle.com → network "Solana Devnet" → address ${tre.publicKey.toBase58()}\n`);
