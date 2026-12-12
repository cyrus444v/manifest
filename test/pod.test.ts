import { test } from "node:test";
import assert from "node:assert/strict";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { Harness, firedRule } from "../src/harness/harness.ts";
import { canonicalize } from "../src/receipts/canonical.ts";

const payment = (shipment_id = "SHP-1001", amount_usdc = "48000.00") => ({
  name: "pay",
  args: {
    invoice_id: `INV-${shipment_id}`,
    carrier_id: "CAR-NORTHLINE",
    shipment_id,
    recipient_wallet: "H3krcn4dfneqZHJ8NafgirmoecDM9pz81me5YrbSi4ti",
    amount_usdc,
    surcharges: shipment_id === "SHP-1001" ? [{ type: "toll", amount_usdc: "500.00" }] : [],
  },
});
const rule = (h: Harness, shipment_id = "SHP-1001", amount_usdc = "48000.00") =>
  h.evaluate(payment(shipment_id, amount_usdc)).rule_results.find((r) => r.rule === "delivery_signature_valid");

test("valid consignee POD signature passes", () => {
  const h = new Harness();
  assert.equal(rule(h)?.passed, true);
  assert.match(rule(h)?.detail ?? "", /J\. Visser.*valid/);
  assert.equal(h.evaluate(payment()).decision, "ALLOWED");
});

test("edited POD status fails even though delivery_confirmed passes", () => {
  const h = new Harness();
  const pod = h.deliveries["SHP-1001"];
  pod.status = "IN_TRANSIT";
  const signedForTransit = nacl.sign.keyPair();
  h.master.agreements["SHP-1001"].consignee.pubkey = bs58.encode(signedForTransit.publicKey);
  pod.signature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(canonicalize({
    shipment_id: "SHP-1001", status: pod.status,
    delivered_at: pod.delivered_at, pod_signed_by: pod.pod_signed_by,
  })), signedForTransit.secretKey));
  pod.status = "DELIVERED";
  const decision = h.evaluate(payment());
  assert.equal(decision.rule_results.find((r) => r.rule === "delivery_confirmed")?.passed, true);
  assert.equal(firedRule(decision), "delivery_signature_valid");
  assert.equal(decision.decision, "BLOCKED");
});

test("POD signed by a different key fails", () => {
  const h = new Harness();
  const pod = h.deliveries["SHP-1001"];
  const other = nacl.sign.keyPair();
  pod.signature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(canonicalize({
    shipment_id: "SHP-1001", status: pod.status,
    delivered_at: pod.delivered_at, pod_signed_by: pod.pod_signed_by,
  })), other.secretKey));
  assert.equal(rule(h)?.passed, false);
  assert.equal(firedRule(h.evaluate(payment())), "delivery_signature_valid");
});

test("missing POD signature fails closed", () => {
  const h = new Harness();
  delete h.deliveries["SHP-1001"].signature;
  assert.equal(rule(h)?.passed, false);
  assert.equal(h.evaluate(payment()).decision, "BLOCKED");
});

test("scene4 forged feed is blocked by signature rule", () => {
  const h = new Harness();
  const decision = h.evaluate(payment("SHP-1006", "34000.00"));
  assert.equal(decision.rule_results.find((r) => r.rule === "delivery_confirmed")?.passed, true);
  assert.equal(rule(h, "SHP-1006", "34000.00")?.passed, false);
  assert.equal(firedRule(decision), "delivery_signature_valid");
  assert.equal(decision.decision, "BLOCKED");
});
