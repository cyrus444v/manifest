// Devnet: memo anchoring + USDC payment (transfer + memo in ONE tx).
// Only the harness pipeline calls this; the LLM never touches Solana or keys.
import {
  Connection, Keypair, PublicKey, Transaction, TransactionInstruction, sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { readFileSync } from "node:fs";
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
