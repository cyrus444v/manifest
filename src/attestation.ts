// Intel TDX attestation + Solana Confidential Compute verifier helpers.
// Owner: Vladimir. See docs/HANDOFF-vladimir.md.
//
// Flow (Mode A, Intel TDX = attestation source 5):
//   1. issueTdxChallenge()   -> verifier pins a fresh slot hash + our nonce on-chain
//   2. expectedReportData()  -> 64 bytes that bind the harness public key to that challenge
//   3. attest()              -> CPU signs a TDX quote with those 64 bytes as REPORT_DATA
//   4. register()            -> verify_tdx_qe_report + verify_tdx_quote (TODO, see below)
//   5. attestedSignerPda()   -> anyone can read the on-chain record afterwards
//
// All layouts below were taken from the verifier source:
//   programs/solana-confidential-compute-verifier/src/{payload.rs,processor.rs,state.rs,tdx.rs}

import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_SLOT_HASHES_PUBKEY,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { VERIFIER_PROGRAM_ID } from "./config.ts";

export const TDX_SOURCE = 5;
export const REPORT_DATA_DOMAIN = "solana-confidential-compute/v1/report-data"; // 42 bytes
const ISSUE_TDX_CHALLENGE_DISCRIMINATOR = Buffer.from([70, 183, 171, 140, 168, 137, 54, 149]);
const ZERO32 = Buffer.alloc(32);

// ---------- PDAs ----------

/** On-chain record written by the verifier once our key is attested. */
export function attestedSignerPda(signer: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("attested_signer_v2"), signer.toBuffer()],
    VERIFIER_PROGRAM_ID,
  )[0];
}

/** Challenge account for one TDX attestation attempt. Seeds: ["challenge", [5], nonce]. */
export function challengePda(nonce: Uint8Array): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("challenge"), Buffer.from([TDX_SOURCE]), Buffer.from(nonce)],
    VERIFIER_PROGRAM_ID,
  )[0];
}

// ---------- Slot hashes ----------

/** Most recent entry of the SlotHashes sysvar (u64 count, then (u64 slot, [u8;32] hash) entries). */
export async function getRecentSlotHash(connection: Connection): Promise<{ slot: bigint; hash: Buffer }> {
  const acc = await connection.getAccountInfo(SYSVAR_SLOT_HASHES_PUBKEY, "confirmed");
  if (!acc || acc.data.length < 48) throw new Error("Could not read SlotHashes sysvar");
  const data = Buffer.from(acc.data);
  const slot = data.readBigUInt64LE(8);
  const hash = data.subarray(16, 48);
  return { slot, hash: Buffer.from(hash) };
}

// ---------- Challenge (step 1) ----------

export interface Challenge {
  challenge: PublicKey;
  txSignature: string;
  slot: bigint;
  slotHash: Buffer;
  nonce: Buffer;
  expiresSlot: bigint;
}

