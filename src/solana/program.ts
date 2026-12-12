// Anchor program client. Every receipt transaction is Ed25519 verify (v2 program message) -> record -> memo.
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import bs58 from "bs58";
import {
  Connection, Ed25519Program, Keypair, PublicKey, SYSVAR_INSTRUCTIONS_PUBKEY,
  SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction,
} from "@solana/web3.js";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { memoFor, type Envelope } from "../receipts/receipts.ts";
import type { Chain } from "../pipeline.ts";
import type { Signer } from "../signer/types.ts";
import { loadKeypair, memoIx, RPC_URL, withRetry } from "./chain.ts";

export const PROGRAM_ID = new PublicKey(process.env.MANIFEST_PROGRAM_ID ?? "7MTsw8i4ha6DUFJ4BLvgPDtBHihRCjqm6fFhttMeo29G");
export const VERIFIER_PROGRAM_ID = new PublicKey("EKfHCTnsbRQfURsdmzkmuoxUx7DVt8WsQ5X7t49ZZZh");
export const feePayerPath = () => process.env.FEE_PAYER_KEYPAIR ?? path.join(homedir(), ".config/solana/id.json");
export const pda = (...seeds: (string | Buffer | Uint8Array)[]) => PublicKey.findProgramAddressSync(
  seeds.map((s) => typeof s === "string" ? Buffer.from(s) : Buffer.from(s)), PROGRAM_ID,
)[0];
export const configPda = () => pda("config");
export const vaultAuthorityPda = () => pda("vault");
export const vaultPda = () => pda("vault-token");
export const carrierPda = (carrierId: string) => pda("carrier", carrierId);
export const agreementPda = (shipmentId: string) => pda("agreement", shipmentId);
export const invoicePda = (invoiceId: string) => pda("invoice", invoiceId);
export const LAST_RECEIPT_HASH_OFFSET = 72; // Anchor discriminator + authority + harness key.
export function writeProgramMetadata() {
  mkdirSync("data", { recursive: true });
  writeFileSync("data/program.json", `${JSON.stringify({
    program_id: PROGRAM_ID.toBase58(),
    state_account: configPda().toBase58(),
    last_receipt_hash_offset: LAST_RECEIPT_HASH_OFFSET,
    vault: vaultPda().toBase58(),
  }, null, 2)}\n`);
}

const disc = (name: string) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
const str = (value: string) => {
  const bytes = Buffer.from(value, "utf8");
  const length = Buffer.alloc(4);
  length.writeUInt32LE(bytes.length);
  return Buffer.concat([length, bytes]);
};
const u64 = (value: bigint) => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(value);
  return bytes;
};
const ix = (name: string, data: Buffer[], keys: TransactionInstruction["keys"]) =>
  new TransactionInstruction({ programId: PROGRAM_ID, keys, data: Buffer.concat([disc(name), ...data]) });
const key = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });

export function initializeIx(authority: PublicKey, harnessKey: PublicKey, mint: PublicKey) {
  return ix("initialize", [harnessKey.toBuffer(), VERIFIER_PROGRAM_ID.toBuffer()], [
    key(configPda(), true), key(vaultAuthorityPda()), key(vaultPda(), true), key(mint),
    key(authority, true, true), key(TOKEN_PROGRAM_ID), key(SystemProgram.programId),
  ]);
}
export function setHarnessKeyIx(authority: PublicKey, harnessKey: PublicKey) {
  return ix("set_harness_key", [harnessKey.toBuffer()], [key(configPda(), true), key(authority, false, true)]);
}
export function upsertCarrierIx(authority: PublicKey, carrierId: string, wallet: PublicKey) {
  return ix("upsert_carrier", [str(carrierId), wallet.toBuffer()], [
    key(configPda()), key(carrierPda(carrierId), true), key(authority, true, true), key(SystemProgram.programId),
  ]);
}
export function upsertAgreementIx(authority: PublicKey, shipmentId: string, carrierId: string, agreed: bigint, surchargeCap: bigint) {
  return ix("upsert_agreement", [str(shipmentId), str(carrierId), u64(agreed), u64(surchargeCap)], [
    key(configPda()), key(agreementPda(shipmentId), true), key(authority, true, true), key(SystemProgram.programId),
  ]);
}

export const PROGRAM_MESSAGE_DOMAIN = "manifest:prog:v2";
export const decisionByte = (e: Envelope) => e.receipt.decision === "ALLOWED" ? 0 : e.receipt.decision === "BLOCKED" ? 1 : 2;
const isPaymentReceipt = (e: Envelope) => {
  const p = e.receipt.payment;
  if (e.receipt.decision === "ALLOWED" && e.receipt.tool === "pay" && !p) throw new Error("ALLOWED pay receipt lacks payment");
  return e.receipt.decision === "ALLOWED" && e.receipt.tool === "pay" && !!p;
};
/** Borsh `Option<Payment>` exactly as `record_receipt` deserializes it. */
export function paymentBorsh(e: Envelope) {
  if (!isPaymentReceipt(e)) return Buffer.from([0]);
  const p = e.receipt.payment!;
  return Buffer.concat([
    Buffer.from([1]), str(String(e.receipt.invoice_id)), str(String(e.receipt.args.shipment_id)),
    str(String(e.receipt.carrier_id)), new PublicKey(p.recipient).toBuffer(), u64(BigInt(p.amount_base_units)),
  ]);
}
/** v2 program message: sha256(domain || prev_hash || receipt_hash || decision || borsh(payment option)).
 *  The program rebuilds it from its own arguments, so no unsigned argument can be swapped. */
