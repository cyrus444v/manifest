// Own devnet "test USDC" mint (6 decimals, like USDC). Circle's devnet faucet only hands out
// ~10-20 USDC at a time, far below the 48,000-245,000 USDC invoices in the demo.
// Creates the mint once (keypair in .keys/test-usdc-mint.json, mint authority = fee payer),
// creates the treasury ATA and tops the treasury up to TARGET. Idempotent: safe to re-run.
// Needs .keys/fee-payer.json + .keys/treasury.json (npm run setup:devnet) and SOL on the fee payer.
// --write-env sets USDC_MINT=<mint> in .env (only that line is touched; nothing is printed from .env).
import "dotenv/config";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { createMint, getOrCreateAssociatedTokenAccount, mintTo, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RPC_URL, withRetry } from "../src/solana/chain.ts";

const KEYS = process.env.KEYS_DIR ?? ".keys";
const DECIMALS = 6;
const TARGET = 5_000_000n * 10n ** BigInt(DECIMALS); // 5,000,000 test USDC
const LOW = 1_000_000n * 10n ** BigInt(DECIMALS); // top up when below 1,000,000

const load = (f: string) => {
  if (!existsSync(f)) throw new Error(`${f} missing: run npm run setup:devnet first`);
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(f, "utf8"))));
};
const conn = new Connection(RPC_URL, "confirmed");
const fee = load(join(KEYS, "fee-payer.json"));
const tre = load(join(KEYS, "treasury.json"));
mkdirSync(KEYS, { recursive: true });
const mintFile = join(KEYS, "test-usdc-mint.json");
if (!existsSync(mintFile)) writeFileSync(mintFile, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 });
const mintKp = load(mintFile);
const MINT = mintKp.publicKey;

const sol = await conn.getBalance(fee.publicKey);
console.log(`fee payer  ${fee.publicKey.toBase58()} ${sol / LAMPORTS_PER_SOL} SOL`);
if (sol < 0.01 * LAMPORTS_PER_SOL) throw new Error(`fee payer needs devnet SOL: https://faucet.solana.com`);

// 1. mint (create once)
const info = await withRetry(() => conn.getAccountInfo(MINT), "mint info");
if (!info) {
  await withRetry(() => createMint(conn, fee, fee.publicKey, null, DECIMALS, mintKp, { commitment: "confirmed" }), "create mint");
  console.log(`created test USDC mint ${MINT.toBase58()} (decimals ${DECIMALS})`);
} else if (!info.owner.equals(TOKEN_PROGRAM_ID)) {
  throw new Error(`${MINT.toBase58()} exists but is not an SPL token mint`);
} else console.log(`test USDC mint ${MINT.toBase58()} exists`);

// 2. treasury ATA + top-up
const ata = await withRetry(() => getOrCreateAssociatedTokenAccount(conn, fee, MINT, tre.publicKey, false, "confirmed"), "treasury ata");
let bal = ata.amount;
if (bal < LOW) {
  await withRetry(() => mintTo(conn, fee, MINT, ata.address, fee, TARGET - bal, [], { commitment: "confirmed" }), "mint to treasury");
  bal = TARGET;
}
console.log(`treasury   ${tre.publicKey.toBase58()} balance ${bal / 10n ** BigInt(DECIMALS)} test USDC`);

// 3. point the agent at it
if (process.argv.includes("--write-env")) {
  const env = existsSync(".env") ? readFileSync(".env", "utf8") : "";
  const line = `USDC_MINT=${MINT.toBase58()}`;
  const next = /^USDC_MINT=.*$/m.test(env) ? env.replace(/^USDC_MINT=.*$/m, line) : `${env}${env && !env.endsWith("\n") ? "\n" : ""}${line}\n`;
  writeFileSync(".env", next);
  console.log(`.env: USDC_MINT set to the test mint`);
} else {
  console.log(`\n>>> Set in .env: USDC_MINT=${MINT.toBase58()}   (or re-run with --write-env)\n`);
}
