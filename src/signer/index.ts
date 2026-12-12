import { EnclaveSigner } from "./enclave.ts";
import { MockSigner } from "./mock.ts";
import type { Signer } from "./types.ts";
export * from "./types.ts";

export async function getSigner(log = console.log): Promise<Signer> {
  const want = (process.env.SIGNER ?? "mock").toLowerCase();
  if (want === "enclave") {
    try {
      const s = await EnclaveSigner.init();
      log(`[signer] ENCLAVE ${s.attestation.enclave_mode} pubkey=${s.attestation.signer_pubkey}`);
      return s;
    } catch (e) {
      const reason = (e as Error).message;
      log(`[signer] enclave unavailable -> falling back to MOCK: ${reason}`);
      return new MockSigner(undefined, reason);
    }
  }
  const s = new MockSigner();
  log(`[signer] \x1b[41;97m MOCK ATTESTATION \x1b[0m pubkey=${s.attestation.signer_pubkey}`);
  return s;
}
