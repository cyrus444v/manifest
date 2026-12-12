// TdxSigner: receipt-signing key born inside the Intel TDX VM, kept in memory
// only, and bound to a hardware quote via REPORT_DATA:
//   REPORT_DATA = expectedReportData(signer_pubkey, slot_hash, nonce)
// where slot_hash + nonce come from issue_tdx_challenge on the devnet verifier
// (freshness). Anyone can recompute REPORT_DATA from data/attestation.json and
// compare it with the quote (scripts/verify-quote.ts). Full DCAP chain checking
// is what verify_tdx_quote does on-chain once registration is possible.
// Must run as root on the TDX VM (configfs-tsm).
import nacl from "tweetnacl";
import bs58 from "bs58";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { readFileSync } from "node:fs";
import {
  attest, expectedReportData, getRecentSlotHash, issueTdxChallenge,
} from "../attestation.ts";
import { type Attestation, type Signer, VERIFIER_PROGRAM_ID } from "./types.ts";

/** Byte offset of the TD report body in a quote: v4 = 48-byte header; v5 adds type(2)+size(4). */
export function tdBodyOffset(quote: Uint8Array): number {
  const version = quote[0] | (quote[1] << 8);
  if (version === 4) return 48;
  if (version === 5) return 48 + 6;
  throw new Error(`unsupported TDX quote version ${version}`);
}
/** TD report body: TEE_TCB_SVN 16 | MRSEAM 48 | MRSIGNERSEAM 48 | SEAMATTR 8 | TDATTR 8 | XFAM 8 | MRTD 48 ... REPORTDATA @520..584 */
export const mrtdFromQuote = (q: Buffer) => q.subarray(tdBodyOffset(q) + 136, tdBodyOffset(q) + 184);
export const reportDataOf = (q: Buffer) => q.subarray(tdBodyOffset(q) + 520, tdBodyOffset(q) + 584);

export class TdxSigner implements Signer {
  private constructor(private kp: nacl.SignKeyPair, readonly attestation: Attestation) {}

  static async init(log: (s: string) => void = console.log): Promise<TdxSigner> {
    const kp = nacl.sign.keyPair(); // in memory only, never written to disk
    const signer = new PublicKey(kp.publicKey);
    const conn = new Connection(process.env.RPC_URL ?? process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com", "confirmed");

    let slot: bigint, slotHash: Buffer, nonce: Buffer;
    let challenge: string | null = null, challenge_tx: string | null = null;
    const payerPath = process.env.PAYER_KEYPAIR ?? process.env.FEE_PAYER_KEYPAIR ?? ".keys/fee-payer.json";
    try {
      const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(payerPath, "utf8"))));
      const c = await issueTdxChallenge(conn, payer);
      ({ slot, slotHash, nonce } = c);
      challenge = c.challenge.toBase58();
      challenge_tx = c.txSignature;
      log(`[tdx] challenge ${challenge} tx ${challenge_tx}`);
    } catch (e) {
      if (process.env.TDX_REQUIRE_CHALLENGE) throw e;
      ({ slot, hash: slotHash } = await getRecentSlotHash(conn));
      nonce = Buffer.alloc(32);
      log(`[tdx] no on-chain challenge (${(e as Error).message.slice(0, 80)}); using recent slot hash, zero nonce`);
    }

    const reportData = expectedReportData(signer, slotHash, nonce);
    const { provider, quote } = await attest(reportData); // throws off-VM (no configfs-tsm)
    if (provider !== "tdx_guest") throw new Error(`configfs-tsm provider is '${provider}', not tdx_guest`);
    if (!reportDataOf(quote).equals(reportData)) throw new Error("REPORT_DATA inside the quote does not match our key binding");
    const mrtd = Buffer.from(mrtdFromQuote(quote)).toString("hex");
    log(`[tdx] quote ${quote.length} bytes, REPORT_DATA bound to ${signer.toBase58()}, MRTD ${mrtd.slice(0, 16)}…`);

    return new TdxSigner(kp, {
      mock: false,
      kind: "enclave",
      enclave_mode: "intel-tdx",
      signer_pubkey: bs58.encode(kp.publicKey),
      verifier_program: VERIFIER_PROGRAM_ID,
      attested_signer_pda: null, // set once verify_tdx_quote registration works
      measurement: mrtd,
      expires_unix: null,
      created_at: new Date().toISOString(),
      note: "Key generated in memory inside an Intel TDX VM and bound to a hardware quote via REPORT_DATA (on-chain challenge for freshness). On-chain registration pending (devnet TDX BackendPolicy missing). TDX measures firmware/OS (MRTD), not the app code.",
      quote_hex: quote.toString("hex"),
      report_data: reportData.toString("hex"),
      slot_hash: slotHash.toString("hex"),
      nonce: nonce.toString("hex"),
      slot: slot.toString(),
      challenge,
      challenge_tx,
    });
  }
  publicKey() {
    return this.kp.publicKey;
  }
  solanaSecretKey() {
    return this.kp.secretKey;
  }
  async sign(msg: Uint8Array) {
    return nacl.sign.detached(msg, this.kp.secretKey);
  }
}
