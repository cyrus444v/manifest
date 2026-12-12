// Live inbox (INBOX_SOURCE=imap): read_inbox({folder:"live"}) fetches UNSEEN mail
// from a dedicated mailbox. Everything in an email is UNTRUSTED data: it only goes
// to the model as text; the harness decides on every tool call. The sha256 of each
// raw message goes into the read_inbox receipt, so the chain proves what was read.
// Never log credentials or message bodies.
import { createHash } from "node:crypto";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { authenticate } from "mailauth";

export const LIVE_FOLDER = "live";
export const BODY_CAP = 4000; // chars of plain text handed to the model per message

export type InboxMessage = {
  message_id: string;
  from: string;
  subject: string;
  received_at: string;
  body: string;
  channel: "email";
  sha256: string; // of the raw RFC 822 source, hex
  auth?: EmailAuth; // DKIM/DMARC result: the sender DOMAIN signed this message (not our key)
};

// Input authenticity without a key we issue: the carrier's mail server signs every message
// with the domain's DKIM key (published in DNS). dkim=pass for d=<From domain> + dmarc=pass
// means the From address can't be spoofed. Still untrusted CONTENT, but authentic ORIGIN.
export type EmailAuth = { dkim: string; dkim_domain: string | null; dmarc: string; from_domain: string; aligned: boolean };

export async function emailAuth(raw: Buffer, opts: { resolver?: (name: string, rr: string) => Promise<any> } = {}): Promise<EmailAuth> {
  try {
    const r: any = await authenticate(raw, { trustReceived: false, disableArc: true, disableBimi: true, ...(opts.resolver ? { resolver: opts.resolver } : {}) } as any);
    const sigs: any[] = r.dkim?.results ?? [];
    const pass = sigs.find((x) => x.status?.result === "pass");
    const fromDomain = String(r.dmarc?.domain ?? r.headerFrom?.[0]?.split("@")[1] ?? "").toLowerCase();
    const dkimDomain = pass ? String(pass.signingDomain ?? "").toLowerCase() : null;
    const aligned = !!dkimDomain && (dkimDomain === fromDomain || fromDomain.endsWith(`.${dkimDomain}`));
    return { dkim: pass ? "pass" : String(sigs[0]?.status?.result ?? "none"), dkim_domain: dkimDomain, dmarc: String(r.dmarc?.status?.result ?? "none"), from_domain: fromDomain, aligned };
  } catch (e) {
    return { dkim: "temperror", dkim_domain: null, dmarc: "temperror", from_domain: "", aligned: false };
  }
}

export const authOk = (a?: EmailAuth) => !!a && a.dkim === "pass" && a.aligned;
export const authDetail = (msgs: InboxMessage[]) =>
  `email auth: ${msgs.length ? msgs.map((m) => `${m.sha256.slice(0, 12)} dkim=${m.auth?.dkim ?? "n/a"}${m.auth?.dkim_domain ? `(d=${m.auth.dkim_domain})` : ""} dmarc=${m.auth?.dmarc ?? "n/a"} from=${m.auth?.from_domain ?? "?"}${authOk(m.auth) ? " OK" : " UNVERIFIED"}`).join("; ") : "(no messages)"}`;

// Account notices from the mailbox provider (sign-in / security alerts) are not
// invoices: skipped, left unread, not shown to the model, not in the digest.
export const SKIP_SENDERS = /@(accounts\.)?google\.com$/i;

export const useImap = (folder: unknown) => process.env.INBOX_SOURCE === "imap" && folder === LIVE_FOLDER;

