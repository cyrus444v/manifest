import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import bs58 from "bs58";
import nacl from "tweetnacl";
import {
  Connection, Ed25519Program, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import { buildReceipt, memoFor, type Envelope } from "../src/receipts/receipts.ts";
import { MockSigner } from "../src/signer/mock.ts";
import type { Signer } from "../src/signer/types.ts";
import type { Decision } from "../src/harness/harness.ts";
import { loadKeypair, memoIx, RPC_URL } from "../src/solana/chain.ts";
import {
  configPda, feePayerPath, harnessSigIx, invoicePda, programMessage, recordIx, vaultPda,
} from "../src/solana/program.ts";

const enabled = process.env.PROGRAM_TEST_DEVNET === "1";
const MINT = process.env.USDC_MINT ?? "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const NORTHLINE = "H3krcn4dfneqZHJ8NafgirmoecDM9pz81me5YrbSi4ti";

const payDecision = (invoice: string, recipient: string, amountBase: bigint): Decision => {
  const amountUsdc = (Number(amountBase) / 1_000_000).toFixed(2);
  return {
    decision: "ALLOWED", tool: "pay",
    args: { invoice_id: invoice, carrier_id: "CAR-NORTHLINE", shipment_id: "SHP-1001", recipient_wallet: recipient, amount_usdc: amountUsdc },
    rule_results: [], invoice_id: invoice, carrier_id: "CAR-NORTHLINE",
    transfer: { recipient, amount_base_units: amountBase.toString(), amount_usdc: amountUsdc },
  };
};
const blockedDecision = (invoice: string): Decision => ({
  decision: "BLOCKED", tool: "pay", args: { invoice_id: invoice, shipment_id: "SHP-1001" },
  rule_results: [{ rule: "wallet_matches_master_data", passed: false, detail: "simulated" }],
  invoice_id: invoice, carrier_id: "CAR-NORTHLINE",
});
/** Same receipt hash and receipt sig, but different instruction arguments. */
const tamper = (e: Envelope, patch: (r: Envelope["receipt"]) => void): Envelope => {
  const copy = structuredClone(e);
  patch(copy.receipt);
  return copy;
};

test("v2 program message binds decision, payment and chain link", async () => {
  const signer = new MockSigner();
  const pay = await buildReceipt(payDecision("INV-UNIT", NORTHLINE, 48_000_000_000n), "0".repeat(64), signer, MINT);
  const base = programMessage(pay).toString("hex");
  assert.equal(base.length, 64);
  assert.notEqual(programMessage(tamper(pay, (r) => { r.payment!.amount_base_units = "48000000001"; })).toString("hex"), base);
  assert.notEqual(programMessage(tamper(pay, (r) => { r.invoice_id = "INV-OTHER"; })).toString("hex"), base);
  assert.notEqual(programMessage(tamper(pay, (r) => { r.prev_receipt_hash = "ff".repeat(32); })).toString("hex"), base);
  const blocked = await buildReceipt(blockedDecision("INV-UNIT"), "0".repeat(64), signer, MINT);
  const forged = tamper(blocked, (r) => { r.decision = "ALLOWED"; r.payment = pay.receipt.payment; r.args = pay.receipt.args; });
  assert.notEqual(programMessage(forged).toString("hex"), programMessage(blocked).toString("hex"));
});

test("devnet program enforces signed v2 arguments", { skip: !enabled }, async (t) => {
  const conn = new Connection(RPC_URL, "confirmed");
  const fee = loadKeypair(feePayerPath());
  const mint = new PublicKey(MINT);
  const config = await conn.getAccountInfo(configPda());
  assert.ok(config, "deploy and initialize the program first");
  const prev = Buffer.from(config.data.subarray(72, 104)).toString("hex");
  const real = new MockSigner();
  assert.ok(Buffer.from(config.data.subarray(40, 72)).equals(Buffer.from(real.publicKey())), "test signer must be the configured harness key");
  const otherKey = nacl.sign.keyPair();
  const other: Signer = {
    publicKey: () => otherKey.publicKey,
    sign: async (bytes) => nacl.sign.detached(bytes, otherKey.secretKey),
    attestation: { ...real.attestation, signer_pubkey: bs58.encode(otherKey.publicKey) },
  };

  async function simulate(ed: TransactionInstruction, submitted: Envelope) {
    const latest = await conn.getLatestBlockhash();
    const message = new TransactionMessage({
      payerKey: fee.publicKey, recentBlockhash: latest.blockhash,
      instructions: [ed, recordIx(submitted, fee.publicKey, mint), memoIx(memoFor(submitted))],
    }).compileToV0Message();
    const tx = new VersionedTransaction(message);
    tx.sign([fee]);
    const sim = await conn.simulateTransaction(tx, { sigVerify: true });
    return { err: sim.value.err, logs: (sim.value.logs ?? []).join("\n") };
  }
  async function reject(label: string, ed: TransactionInstruction, submitted: Envelope, expected: RegExp) {
    const r = await simulate(ed, submitted);
    assert.ok(r.err, `${label} unexpectedly succeeded`);
    assert.match(r.logs, expected, `${label}\n${r.logs}`);
    t.diagnostic(`REJECTED ${label}: ${r.logs.match(/Error Code: \w+[^\n]*/)?.[0] ?? JSON.stringify(r.err)}`);
  }

  // 1. A genuine BLOCKED receipt; its v2 signature is replayed with decision=ALLOWED and a payment.
  const blocked = await buildReceipt(blockedDecision("INV-T20-BLOCKED"), prev, real, MINT);
  const blockedSig = await harnessSigIx(blocked, real);
  const ok = await simulate(blockedSig, blocked);
  assert.equal(ok.err, null, ok.logs);
  const payTemplate = await buildReceipt(payDecision("INV-T20-BLOCKED", NORTHLINE, 48_000_000_000n), prev, real, MINT);
  const upgraded = tamper(blocked, (r) => {
    r.decision = "ALLOWED"; r.payment = payTemplate.receipt.payment; r.args = payTemplate.receipt.args;
  });
  await reject("old BLOCKED signature (v2) replayed as ALLOWED", blockedSig, upgraded, /WrongMessage/);
  // Same attack with the v1-style precompile (receipt sig over receipt_hash only), which v1 accepted.
  const v1Ix = Ed25519Program.createInstructionWithPublicKey({
    publicKey: bs58.decode(blocked.signer_pubkey), message: Buffer.from(blocked.hash, "hex"), signature: bs58.decode(blocked.sig),
  });
  await reject("old BLOCKED receipt signature (v1, hash only) replayed as ALLOWED", v1Ix, upgraded, /WrongMessage/);

  // 2. A valid pay signature with a changed amount or invoice id.
  const pay = await buildReceipt(payDecision("INV-T20-VALID", NORTHLINE, 48_000_000_000n), prev, real, MINT);
  const paySig = await harnessSigIx(pay, real);
  await reject("valid signature, amount changed", paySig, tamper(pay, (r) => { r.payment!.amount_base_units = "48900000000"; }), /WrongMessage/);
  await reject("valid signature, invoice id changed", paySig, tamper(pay, (r) => { r.invoice_id = "INV-T20-OTHER"; }), /WrongMessage/);

  // 3. The untouched valid pay succeeds (simulation; real transfers happen in scene1).
  const vault = BigInt((await conn.getTokenAccountBalance(vaultPda())).value.amount);
  const valid = await simulate(paySig, pay);
  if (vault >= 48_000_000_000n) {
    assert.equal(valid.err, null, valid.logs);
    t.diagnostic("ACCEPTED valid signed pay INV-T20-VALID 48,000 USDC (simulation)");
  } else assert.match(valid.logs, /insufficient funds/i);

  // 4. Policy checks still hold with correctly signed arguments.
  const probe = async (label: string, signer: Signer, prevHash: string, recipient: string, amount: bigint, invoice: string, expected: RegExp) => {
    const e = await buildReceipt(payDecision(invoice, recipient, amount), prevHash, signer, MINT);
    await reject(label, await harnessSigIx(e, signer), e, expected);
  };
  await probe("wrong signer", other, prev, NORTHLINE, 48_000_000_000n, "INV-WRONG-SIGNER", /WrongSigner/);
  await probe("broken chain", real, "ff".repeat(32), NORTHLINE, 48_000_000_000n, "INV-BROKEN-CHAIN", /BrokenChain/);
  await probe("attacker recipient", real, prev, fee.publicKey.toBase58(), 48_000_000_000n, "INV-ATTACKER", /WrongRecipient/);
  await probe("overpay", real, prev, NORTHLINE, 60_000_000_000n, "INV-OVERPAY", /Overpay/);
  if (await conn.getAccountInfo(invoicePda("INV-NL-2041"))) {
    await probe("double pay", real, prev, NORTHLINE, 48_000_000_000n, "INV-NL-2041", /AlreadyPaid/);
  } else t.diagnostic("double-pay probe pending scene1 on-chain payment");
});
