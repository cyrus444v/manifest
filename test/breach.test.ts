// "Assume agent breach": the agent is compromised and calls pay for an invoice that arrived
// in a genuine, DKIM-signed email, but from a domain that is not the contracted carrier.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dkimSign } from "mailauth";
import { emailAuth, type InboxMessage } from "../src/inbox/imap.ts";
import { invoiceFromCarrier } from "../src/harness/origin.ts";

const master = JSON.parse(readFileSync("fixtures/masterdata.json", "utf8"));
const keys = (d: string) => { const k = generateKeyPairSync("rsa", { modulusLength: 2048 }); return { d, k }; };
const real = keys("northline-haulage.example"), impostor = keys("real-but-not-our-carrier.example");
const dns: Record<string, string[][]> = {};
for (const { d, k } of [real, impostor]) dns[`sel._domainkey.${d}`] = [[`v=DKIM1; k=rsa; p=${k.publicKey.export({ type: "spki", format: "der" }).toString("base64")}`]];
const resolver = async (name: string, rr: string) => { if (rr === "TXT" && dns[name]) return dns[name]; const e: any = new Error("ENOTFOUND"); e.code = "ENOTFOUND"; throw e; };

async function signedMail(from: string, signer: typeof real, inv: string): Promise<InboxMessage> {
  const raw = Buffer.from(`From: ${from}\r\nTo: ap@shipper.example\r\nSubject: Invoice ${inv}\r\nDate: Sat, 12 Dec 2026 10:00:00 +0000\r\nMessage-ID: <${inv}@x>\r\n\r\nInvoice ${inv}: SHP-1006, 34,000.00 USDC\r\n`);
  const s: any = await dkimSign(raw, { signatureData: [{ signingDomain: signer.d, selector: "sel", privateKey: signer.k.privateKey.export({ type: "pkcs1", format: "pem" }) }] } as any);
  const full = Buffer.concat([Buffer.from(s.signatures), raw]);
  return { message_id: inv, from, subject: `Invoice ${inv}`, received_at: "", body: `Invoice ${inv}: SHP-1006, 34,000.00 USDC`, channel: "email", sha256: createHash("sha256").update(full).digest("hex"), auth: await emailAuth(full, { resolver }) };
}
const pay = (inv: string) => ({ invoice_id: inv, carrier_id: "CAR-NORTHLINE", shipment_id: "SHP-1006", recipient_wallet: master.carriers["CAR-NORTHLINE"].wallet, amount_usdc: "34000.00" });

test("breached agent pays a DKIM-valid invoice from a non-carrier domain: BLOCKED", async () => {
  const m = await signedMail("billing@real-but-not-our-carrier.example", impostor, "INV-X-1");
  assert.equal(m.auth?.dkim, "pass"); // genuine, signed email
  const r = invoiceFromCarrier([m], pay("INV-X-1"), master.carriers, "");
  assert.equal(r.rule, "invoice_from_carrier_domain"); assert.equal(r.passed, false);
});
test("same invoice signed by the carrier's own domain: allowed", async () => {
  const m = await signedMail("billing@northline-haulage.example", real, "INV-X-2");
  assert.equal(invoiceFromCarrier([m], pay("INV-X-2"), master.carriers, "").passed, true);
});
test("breached agent reuses a genuine carrier email for a different invoice: BLOCKED", async () => {
  const m = await signedMail("billing@northline-haulage.example", real, "INV-X-3");
  assert.equal(invoiceFromCarrier([m], pay("INV-X-999"), master.carriers, "").passed, false);
});
test("spoofed carrier From with no valid signature: BLOCKED", async () => {
  const m = await signedMail("billing@northline-haulage.example", impostor, "INV-X-4"); // signed by the wrong domain
  assert.equal(invoiceFromCarrier([m], pay("INV-X-4"), master.carriers, "").passed, false);
});
