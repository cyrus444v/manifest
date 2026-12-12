export type Attestation = {
  mock: boolean;
  kind: "mock" | "enclave";
  enclave_mode: string; // amd-sev-snp | intel-tdx | gcp-confidential-space | mock
  signer_pubkey: string; // base58 Ed25519
  verifier_program: string;
  attested_signer_pda: string | null;
  measurement: string | null; // hex
  expires_unix: number | null;
  created_at: string;
  fallback_reason?: string;
  note: string;
  // Intel TDX evidence (optional; present when enclave_mode = intel-tdx)
  quote_hex?: string; // raw TDX quote (configfs-tsm outblob)
  report_data?: string; // hex, 64 bytes = expectedReportData(signer, slot_hash, nonce)
  slot_hash?: string; // hex, from the on-chain challenge
  nonce?: string; // hex, from the on-chain challenge
  slot?: string;
  challenge?: string | null; // challenge PDA on the verifier
  challenge_tx?: string | null;
  treasury_owner?: string; // ONE_KEY=1: this attested key also owns the treasury and pays fees
};

export interface Signer {
  readonly attestation: Attestation;
  publicKey(): Uint8Array;
  /** Ed25519 signature over raw bytes (we sign the 32-byte receipt sha256). */
  sign(msg: Uint8Array): Promise<Uint8Array>;
  /** ONE_KEY=1: the same key as a Solana Keypair, in-process only (never written or logged). */
  solanaSecretKey?(): Uint8Array;
}

export const VERIFIER_PROGRAM_ID = "EKfHCTnsbRQfURsdmzkmuoxUx7DVt8WsQ5X7t49ZZZh";
