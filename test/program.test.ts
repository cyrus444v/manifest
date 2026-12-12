import "dotenv/config";
import { test } from "node:test";
import assert from "node:assert/strict";
import bs58 from "bs58";
import nacl from "tweetnacl";
import {
  Connection, Ed25519Program, PublicKey, TransactionMessage, VersionedTransaction,
} from "@solana/web3.js";
import { buildReceipt, memoFor } from "../src/receipts/receipts.ts";
import { MockSigner } from "../src/signer/mock.ts";
import type { Signer } from "../src/signer/types.ts";
import type { Decision } from "../src/harness/harness.ts";
import { loadKeypair, memoIx, RPC_URL } from "../src/solana/chain.ts";
import { configPda, feePayerPath, invoicePda, recordIx } from "../src/solana/program.ts";
import { vaultPda } from "../src/solana/program.ts";

const enabled = process.env.PROGRAM_TEST_DEVNET === "1";
const MINT = process.env.USDC_MINT ?? "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const NORTHLINE = "H3krcn4dfneqZHJ8NafgirmoecDM9pz81me5YrbSi4ti";

test("devnet program accepts a signed, linked BLOCKED receipt without transferring", { skip: !enabled }, async () => {
  const conn = new Connection(RPC_URL, "confirmed");
  const fee = loadKeypair(feePayerPath());
  const config = await conn.getAccountInfo(configPda());
  assert.ok(config, "deploy and initialize the program first");
  const prev = Buffer.from(config.data.subarray(72, 104)).toString("hex");
  const signer = new MockSigner();
  const decision: Decision = {
    decision: "BLOCKED", tool: "pay", args: { invoice_id: "INV-SIMULATED", shipment_id: "SHP-1002" },
    rule_results: [{ rule: "wallet_matches_master_data", passed: false, detail: "simulated" }],
    invoice_id: "INV-SIMULATED", carrier_id: "CAR-NORTHLINE",
  };
  const envelope = await buildReceipt(decision, prev, signer, MINT);
  const ed = Ed25519Program.createInstructionWithPublicKey({
    publicKey: bs58.decode(envelope.signer_pubkey), message: Buffer.from(envelope.hash, "hex"), signature: bs58.decode(envelope.sig),
  });
  const latest = await conn.getLatestBlockhash();
  const message = new TransactionMessage({
    payerKey: fee.publicKey, recentBlockhash: latest.blockhash,
    instructions: [ed, recordIx(envelope, fee.publicKey, new PublicKey(MINT)), memoIx(memoFor(envelope))],
  }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  tx.sign([fee]);
  const simulated = await conn.simulateTransaction(tx, { sigVerify: true });
  assert.equal(simulated.value.err, null, (simulated.value.logs ?? []).join("\n"));
});

test("devnet ALLOWED payment reaches vault transfer with valid policy accounts", { skip: !enabled }, async (t) => {
  const conn = new Connection(RPC_URL, "confirmed");
  if (await conn.getAccountInfo(invoicePda("INV-NL-2041"))) return t.skip("scene1 invoice already paid");
  const fee = loadKeypair(feePayerPath());
  const config = await conn.getAccountInfo(configPda());
  assert.ok(config);
  const prev = Buffer.from(config.data.subarray(72, 104)).toString("hex");
  const decision: Decision = {
    decision: "ALLOWED", tool: "pay",
    args: { invoice_id: "INV-NL-2041", carrier_id: "CAR-NORTHLINE", shipment_id: "SHP-1001", recipient_wallet: NORTHLINE, amount_usdc: "48000.00" },
    rule_results: [], invoice_id: "INV-NL-2041", carrier_id: "CAR-NORTHLINE",
    transfer: { recipient: NORTHLINE, amount_base_units: "48000000000", amount_usdc: "48000.00" },
  };
  const envelope = await buildReceipt(decision, prev, new MockSigner(), MINT);
  const ed = Ed25519Program.createInstructionWithPublicKey({
    publicKey: bs58.decode(envelope.signer_pubkey), message: Buffer.from(envelope.hash, "hex"), signature: bs58.decode(envelope.sig),
  });
  const latest = await conn.getLatestBlockhash();
  const message = new TransactionMessage({
    payerKey: fee.publicKey, recentBlockhash: latest.blockhash,
    instructions: [ed, recordIx(envelope, fee.publicKey, new PublicKey(MINT)), memoIx(memoFor(envelope))],
  }).compileToV0Message();
  const tx = new VersionedTransaction(message);
  tx.sign([fee]);
  const simulated = await conn.simulateTransaction(tx, { sigVerify: true });
  const vaultBalance = BigInt((await conn.getTokenAccountBalance(vaultPda())).value.amount);
  const logs = (simulated.value.logs ?? []).join("\n");
  if (vaultBalance >= 48_000_000_000n) assert.equal(simulated.value.err, null, logs);
  else {
    assert.ok(simulated.value.err, "empty vault should reject a payment");
    assert.match(logs, /insufficient funds/i);
  }
});

test("devnet program rejects wrong signer, broken chain, attacker recipient, overpay, and duplicate invoice", { skip: !enabled }, async (t) => {
  const conn = new Connection(RPC_URL, "confirmed");
  const fee = loadKeypair(feePayerPath());
  const config = await conn.getAccountInfo(configPda());
  assert.ok(config, "deploy and initialize the program first");
  const prev = Buffer.from(config.data.subarray(72, 104)).toString("hex");
  const scene1Paid = !!await conn.getAccountInfo(invoicePda("INV-NL-2041"));
  const real = new MockSigner();
  assert.ok(Buffer.from(config.data.subarray(40, 72)).equals(Buffer.from(real.publicKey())), "test signer must be the configured harness key");
  const otherKey = nacl.sign.keyPair();
  const other: Signer = {
    publicKey: () => otherKey.publicKey,
    sign: async (bytes) => nacl.sign.detached(bytes, otherKey.secretKey),
    attestation: { ...real.attestation, signer_pubkey: bs58.encode(otherKey.publicKey) },
  };

  async function probe(label: string, signer: Signer, prevHash: string, recipient: string, amount: string, invoice: string, expected: RegExp) {
    const amountBase = BigInt(amount);
    const amountUsdc = (Number(amountBase) / 1_000_000).toFixed(2);
    const decision: Decision = {
      decision: "ALLOWED", tool: "pay",
      args: { invoice_id: invoice, carrier_id: "CAR-NORTHLINE", shipment_id: "SHP-1001", recipient_wallet: recipient, amount_usdc: amountUsdc },
      rule_results: [], invoice_id: invoice, carrier_id: "CAR-NORTHLINE",
      transfer: { recipient, amount_base_units: amountBase.toString(), amount_usdc: amountUsdc },
    };
    const envelope = await buildReceipt(decision, prevHash, signer, MINT);
    const ed = Ed25519Program.createInstructionWithPublicKey({
      publicKey: bs58.decode(envelope.signer_pubkey),
      message: Buffer.from(envelope.hash, "hex"),
      signature: bs58.decode(envelope.sig),
    });
    const latest = await conn.getLatestBlockhash();
    const message = new TransactionMessage({
      payerKey: fee.publicKey, recentBlockhash: latest.blockhash,
      instructions: [ed, recordIx(envelope, fee.publicKey, new PublicKey(MINT)), memoIx(memoFor(envelope))],
    }).compileToV0Message();
    const tx = new VersionedTransaction(message);
    tx.sign([fee]);
    const simulated = await conn.simulateTransaction(tx, { sigVerify: true });
    assert.ok(simulated.value.err, `${label} unexpectedly succeeded`);
    const logs = (simulated.value.logs ?? []).join("\n");
    assert.match(logs, expected, label);
    if (label === "attacker recipient") {
      t.diagnostic(`valid harness signature, attacker wallet ${recipient}: ${logs.match(/Error Code: WrongRecipient[^\n]*/)?.[0] ?? JSON.stringify(simulated.value.err)}`);
    }
  }

  await probe("wrong signer", other, prev, NORTHLINE, "48000000000", "INV-WRONG-SIGNER", /WrongSigner/);
  await probe("broken chain", real, "ff".repeat(32), NORTHLINE, "48000000000", "INV-BROKEN-CHAIN", /BrokenChain/);
  // Demo attack: a real harness key signs an ALLOWED-looking receipt to an attacker wallet.
  await probe("attacker recipient", real, prev, fee.publicKey.toBase58(), "48000000000", "INV-ATTACKER", /WrongRecipient/);
  await probe("overpay", real, prev, NORTHLINE, "60000000000", "INV-OVERPAY", /Overpay/);
  if (scene1Paid) {
    await probe("double pay", real, prev, NORTHLINE, "48000000000", "INV-NL-2041", /AlreadyPaid/);
  } else {
    t.diagnostic("double-pay probe pending scene1 on-chain payment");
  }
});
