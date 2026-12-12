// Offline check of the TDX key binding in data/attestation.json:
//   1. REPORT_DATA recomputed from (signer_pubkey, slot_hash, nonce) == attestation.report_data
//   2. == REPORT_DATA inside the quote
//   3. prints MRTD (the VM measurement) and the on-chain challenge tx
// Intel signature-chain (DCAP) verification is what verify_tdx_quote does on Solana.
import { readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { expectedReportData } from "../src/attestation.ts";
import { mrtdFromQuote, reportDataOf } from "../src/signer/tdx.ts";

const a = JSON.parse(readFileSync(process.argv[2] ?? "data/attestation.json", "utf8"));
if (a.mock || !a.quote_hex) {
  console.log(`MOCK ATTESTATION (no TDX quote). ${a.fallback_reason ?? ""}`);
  process.exit(1);
}
const quote = Buffer.from(a.quote_hex, "hex");
const recomputed = expectedReportData(new PublicKey(a.signer_pubkey), Buffer.from(a.slot_hash, "hex"), Buffer.from(a.nonce, "hex"));
const inQuote = Buffer.from(reportDataOf(quote));
const ok1 = recomputed.toString("hex") === a.report_data;
const ok2 = inQuote.equals(recomputed);
const mrtd = Buffer.from(mrtdFromQuote(quote)).toString("hex");
console.log(`signer        ${a.signer_pubkey}`);
console.log(`quote         ${quote.length} bytes, version ${quote[0] | (quote[1] << 8)}`);
console.log(`${ok1 ? "✅" : "❌"} REPORT_DATA recomputed from signer + challenge matches attestation.json`);
console.log(`${ok2 ? "✅" : "❌"} REPORT_DATA inside the hardware quote matches`);
console.log(`${mrtd === a.measurement ? "✅" : "❌"} MRTD ${mrtd}`);
console.log(`   challenge  ${a.challenge ?? "none (offline)"}${a.challenge_tx ? `  https://explorer.solana.com/tx/${a.challenge_tx}?cluster=devnet` : ""}`);
console.log(`   registration on-chain: ${a.attested_signer_pda ?? "pending (devnet TDX BackendPolicy missing)"}`);
process.exit(ok1 && ok2 ? 0 : 1);
