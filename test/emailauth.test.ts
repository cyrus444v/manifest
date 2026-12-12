import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { dkimSign } from "mailauth";
import { emailAuth, authOk } from "../src/inbox/imap.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pubB64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");
const dns: Record<string, string[][]> = {
  "sel._domainkey.northline-haulage.example": [[`v=DKIM1; k=rsa; p=${pubB64}`]],
  "_dmarc.northline-haulage.example": [["v=DMARC1; p=reject"]],
};
const resolver = async (name: string, rr: string) => {
  if (rr === "TXT" && dns[name]) return dns[name];
  const e: any = new Error("ENOTFOUND"); e.code = "ENOTFOUND"; throw e;
};
const msg = (from: string, body = "Invoice INV-NL-2041: 48,000.00 USDC") =>
  Buffer.from(`From: ${from}\r\nTo: ap@shipper.example\r\nSubject: Invoice\r\nDate: Sat, 12 Dec 2026 10:00:00 +0000\r\nMessage-ID: <x@y>\r\n\r\n${body}\r\n`);
const sign = async (raw: Buffer) => {
  const r: any = await dkimSign(raw, { signatureData: [{ signingDomain: "northline-haulage.example", selector: "sel", privateKey: privateKey.export({ type: "pkcs1", format: "pem" }) }] } as any);
  return Buffer.concat([Buffer.from(r.signatures), raw]);
};

test("DKIM: carrier-domain signed invoice passes and is aligned", async () => {
  const a = await emailAuth(await sign(msg("billing@northline-haulage.example")), { resolver });
  assert.equal(a.dkim, "pass"); assert.equal(a.dkim_domain, "northline-haulage.example"); assert.ok(authOk(a));
});
test("DKIM: body edited after signing fails", async () => {
  const signed = (await sign(msg("billing@northline-haulage.example"))).toString().replace("48,000.00", "98,000.00");
  assert.ok(!authOk(await emailAuth(Buffer.from(signed), { resolver })));
});
test("DKIM: unsigned spoof of carrier From address fails", async () => {
  assert.ok(!authOk(await emailAuth(msg("billing@northline-haulage.example"), { resolver })));
});
