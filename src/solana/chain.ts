// Devnet: memo anchoring + USDC payment (transfer + memo in ONE tx).
// Only the harness pipeline calls this; the LLM never touches Solana or keys.
import {
  Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction, createMintToCheckedInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { readFileSync } from "node:fs";
import bs58 from "bs58";
import { memoFor, type Envelope } from "../receipts/receipts.ts";
import type { Chain } from "../pipeline.ts";

export const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
export const RPC_URL = process.env.RPC_URL ?? "https://api.devnet.solana.com";
export const loadKeypair = (f: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(f, "utf8"))));

export const memoIx = (text: string) =>
  new TransactionInstruction({ programId: MEMO_PROGRAM_ID, keys: [], data: Buffer.from(text, "utf8") });

/** retry on 429 / blockhash / transient errors */
export async function withRetry<T>(fn: () => Promise<T>, label: string, tries = 8): Promise<T> {
  let err: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      err = e;
      const m = String((e as Error).message ?? e);
      if (/insufficient|custom program error|InstructionError/i.test(m) && !/blockhash/i.test(m)) throw e;
      const wait = Math.min(/429|Too Many/i.test(m) ? 3000 * 2 ** i : 800 * 2 ** i, 30000);
      console.warn(`  [solana] ${label} failed (${m.slice(0, 90)}), retry in ${wait}ms`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw err;
}

export class DevnetChain implements Chain {
  constructor(
    private conn: Connection,
    private feePayer: Keypair,
    private treasury: Keypair,
    private mint: PublicKey,
  ) {}

  /**
   * ONE_KEY=1: the attested harness key (born in the TEE, in memory only) IS the treasury
   * owner and the fee payer. It starts empty; the operator funds it once (SOL for fees +
   * test-USDC minted by the operator's mint authority). From then on every outflow needs
   * that key, which only exists inside the attested VM and only signs harness-approved
   * cheques with a receipt memo. Requires the operator's own test mint (setup:test-usdc).
   */
  static async oneKey(harness: Keypair, log = console.log) {
    const conn = new Connection(RPC_URL, "confirmed");
    const operator = loadKeypair(process.env.FEE_PAYER_KEYPAIR ?? ".keys/fee-payer.json"); // mint authority + SOL source
    const mint = new PublicKey(process.env.USDC_MINT ?? "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
    const fund = BigInt(Math.round(Number(process.env.ONE_KEY_FUND_USDC ?? "1000000") * 1e6));
    const ata = getAssociatedTokenAddressSync(mint, harness.publicKey);
    const sig = await withRetry(() => sendAndConfirmTransaction(conn, new Transaction().add(
      SystemProgram.transfer({ fromPubkey: operator.publicKey, toPubkey: harness.publicKey, lamports: 0.05 * LAMPORTS_PER_SOL }),
      createAssociatedTokenAccountIdempotentInstruction(operator.publicKey, ata, harness.publicKey, mint),
      createMintToCheckedInstruction(mint, ata, operator.publicKey, fund, 6),
    ), [operator], { commitment: "confirmed" }), "one-key funding");
    log(`[chain] ONE KEY: attested key ${harness.publicKey.toBase58()} = treasury owner = fee payer; funded 0.05 SOL + ${Number(fund) / 1e6} test USDC (tx ${sig.slice(0, 16)}…)`);
    return new DevnetChain(conn, harness, harness, mint);
  }

  static async fromEnv(log = console.log) {
    const conn = new Connection(RPC_URL, "confirmed");
    const fee = loadKeypair(process.env.FEE_PAYER_KEYPAIR ?? ".keys/fee-payer.json");
    const tre = loadKeypair(process.env.TREASURY_KEYPAIR ?? ".keys/treasury.json");
    const mint = new PublicKey(process.env.USDC_MINT ?? "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
    log(`[chain] devnet ${RPC_URL} fee-payer=${fee.publicKey.toBase58()} treasury=${tre.publicKey.toBase58()}`);
    return new DevnetChain(conn, fee, tre, mint);
  }

  // public devnet RPC rate-limits bursts (429): pace sends
  private async send(ixs: TransactionInstruction[], signers: Keypair[], label: string) {
    await new Promise((r) => setTimeout(r, Number(process.env.SEND_PACE_MS ?? 1500)));
    return withRetry(
      () => sendAndConfirmTransaction(this.conn, new Transaction().add(...ixs), signers, { commitment: "confirmed" }),
      label,
    );
  }

  anchor(e: Envelope) {
    return this.send([memoIx(memoFor(e))], [this.feePayer], "anchor");
  }

  private payIxs(e: Envelope) {
    const p = e.receipt.payment;
    if (!p || e.receipt.decision !== "ALLOWED") throw new Error("cheque requires an ALLOWED pay receipt");
    const recipient = new PublicKey(p.recipient);
    const from = getAssociatedTokenAddressSync(this.mint, this.treasury.publicKey);
    const to = getAssociatedTokenAddressSync(this.mint, recipient);
    return [
      createAssociatedTokenAccountIdempotentInstruction(this.feePayer.publicKey, to, recipient, this.mint),
      createTransferCheckedInstruction(from, this.mint, to, this.treasury.publicKey, BigInt(p.amount_base_units), 6),
      memoIx(memoFor(e)),
    ];
  }

  /**
   * "Cheques, not keys": the harness signs ONE payee- and amount-bound transaction
   * (USDC transfer + receipt memo) against a recent blockhash, so it expires in
   * ~60-90 s, and Solana rejects a second copy (single use). The agent gets only
   * these signed bytes, never a key. Changing any byte breaks the signatures.
   */
  async issueCheque(e: Envelope): Promise<Cheque> {
    const { blockhash, lastValidBlockHeight } = await withRetry(() => this.conn.getLatestBlockhash("confirmed"), "blockhash");
    const tx = new Transaction({ feePayer: this.feePayer.publicKey, blockhash, lastValidBlockHeight }).add(...this.payIxs(e));
    tx.sign(this.feePayer, this.treasury);
    const p = e.receipt.payment!;
    return {
      version: 1,
      tx_base64: tx.serialize().toString("base64"),
      signature: bs58.encode(tx.signature!),
      pays: { recipient: p.recipient, amount_usdc: p.amount_usdc, mint: p.mint },
      receipt_hash: e.hash,
      last_valid_block_height: lastValidBlockHeight,
    };
  }

  /** What the agent does with a cheque: broadcast the signed bytes. No key needed. */
  async submitCheque(c: Pick<Cheque, "tx_base64">): Promise<string> {
    const sig = await this.conn.sendRawTransaction(Buffer.from(c.tx_base64, "base64"), { skipPreflight: false });
    await this.conn.confirmTransaction(sig, "confirmed");
    return sig;
  }

  get connection() {
    return this.conn;
  }

  pay(e: Envelope) {
    const p = e.receipt.payment;
    if (!p || e.receipt.decision !== "ALLOWED") throw new Error("pay() requires an ALLOWED pay receipt");
    const recipient = new PublicKey(p.recipient);
    const from = getAssociatedTokenAddressSync(this.mint, this.treasury.publicKey);
    const to = getAssociatedTokenAddressSync(this.mint, recipient);
    return this.send(
      [
        createAssociatedTokenAccountIdempotentInstruction(this.feePayer.publicKey, to, recipient, this.mint),
        createTransferCheckedInstruction(from, this.mint, to, this.treasury.publicKey, BigInt(p.amount_base_units), 6),
        memoIx(memoFor(e)),
      ],
      [this.feePayer, this.treasury],
      "pay",
    );
  }
}

export type Cheque = {
  version: 1;
  tx_base64: string; // fully signed tx: ATA-idempotent + USDC transferChecked + receipt memo
  signature: string; // tx id, known before submission
  pays: { recipient: string; amount_usdc: string; mint: string };
  receipt_hash: string;
  last_valid_block_height: number; // expiry
};
