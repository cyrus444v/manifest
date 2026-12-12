// Refresh demo POD signatures. Private keys exist only in memory and are discarded.
// SHP-1006 is deliberately signed as IN_TRANSIT, then shown as DELIVERED in the feed.
import { readFileSync, writeFileSync } from "node:fs";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { canonicalize } from "../src/receipts/canonical.ts";

type Agreement = { consignee: { name: string; pubkey: string } };
type Pod = { status: string; delivered_at: string; pod_signed_by: string; signature?: string };
const master = JSON.parse(readFileSync("fixtures/masterdata.json", "utf8")) as {
  agreements: Record<string, Agreement>;
};
const deliveries = JSON.parse(readFileSync("fixtures/deliveries.json", "utf8")) as Record<string, Pod>;

for (const [shipment_id, agreement] of Object.entries(master.agreements)) {
  const pod = deliveries[shipment_id];
  if (!pod || !agreement.consignee?.name || agreement.consignee.name !== pod.pod_signed_by) {
    throw new Error(`Missing or mismatched consignee/POD for ${shipment_id}`);
  }
  const keypair = nacl.sign.keyPair();
  agreement.consignee.pubkey = bs58.encode(keypair.publicKey);
  const message = new TextEncoder().encode(canonicalize({
    shipment_id,
    status: shipment_id === "SHP-1006" ? "IN_TRANSIT" : pod.status,
    delivered_at: pod.delivered_at,
    pod_signed_by: pod.pod_signed_by,
  }));
  pod.signature = bs58.encode(nacl.sign.detached(message, keypair.secretKey));
}

writeFileSync("fixtures/masterdata.json", `${JSON.stringify(master, null, 2)}\n`);
writeFileSync("fixtures/deliveries.json", `${JSON.stringify(deliveries, null, 2)}\n`);
console.log("Signed POD fixtures with ephemeral consignee keys; SHP-1006 remains a forged feed entry.");
