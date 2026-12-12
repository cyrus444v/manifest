import { EnclaveSigner } from "./enclave.ts";
import { MockSigner } from "./mock.ts";
import { TdxSigner } from "./tdx.ts";
import type { Signer } from "./types.ts";
export * from "./types.ts";

export async function getSigner(log = console.log): Promise<Signer> {
  const want = (process.env.SIGNER ?? "mock").toLowerCase();
  if (want === "tdx") {
    try {
      const s = await TdxSigner.init(log);
      log(`[signer] INTEL TDX pubkey=${s.attestation.signer_pubkey} MRTD=${s.attestation.measurement?.slice(0, 16)}…`);
      return s;
    } catch (e) {
      const reason = `tdx: ${(e as Error).message}`;
      log(`[signer] TDX unavailable -> falling back to MOCK: ${reason}`);
      return new MockSigner(undefined, reason);
    }
  }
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
