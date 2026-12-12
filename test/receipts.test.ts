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

// ---- logistics rules (contracted surcharges, four-eyes approval) ----
const KESTREL = "fhdPigvict5FFpPYh2iXYS97oBqYPEk1U7QctV6potF";
const kf = (shipment_id: string, amount_usdc: string, surcharges: unknown[]) => ({
  name: "pay",
  args: { invoice_id: `KF-${shipment_id}`, carrier_id: "CAR-KESTREL", shipment_id, recipient_wallet: KESTREL, amount_usdc, surcharges },
});
const fired = (d: { rule_results: { rule: string; passed: boolean }[] }) => d.rule_results.find((r) => !r.passed)?.rule;

test("surcharges: contracted surcharge allowed, uncontracted blocked, over-cap blocked, hidden surcharge blocked", () => {
  assert.equal(h.evaluate(kf("SHP-1003", "6.30", [{ type: "fuel", amount_usdc: "0.30" }])).decision, "ALLOWED");
  const wait = h.evaluate(kf("SHP-1003", "6.90", [{ type: "waiting time", amount_usdc: "0.90" }]));
  assert.equal(wait.decision, "BLOCKED");
  assert.equal(fired(wait), "surcharges_in_contract");
  assert.equal(fired(h.evaluate(kf("SHP-1003", "6.50", [{ type: "fuel", amount_usdc: "0.50" }]))), "surcharges_in_contract");
  assert.equal(fired(h.evaluate(kf("SHP-1003", "6.90", []))), "amount_within_tolerance"); // surcharge not declared
  assert.equal(h.evaluate({ ...legit, args: { ...legit.args, surcharges: [{ type: "toll", amount_usdc: "0.05" }] } }).decision, "ALLOWED");
});

test("four-eyes: valid invoice above threshold is HELD (not paid); invalid one above threshold is BLOCKED", () => {
  const big = h.evaluate(kf("SHP-1004", "24.50", [{ type: "fuel", amount_usdc: "0.50" }]));
  assert.equal(big.decision, "HELD");
  assert.equal(fired(big), "below_approval_threshold");
  assert.equal(big.transfer, undefined);
  const bigFraud = h.evaluate({ ...kf("SHP-1004", "24.50", [{ type: "fuel", amount_usdc: "0.50" }]), args: { ...kf("SHP-1004", "24.50", []).args, recipient_wallet: "EYpVRyJHQA1vEDeRf8ntpyxxf6eSSfwGFZMV7gBnZ3Xa", surcharges: [{ type: "fuel", amount_usdc: "0.50" }] } });
  assert.equal(bigFraud.decision, "BLOCKED");
});

test("HELD receipts are signed and chain like any other", async () => {
  const held = await buildReceipt(h.evaluate(kf("SHP-1004", "24.50", [{ type: "fuel", amount_usdc: "0.50" }])), GENESIS, signer, MINT);
  assert.equal(held.receipt.decision, "HELD");
  assert.equal(held.receipt.payment, null);
  assert.ok(verifyEnvelope(held).ok);
});
