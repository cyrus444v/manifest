// MockSigner: local Ed25519 key + fake attestation. Every UI surface must show
// a red MOCK ATTESTATION badge when attestation.mock === true.
import nacl from "tweetnacl";
import bs58 from "bs58";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Attestation, type Signer, VERIFIER_PROGRAM_ID } from "./types.ts";

export class MockSigner implements Signer {
  private kp: nacl.SignKeyPair;
  readonly attestation: Attestation;

  constructor(keyFile = process.env.MOCK_SIGNER_KEY ?? ".keys/mock-signer.json", fallback_reason?: string) {
    if (existsSync(keyFile)) {
      this.kp = nacl.sign.keyPair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keyFile, "utf8"))));
    } else {
      this.kp = nacl.sign.keyPair();
      mkdirSync(path.dirname(keyFile), { recursive: true });
      writeFileSync(keyFile, JSON.stringify(Array.from(this.kp.secretKey)), { mode: 0o600 });
    }
    this.attestation = {
      mock: true,
      kind: "mock",
      enclave_mode: "mock",
      signer_pubkey: bs58.encode(this.kp.publicKey),
      verifier_program: VERIFIER_PROGRAM_ID,
      attested_signer_pda: null,
      measurement: null,
      expires_unix: null,
      created_at: new Date().toISOString(),
      ...(fallback_reason ? { fallback_reason } : {}),
      note: "MOCK ATTESTATION: key generated on a normal host, not inside a TEE. Signatures prove integrity, not enclave provenance.",
    };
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
