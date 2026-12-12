// Anchor the Intel DCAP result on Solana devnet next to the receipts:
//   memo "manifest:dcap:v1:<sha256(data/dcap.json bytes)>:<tcb_status>:<signer>:<challenge PDA>"
// so the published dcap.json can't be swapped later, and it points at the challenge
// account that the Solana Confidential Compute verifier program created for this quote.
//   node scripts/anchor-dcap.mjs            (payer: DCAP_ANCHOR_KEYPAIR or .keys/fee-payer.json)
import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";

const RPC = process.env.RPC_URL ?? "https://api.devnet.solana.com";
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const raw = readFileSync("data/dcap.json");
const dcap = JSON.parse(raw.toString("utf8"));
const att = JSON.parse(readFileSync("data/attestation.json", "utf8"));
if (dcap.signer_pubkey !== att.signer_pubkey) throw new Error("data/dcap.json is for a different signer than data/attestation.json: re-run verify-dcap");
const sha = createHash("sha256").update(raw).digest("hex");
const memo = `manifest:dcap:v1:${sha}:${dcap.verified ? dcap.tcb_status : "FAILED"}:${att.signer_pubkey}:${att.challenge ?? "none"}`;
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.DCAP_ANCHOR_KEYPAIR ?? ".keys/fee-payer.json", "utf8"))));
const conn = new Connection(RPC, "confirmed");
const tx = await sendAndConfirmTransaction(conn, new Transaction().add(new TransactionInstruction({ programId: MEMO, keys: [], data: Buffer.from(memo) })), [payer], { commitment: "confirmed" });
writeFileSync("data/dcap-anchor.json", JSON.stringify({ memo, tx, dcap_sha256: sha, cluster: "devnet", payer: payer.publicKey.toBase58(), anchored_at: new Date().toISOString() }, null, 2) + "\n");
console.log(`anchored DCAP result ${sha.slice(0, 16)}… (${dcap.tcb_status}) tx ${tx}`);
console.log(`https://explorer.solana.com/tx/${tx}?cluster=devnet`);