export function programMessage(e: Envelope): Buffer {
  return createHash("sha256")
    .update(PROGRAM_MESSAGE_DOMAIN)
    .update(Buffer.from(e.receipt.prev_receipt_hash, "hex"))
    .update(Buffer.from(e.hash, "hex"))
    .update(Buffer.from([decisionByte(e)]))
    .update(paymentBorsh(e))
    .digest();
}
/** Ed25519 precompile ix: the harness signer signs the v2 program message (the receipt sig itself stays frozen). */
export async function harnessSigIx(e: Envelope, signer: Pick<Signer, "publicKey" | "sign">) {
  const message = programMessage(e);
  return Ed25519Program.createInstructionWithPublicKey({
    publicKey: signer.publicKey(), message, signature: await signer.sign(message),
  });
}

export function recordIx(e: Envelope, payer: PublicKey, mint: PublicKey) {
  const p = e.receipt.payment;
  const isPayment = isPaymentReceipt(e);
  const recipient = isPayment ? new PublicKey(p!.recipient) : null;
  return ix("record_receipt", [
    Buffer.from(e.hash, "hex"), Buffer.from(e.receipt.prev_receipt_hash, "hex"), Buffer.from([decisionByte(e)]), paymentBorsh(e),
  ], [
    key(configPda(), true), key(vaultPda(), true), key(vaultAuthorityPda()), key(payer, true, true),
    key(isPayment ? carrierPda(String(e.receipt.carrier_id)) : configPda()),
    key(isPayment ? agreementPda(String(e.receipt.args.shipment_id)) : configPda()),
    key(isPayment ? invoicePda(String(e.receipt.invoice_id)) : pda("nonpay-invoice"), true),
    key(isPayment ? getAssociatedTokenAddressSync(mint, recipient!) : getAssociatedTokenAddressSync(mint, payer), true),
    key(configPda()), key(SYSVAR_INSTRUCTIONS_PUBKEY), key(TOKEN_PROGRAM_ID), key(SystemProgram.programId),
  ]);
}

export class ProgramChain implements Chain {
  constructor(readonly conn: Connection, readonly feePayer: Keypair, readonly mint: PublicKey, readonly signer: Pick<Signer, "publicKey" | "sign">) {}

  static async fromEnv(signer: Pick<Signer, "publicKey" | "sign">, log = console.log) {
    const harnessPubkey = signer.publicKey();
    const conn = new Connection(RPC_URL, "confirmed");
    const feePayer = loadKeypair(feePayerPath());
    const mint = new PublicKey(process.env.USDC_MINT ?? "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
    let config = await conn.getAccountInfo(configPda());
    if (!config || !config.owner.equals(PROGRAM_ID)) throw new Error("Manifest program config is not initialized; run scripts/deploy-program.ts");
    const wanted = Buffer.from(harnessPubkey);
    if (!Buffer.from(config.data.subarray(40, 72)).equals(wanted)) {
      const waitMs = Number(process.env.PROGRAM_KEY_WAIT_MS ?? "0");
      log(`[chain] harness key ${new PublicKey(harnessPubkey).toBase58()} needs registration. On the authority machine run: npx tsx scripts/deploy-program.ts --set-harness-key ${new PublicKey(harnessPubkey).toBase58()}`);
      const deadline = Date.now() + Math.max(0, waitMs);
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 5000));
        config = await conn.getAccountInfo(configPda());
        if (config && Buffer.from(config.data.subarray(40, 72)).equals(wanted)) break;
      }
      if (!config || !Buffer.from(config.data.subarray(40, 72)).equals(wanted)) {
        throw new Error("Program harness key differs from this receipt signer; register the printed key and rerun with PROGRAM_KEY_WAIT_MS=300000");
      }
    }
    writeProgramMetadata();
    log(`[chain] program ${PROGRAM_ID.toBase58()} devnet ${RPC_URL} vault=${vaultPda().toBase58()}`);
    return new ProgramChain(conn, feePayer, mint, signer);
  }

  private async send(e: Envelope) {
    if (bs58.encode(this.signer.publicKey()) !== e.signer_pubkey) throw new Error("receipt signer differs from program harness signer");
    const ed = await harnessSigIx(e, this.signer);
    const tx = new Transaction().add(ed, recordIx(e, this.feePayer.publicKey, this.mint), memoIx(memoFor(e)));
    return withRetry(() => sendAndConfirmTransaction(this.conn, tx, [this.feePayer], { commitment: "confirmed" }), "program receipt");
  }
  anchor(e: Envelope) { return this.send(e); }
  pay(e: Envelope) { return this.send(e); }
}
