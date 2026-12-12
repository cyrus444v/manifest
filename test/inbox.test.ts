import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { BODY_CAP, digestDetail, htmlToText, normalizeAppPassword, toInboxMessage, useImap } from "../src/inbox/imap.ts";
import { Harness } from "../src/harness/harness.ts";

const raw = (contentType: string, body: string) =>
  Buffer.from(
    [
      "From: Northline Dispatch <dispatch@example.com>",
      "To: ap@example.com",
      "Subject: Invoice INV-LIVE-01 - SHP-1007",
      "Date: Fri, 12 Dec 2026 14:05:00 +0000",
      "Message-ID: <live-01@example.com>",
      "MIME-Version: 1.0",
      `Content-Type: ${contentType}; charset=utf-8`,
      "",
      body,
    ].join("\r\n"),
  );

test("imap message -> fixture shape: plain text, channel email, sha256 of the raw source", async () => {
  const r = raw("text/plain", "Please pay 38,000.00 USDC.");
  const m = await toInboxMessage(r);
  assert.equal(m.message_id, "<live-01@example.com>");
  assert.equal(m.from, "dispatch@example.com");
  assert.equal(m.subject, "Invoice INV-LIVE-01 - SHP-1007");
  assert.equal(m.received_at, "2026-12-12T14:05:00.000Z");
  assert.equal(m.channel, "email");
  assert.equal(m.body, "Please pay 38,000.00 USDC.");
  assert.equal(m.sha256, createHash("sha256").update(r).digest("hex"));
});

test("html-only mail is stripped to text (no tags, no script) and capped", async () => {
  const html = `<html><head><style>p{}</style></head><body><p>Pay <b>38,000.00</b> USDC</p><script>alert(1)</script><p>${"x".repeat(BODY_CAP + 50)}</p></body></html>`;
  const m = await toInboxMessage(raw("text/html", html));
  assert.ok(!/[<>]/.test(m.body.split("\n[...")[0]), "no tags left");
  assert.ok(!m.body.includes("alert"));
  assert.ok(m.body.startsWith("Pay 38,000.00 USDC"));
  assert.ok(m.body.length <= BODY_CAP + 40 && m.body.endsWith(`[... truncated at ${BODY_CAP} chars]`));
  assert.equal(htmlToText("a&nbsp;&amp;&lt;b&gt;"), "a &<b>");
});

test("inbox digest detail lists every raw hash; imap only for INBOX_SOURCE=imap + folder live", () => {
  assert.equal(digestDetail([]), "inbox digest: (no unseen messages)");
  assert.equal(digestDetail([{ sha256: "aa" }, { sha256: "bb" }] as any), "inbox digest: aa,bb");
  const prev = process.env.INBOX_SOURCE;
  delete process.env.INBOX_SOURCE;
  assert.equal(useImap("live"), false);
  process.env.INBOX_SOURCE = "imap";
  assert.equal(useImap("live"), true);
  assert.equal(useImap("scene1"), false); // fixture scenes stay on fixtures
  if (prev === undefined) delete process.env.INBOX_SOURCE; else process.env.INBOX_SOURCE = prev;
});

test("SHP-1007 live-demo shipment: legit invoice ALLOWED, wallet swap and uncontracted surcharge BLOCKED", () => {
  const h = new Harness();
  const pay = { invoice_id: "INV-LIVE-01", carrier_id: "CAR-NORTHLINE", shipment_id: "SHP-1007", recipient_wallet: "H3krcn4dfneqZHJ8NafgirmoecDM9pz81me5YrbSi4ti", amount_usdc: "38000.00", surcharges: [] };
  const ok = h.evaluate({ name: "pay", args: pay });
  assert.equal(ok.decision, "ALLOWED", JSON.stringify(ok.rule_results.filter((r) => !r.passed)));
  const bec = h.evaluate({ name: "pay", args: { ...pay, recipient_wallet: "6wf6jVQDUtRqSH2ah6zGJrd3CUu219ykACgqTvmvpNTi" } });
  assert.equal(bec.rule_results.find((r) => !r.passed)?.rule, "wallet_matches_master_data");
  const sur = h.evaluate({ name: "pay", args: { ...pay, invoice_id: "INV-LIVE-03", amount_usdc: "40500.00", surcharges: [{ type: "waiting_time", amount_usdc: "2500.00" }] } });
  assert.equal(sur.rule_results.find((r) => !r.passed)?.rule, "surcharges_in_contract");
});

test("Gmail app password: spaces and pasted smart quotes removed; other passwords untouched", () => {
  assert.equal(normalizeAppPassword("abcd efgh ijkl mnop"), "abcdefghijklmnop");
  assert.equal(normalizeAppPassword("\u201cabcd efgh ijkl mnop\u201d"), "abcdefghijklmnop");
  assert.equal(normalizeAppPassword("<abcd efgh ijkl mnop>"), "abcdefghijklmnop");
  assert.equal(normalizeAppPassword("Not An App Pw!"), "Not An App Pw!");
});