/** HTML -> plain text without a DOM: drop script/style, turn block tags into newlines, strip tags, decode basic entities. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const cap = (s: string, n = BODY_CAP) => (s.length > n ? `${s.slice(0, n)}\n[... truncated at ${n} chars]` : s);

/** Raw RFC 822 bytes -> the same message shape as fixtures/inbox.json (+ sha256). */
export async function toInboxMessage(raw: Buffer, fallbackDate?: Date): Promise<InboxMessage> {
  const m = await simpleParser(raw);
  const text = m.text?.trim() ? m.text : m.html ? htmlToText(m.html) : "";
  return {
    message_id: m.messageId ?? `sha256:${createHash("sha256").update(raw).digest("hex").slice(0, 16)}`,
    from: m.from?.value?.[0]?.address ?? m.from?.text ?? "",
    subject: m.subject ?? "",
    received_at: (m.date ?? fallbackDate ?? new Date()).toISOString(),
    body: cap(text.replace(/\r\n/g, "\n").trim()),
    channel: "email",
    sha256: createHash("sha256").update(raw).digest("hex"),
    auth: process.env.EMAIL_AUTH === "0" ? undefined : await emailAuth(raw),
  };
}

export const digestDetail = (msgs: InboxMessage[]) =>
  `inbox digest: ${msgs.length ? msgs.map((m) => m.sha256).join(",") : "(no unseen messages)"}`;

/** Gmail shows app passwords as "abcd efgh ijkl mnop"; pasted values often keep the
 *  spaces or smart quotes. IMAP wants the 16 letters only. Other passwords pass unchanged. */
export function normalizeAppPassword(pw: string): string {
  const unq = pw.trim().replace(/^["'<\u201c\u201d\u2018\u2019]+|["'>\u201c\u201d\u2018\u2019]+$/g, "");
  return /^[a-z]{4}( ?[a-z]{4}){3}$/.test(unq) ? unq.replace(/ /g, "") : pw;
}

/** Fetch all UNSEEN messages in INBOX, oldest first, then mark them \Seen. */
export async function fetchUnseen(): Promise<InboxMessage[]> {
  // Offline test hook: INBOX_EML_DIR=<dir> reads raw .eml files instead of a mailbox (same parsing + DKIM path).
  if (process.env.INBOX_EML_DIR) {
    const { readdirSync, readFileSync } = await import("node:fs");
    const dir = process.env.INBOX_EML_DIR;
    return Promise.all(readdirSync(dir).filter((f) => f.endsWith(".eml")).sort().map((f) => toInboxMessage(readFileSync(`${dir}/${f}`))));
  }
  const { IMAP_HOST, IMAP_PORT, IMAP_USER, IMAP_PASSWORD } = process.env;
  if (!IMAP_HOST || !IMAP_USER || !IMAP_PASSWORD) throw new Error("INBOX_SOURCE=imap needs IMAP_HOST, IMAP_USER, IMAP_PASSWORD in .env");
  const client = new ImapFlow({
    host: IMAP_HOST,
    port: Number(IMAP_PORT ?? 993),
    secure: Number(IMAP_PORT ?? 993) === 993,
    auth: { user: IMAP_USER, pass: normalizeAppPassword(IMAP_PASSWORD) },
    logger: false, // imapflow's logger would print protocol traffic
  });
  try {
    await client.connect();
  } catch (e) {
    const err = e as { authenticationFailed?: boolean; code?: string };
    // never echo the server response: it can contain the user name
    throw new Error(err.authenticationFailed
      ? "IMAP login failed: Gmail needs IMAP enabled and a 16-letter app password (myaccount.google.com/apppasswords) in IMAP_PASSWORD"
      : `IMAP connect failed (${err.code ?? "network"})`);
  }
  const out: InboxMessage[] = [];
  const lock = await client.getMailboxLock("INBOX");
  try {
    const uids = (await client.search({ seen: false }, { uid: true })) || [];
    if (uids.length) {
      const read: number[] = [];
      for await (const msg of client.fetch(uids, { source: true, internalDate: true, envelope: true }, { uid: true })) {
        if (SKIP_SENDERS.test(msg.envelope?.from?.[0]?.address ?? "")) continue;
        if (msg.source) out.push(await toInboxMessage(msg.source, msg.internalDate ? new Date(msg.internalDate) : undefined));
        read.push(msg.uid);
      }
      if (read.length) await client.messageFlagsAdd(read, ["\\Seen"], { uid: true });
    }
  } finally {
    lock.release();
    await client.logout().catch(() => {});
  }
  return out.sort((a, b) => a.received_at.localeCompare(b.received_at));
}
