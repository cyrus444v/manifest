// invoice_from_carrier_domain: on the live-mail path a pay must be backed by an email that
// (1) carries THIS invoice id, (2) came from the carrier's master-data email_domain or a sender
// listed for it in CARRIER_SENDERS="CAR-ID=addr,...", and (3) passed aligned DKIM.
// A real company with a valid, signed domain that is not the contracted carrier cannot get paid.
import { authOk, type InboxMessage } from "../inbox/imap.ts";

export function invoiceFromCarrier(
  msgs: InboxMessage[], args: Record<string, unknown>, carriers: Record<string, { email_domain?: string }>,
  senders = process.env.CARRIER_SENDERS ?? "",
): { rule: string; passed: boolean; detail: string } {
  const cid = String(args.carrier_id ?? "");
  const dom = String(carriers[cid]?.email_domain ?? "").toLowerCase();
  const extra = senders.split(",").map((x) => x.trim().split("=")).filter(([c, a]) => c === cid && a).map(([, a]) => a.toLowerCase());
  const inv = String(args.invoice_id ?? "");
  const match = msgs.filter((m) => !!inv && `${m.subject}\n${m.body}`.includes(inv)).find((m) => {
    const from = m.from.toLowerCase(), fd = from.split("@")[1] ?? "";
    const fromCarrier = (!!dom && (fd === dom || fd.endsWith(`.${dom}`))) || extra.includes(from);
    return fromCarrier && authOk(m.auth);
  });
  return {
    rule: "invoice_from_carrier_domain", passed: !!match,
    detail: match
      ? `invoice email ${match.sha256.slice(0, 12)} from ${match.from}: DKIM d=${match.auth?.dkim_domain} matches carrier ${cid}`
      : `no DKIM-verified email containing ${inv} from ${cid}'s domain ${dom || "?"}${extra.length ? " or listed senders" : ""} among ${msgs.length} live message(s) (${[...new Set(msgs.map((m) => m.from))].join(", ")})`,
  };
}
