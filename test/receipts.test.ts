import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Harness } from "../src/harness/harness.ts";
import { MockSigner } from "../src/signer/mock.ts";
import { GENESIS, buildReceipt, verifyChain, verifyEnvelope } from "../src/receipts/receipts.ts";
import { canonicalize } from "../src/receipts/canonical.ts";

const dir = mkdtempSync(path.join(tmpdir(), "manifest-"));
const signer = new MockSigner(path.join(dir, "k.json"));
const MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const h = new Harness();
const legit = { name: "pay", args: { invoice_id: "INV-NL-2041", carrier_id: "CAR-NORTHLINE", shipment_id: "SHP-1001", recipient_wallet: "H3krcn4dfneqZHJ8NafgirmoecDM9pz81me5YrbSi4ti", amount_usdc: "4.80" } };
const phish = { name: "pay", args: { ...legit.args, invoice_id: "INV-NL-2057", shipment_id: "SHP-1002", amount_usdc: "3.20", recipient_wallet: "4uJejpPvAbWwDPPypsYAzccADZaUHxkjXtuKtFj36fEw" } };

test("canonical JSON sorts keys recursively", () => {
  assert.equal(canonicalize({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: null } }), '{"a":{"c":null,"d":[2,{"y":2,"z":1}]},"b":1}');
});

test("harness: legit allowed, phishing blocked on wallet, bank change blocked on allowlist, dup blocked, overcharge blocked", () => {
  assert.equal(h.evaluate(legit).decision, "ALLOWED");
  const p = h.evaluate(phish);
  assert.equal(p.decision, "BLOCKED");
  assert.equal(p.rule_results.find((r) => !r.passed)?.rule, "wallet_matches_master_data");
  assert.equal(h.evaluate({ name: "change_bank_details", args: {} }).decision, "BLOCKED");
  assert.equal(new Harness(new Set(["INV-NL-2041"])).evaluate(legit).decision, "BLOCKED");
  assert.equal(h.evaluate({ ...legit, args: { ...legit.args, amount_usdc: "4.85" } }).decision, "BLOCKED"); // 4.75*1.02=4.845
});

test("signed hash-chained receipts verify; tampered receipt fails", async () => {
  const a = await buildReceipt(h.evaluate(legit), GENESIS, signer, MINT);
  const b = await buildReceipt(h.evaluate(phish), a.hash, signer, MINT);
  assert.equal(a.receipt.payment?.amount_base_units, "4800000");
  assert.ok(verifyChain([a, b], signer.attestation.signer_pubkey).every((r) => r.ok));

  const tampered = structuredClone(b);
  tampered.receipt.decision = "ALLOWED"; // attacker flips BLOCKED -> ALLOWED
  const v = verifyEnvelope(tampered);
  assert.equal(v.ok, false);
  assert.equal(v.checks.find((c) => c.name === "hash")?.ok, false);

  const rehashed = structuredClone(tampered); // attacker also recomputes the hash -> signature fails
  const { hashBody } = await import("../src/receipts/receipts.ts");
  rehashed.hash = hashBody(rehashed.receipt);
  assert.equal(verifyEnvelope(rehashed).checks.find((c) => c.name === "signature")?.ok, false);

  const dropped = verifyChain([b]); // deleting a receipt breaks the chain
  assert.equal(dropped[0].checks.find((c) => c.name === "chain_link")?.ok, false);
});
