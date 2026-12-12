// Test the attestation pipeline end to end.
//
// On the TDX VM (needs root for configfs):
//   sudo node --env-file-if-exists=.env src/attest-cli.ts
// Without a devnet payer (no on-chain challenge, nonce = zeros):
//   sudo node src/attest-cli.ts --offline
// On a laptop (no TDX, skips the quote):
//   node src/attest-cli.ts --offline --mock
//
// Writes attestation.json (public data only) and quote.bin. The harness key stays in memory.

import { Connection, Keypair } from "@solana/web3.js";
import { readFileSync, writeFileSync } from "node:fs";
import { RPC_URL } from "./config.ts";
import {
  attest,
  attestedSignerPda,
  expectedReportData,
  getRecentSlotHash,
  issueTdxChallenge,
  reportDataFromQuote,
} from "./attestation.ts";

const args = new Set(process.argv.slice(2));
const OFFLINE = args.has("--offline");
const MOCK = args.has("--mock");

const connection = new Connection(RPC_URL, "confirmed");
const harness = Keypair.generate(); // in memory only, never written to disk
console.log("Harness public key:", harness.publicKey.toBase58());

let slot: bigint;
let slotHash: Buffer;
let nonce: Buffer;
let challenge: string | null = null;

if (OFFLINE) {
  ({ slot, hash: slotHash } = await getRecentSlotHash(connection));
  nonce = Buffer.alloc(32);
  console.log("Offline mode: recent slot", slot.toString(), "(no on-chain challenge)");
} else {
  const payerPath = process.env.PAYER_KEYPAIR;
  if (!payerPath) throw new Error("Set PAYER_KEYPAIR to a funded devnet keypair file, or use --offline");
  const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(payerPath, "utf8"))));
  const c = await issueTdxChallenge(connection, payer);
  ({ slot, slotHash, nonce } = c);
  challenge = c.challenge.toBase58();
  console.log("Challenge issued:", challenge, "tx", c.txSignature);
}

const reportData = expectedReportData(harness.publicKey, slotHash, nonce);
console.log("REPORT_DATA:", reportData.toString("hex"));

let quoteHex = "";
if (MOCK) {
  console.log("Mock mode: skipping TDX quote");
} else {
  const { provider, quote } = await attest(reportData);
  console.log("Provider:", provider, "| quote bytes:", quote.length);
  const bound = reportDataFromQuote(quote).equals(reportData);
  console.log("REPORT_DATA inside quote matches:", bound ? "YES" : "NO (check quote format/offset)");
  writeFileSync("quote.bin", quote);
  quoteHex = quote.toString("hex");
}

writeFileSync(
  "attestation.json",
  JSON.stringify(
    {
      harnessPublicKey: harness.publicKey.toBase58(),
      attestedSignerPda: attestedSignerPda(harness.publicKey).toBase58(),
      challenge,
      slot: slot.toString(),
      slotHash: slotHash.toString("hex"),
      nonce: nonce.toString("hex"),
      reportData: reportData.toString("hex"),
      quote: quoteHex,
    },
    null,
    2,
  ),
);
console.log("Wrote attestation.json", MOCK ? "" : "and quote.bin");
