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
};

export interface Signer {
  readonly attestation: Attestation;
  publicKey(): Uint8Array;
  /** Ed25519 signature over raw bytes (we sign the 32-byte receipt sha256). */
  sign(msg: Uint8Array): Promise<Uint8Array>;
}

export const VERIFIER_PROGRAM_ID = "EKfHCTnsbRQfURsdmzkmuoxUx7DVt8WsQ5X7t49ZZZh";
