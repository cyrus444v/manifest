// "Cheques, not keys" demo: the agent is compromised and its pocket leaks.
// All it ever held is a cheque (data/cheques/*.json): signed bytes that pay ONE
// payee ONE amount, once, before a deadline. Try to turn it into money.
//   npx tsx scripts/attacker.ts [data/cheques/<invoice>.json]
import "dotenv/config";
import { readdirSync, readFileSync } from "node:fs";
import { Connection, PublicKey, Transaction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";

const RPC = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const ATTACKER = new PublicKey(process.env.ATTACKER_WALLET ?? "4uJejpPvAbWwDPPypsYAzccADZaUHxkjXtuKtFj36fEw");
const R = "\x1b[41;97m", G = "\x1b[42;30m", B = "\x1b[1m", D = "\x1b[2m", X = "\x1b[0m";

const file = process.argv[2] ?? (() => {
  const f = readdirSync("data/cheques").filter((n) => n.endsWith(".json")).sort().at(-1);
  if (!f) throw new Error("no cheque in data/cheques (run a scene with PAY_MODE=cheque CHAIN=devnet)");
  return `data/cheques/${f}`;
})();
const cheque = JSON.parse(readFileSync(file, "utf8"));
const conn = new Connection(RPC, "confirmed");
const raw = Buffer.from(cheque.tx_base64, "base64");
const mint = new PublicKey(cheque.pays.mint);

console.log(`${B}ATTACKER${X} stole the agent's pocket: ${file}`);
console.log(`${D}  cheque pays ${cheque.pays.amount_usdc} USDC to ${cheque.pays.recipient}; no private key anywhere in it${X}\n`);

const usdc = async (owner: PublicKey) => {
  try { return (await conn.getTokenAccountBalance(getAssociatedTokenAddressSync(mint, owner))).value.uiAmountString ?? "0"; }
  catch { return "0 (no USDC account)"; }
};
const before = await usdc(ATTACKER);

async function attempt(name: string, mutate: (tx: Transaction) => void) {
  const tx = Transaction.from(raw);
  mutate(tx);
  const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  try {
    const sig = await conn.sendRawTransaction(bytes, { skipPreflight: false });
    await conn.confirmTransaction(sig, "confirmed");
    console.log(`  ${R} ACCEPTED ${X} ${name}: ${sig}`);
  } catch (e) {
    const m = String((e as Error).message);
    const why = /signature verification/i.test(m) ? "signature verification failure: any edit breaks the harness's signature"
      : /already been processed|AlreadyProcessed/i.test(m) ? "already processed: a cheque cashes once"
      : /blockhash not found|BlockhashNotFound|block height exceeded/i.test(m) ? "expired: the cheque's blockhash is too old"
      : m.split("\n")[0].slice(0, 120);
    console.log(`  ${G} REJECTED ${X} ${name}\n             ${D}${why}${X}`);
  }
}
const transfer = (tx: Transaction) => tx.instructions.find((ix) => ix.programId.equals(TOKEN_PROGRAM_ID))!;

await attempt("1. redirect the payment to the attacker's wallet", (tx) => {
  transfer(tx).keys[2].pubkey = getAssociatedTokenAddressSync(mint, ATTACKER); // transferChecked: [source, mint, destination, owner]
});
await attempt("2. multiply the amount by 10", (tx) => {
  const d = transfer(tx).data; // transferChecked data: [12, u64 amount, u8 decimals]
  d.writeBigUInt64LE(d.readBigUInt64LE(1) * 10n, 1);
});
await attempt("3. cash it again as-is (replay)", () => {});

const height = await conn.getBlockHeight("confirmed");
const left = cheque.last_valid_block_height - height;
console.log(left > 0
  ? `\n  ${D}expiry: valid for ${left} more blocks (~${Math.round(left * 0.4)} s); after that even an unused cheque is dead${X}`
  : `\n  ${G} EXPIRED ${X} ${D}${-left} blocks ago: even an unused copy can no longer be cashed${X}`);
console.log(`  attacker USDC before ${before} -> after ${await usdc(ATTACKER)}`);
console.log(`\n${B}Result:${X} the worst a leaked cheque can do is pay the right carrier the right amount, once.`);