/** Sends issue_tdx_challenge. Accounts: [challenge (w), payer (s,w), system, clock, slot_hashes]. */
export async function issueTdxChallenge(
  connection: Connection,
  payer: Keypair,
  nonce: Buffer = randomBytes(32),
): Promise<Challenge> {
  const { slot } = await getRecentSlotHash(connection);
  const slotLe = Buffer.alloc(8);
  slotLe.writeBigUInt64LE(slot);
  const challenge = challengePda(nonce);

  const ix = new TransactionInstruction({
    programId: VERIFIER_PROGRAM_ID,
    keys: [
      { pubkey: challenge, isSigner: false, isWritable: true },
      { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_SLOT_HASHES_PUBKEY, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([ISSUE_TDX_CHALLENGE_DISCRIMINATOR, nonce, slotLe]),
  });
  const txSignature = await sendAndConfirmTransaction(connection, new Transaction().add(ix), [payer], {
    commitment: "confirmed",
  });

  // ChallengeAccount (borsh): disc 8 | source 1 | challenge_slot 8 | slot_hash 32 | nonce 32 | expires_slot 8 | bump 1
  const acc = await connection.getAccountInfo(challenge, "confirmed");
  if (!acc) throw new Error("Challenge account not found after issue_tdx_challenge");
  const d = Buffer.from(acc.data);
  return {
    challenge,
    txSignature,
    slot: d.readBigUInt64LE(9),
    slotHash: Buffer.from(d.subarray(17, 49)),
    nonce: Buffer.from(d.subarray(49, 81)),
    expiresSlot: d.readBigUInt64LE(81),
  };
}

// ---------- REPORT_DATA (step 2) ----------

/**
 * Mirrors tdx::expected_report_data in the verifier:
 *   composite  = SHA-256(signer || slot_hash || gpu_rim || model)
 *   REPORTDATA = SHA-512(u32le(42) || domain || signer || composite || slot_hash || gpu_rim || model || nonce)
 * gpu_rim / model are zero for a CPU-only workload (they are also passed to verify_tdx_qe_report).
 */
export function expectedReportData(
  signer: PublicKey,
  slotHash: Buffer,
  nonce: Buffer,
  gpuRimDigest: Buffer = ZERO32,
  modelDigest: Buffer = ZERO32,
): Buffer {
  const signerBytes = signer.toBuffer();
  const composite = createHash("sha256")
    .update(Buffer.concat([signerBytes, slotHash, gpuRimDigest, modelDigest]))
    .digest();
  const len = Buffer.alloc(4);
  len.writeUInt32LE(REPORT_DATA_DOMAIN.length);
  return createHash("sha512")
    .update(
      Buffer.concat([
        len,
        Buffer.from(REPORT_DATA_DOMAIN),
        signerBytes,
        composite,
        slotHash,
        gpuRimDigest,
        modelDigest,
        nonce,
      ]),
    )
    .digest();
}

// ---------- TDX quote (step 3) ----------

/**
 * Asks the CPU for a signed TDX quote via the kernel's configfs-tsm interface.
 * Must run as root inside the TDX VM. Returns the raw quote (outblob).
 */
export async function attest(reportData: Buffer): Promise<{ provider: string; quote: Buffer }> {
  if (reportData.length !== 64) throw new Error("REPORT_DATA must be exactly 64 bytes");
  const dir = `/sys/kernel/config/tsm/report/manifest-${process.pid}-${Date.now()}`;
  await mkdir(dir);
  await writeFile(`${dir}/inblob`, reportData);
  const provider = (await readFile(`${dir}/provider`, "utf8")).trim();
  const quote = await readFile(`${dir}/outblob`);
  return { provider, quote };
}

/** TDX quote v4: 48-byte header, then the TD body; REPORTDATA is body[520..584] (verifier reads the same). */
export function reportDataFromQuote(quote: Buffer): Buffer {
  return Buffer.from(quote.subarray(48 + 520, 48 + 584));
}

// ---------- Registration (step 4) ----------

/**
 * TODO (Vladimir): send verify_tdx_qe_report and verify_tdx_quote.
 * Both need a secp256r1 precompile instruction (Secp256r1SigVerify1111111111111111111111111)
 * right before the verifier instruction. Layouts: payload.rs (parse_tdx_qe_report_args,
 * parse_tdx_quote_args), account lists: processor.rs (process_verify_tdx_qe_report,
 * process_verify_tdx_quote). Ask the Solana mentors for a working script first.
 * The workload signer (harness key) must sign verify_tdx_quote.
 */
export async function register(
  _connection: Connection,
  _payer: Keypair,
  _signer: Keypair,
  _challenge: Challenge,
  _quote: Buffer,
): Promise<string> {
  throw new Error("register() not implemented yet: see TODO in src/attestation.ts");
}

/** True if the verifier holds an attested-signer record for this key. */
export async function isAttested(connection: Connection, signer: PublicKey): Promise<boolean> {
  const acc = await connection.getAccountInfo(attestedSignerPda(signer), "confirmed");
  return acc !== null && acc.owner.equals(VERIFIER_PROGRAM_ID);
}
