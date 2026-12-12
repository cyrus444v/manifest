// EnclaveSigner: talks to solana-foundation/confidential-compute sidecar.
// API (sidecar src at commit 0f6ed28, before it was reduced to an empty shell in #41):
//   GET  /v1/status  -> { enclave_mode, public_key, attestation_status, expires_slot, expires_unix_timestamp, ... }
//   POST /v1/attest  -> operator token; attests current key via Mode A
//   POST /v1/sign    -> { transaction: base64 bincode VersionedTransaction } ; ONLY screened txs
//                       (verifier / compute-budget / allowed consumer w/ Mode B), 403 in dry-run.
// /v1/sign cannot sign an arbitrary receipt digest or a Memo tx, so init() refuses
// unless a raw-message signing route is configured (SIDECAR_RAW_SIGN_PATH), and
// the caller falls back to MockSigner with the reason recorded.
import bs58 from "bs58";
import { type Attestation, type Signer, VERIFIER_PROGRAM_ID } from "./types.ts";

export class EnclaveSigner implements Signer {
  private constructor(
    private url: string,
    private rawSignPath: string,
    private pk: Uint8Array,
    readonly attestation: Attestation,
  ) {}

  static async init(url = process.env.SIDECAR_URL ?? "http://127.0.0.1:8080"): Promise<EnclaveSigner> {
    let st: any;
    try {
      const res = await fetch(`${url}/v1/status`, { signal: AbortSignal.timeout(2000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      st = await res.json();
    } catch (e) {
      throw new Error(`sidecar unreachable at ${url}/v1/status (${(e as Error).message})`);
    }
    if (st.enclave_mode === "mock") throw new Error("sidecar is in mock mode; not a TEE");
    if (st.attestation_status !== "active")
      throw new Error(`sidecar attestation_status=${st.attestation_status} (needs confirmed on-chain Mode A registration; dry-run gives 'simulated')`);
    const raw = process.env.SIDECAR_RAW_SIGN_PATH;
    if (!raw)
      throw new Error("sidecar /v1/sign only signs screened verifier transactions, not receipt digests; set SIDECAR_RAW_SIGN_PATH for a raw-sign route");
    const att: Attestation = {
      mock: false,
      kind: "enclave",
      enclave_mode: st.enclave_mode,
      signer_pubkey: st.public_key,
      verifier_program: process.env.VERIFIER_PROGRAM_ID ?? VERIFIER_PROGRAM_ID,
      attested_signer_pda: process.env.ATTESTED_SIGNER_PDA ?? null,
      measurement: process.env.ENCLAVE_MEASUREMENT ?? null,
      expires_unix: st.expires_unix_timestamp ?? null,
      created_at: new Date().toISOString(),
      note: "Workload key held by the confidential-compute sidecar; registered via Mode A verify_and_register.",
    };
    return new EnclaveSigner(url, raw, bs58.decode(st.public_key), att);
  }
  publicKey() {
    return this.pk;
  }
  async sign(msg: Uint8Array) {
    const res = await fetch(`${this.url}${this.rawSignPath}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: Buffer.from(msg).toString("base64") }),
    });
    if (!res.ok) throw new Error(`enclave sign failed: HTTP ${res.status}`);
    const { signature } = (await res.json()) as { signature: string };
    return bs58.decode(signature);
  }
}
