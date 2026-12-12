// Signed, hash-chained receipts for EVERY harness decision.
// File format: one Envelope per line in data/receipts.jsonl.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import nacl from "tweetnacl";
import bs58 from "bs58";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { canonicalize } from "./canonical.ts";
import type { Decision } from "../harness/harness.ts";
import type { Signer } from "../signer/types.ts";

export const GENESIS = "0".repeat(64);
export const RECEIPTS_FILE = process.env.RECEIPTS_FILE ?? "data/receipts.jsonl";

export type ReceiptBody = {
  version: 1;
  receipt_id: string;
  ts: string;
  decision: "ALLOWED" | "BLOCKED" | "HELD";
  tool: string;
  args: Record<string, unknown>;
  rule_results: { rule: string; passed: boolean; detail: string }[];
  invoice_id: string | null;
  carrier_id: string | null;
  prev_receipt_hash: string;
  /** set when decision=ALLOWED && tool=pay: what the harness authorised (hashed + signed) */
  payment: { recipient: string; amount_base_units: string; amount_usdc: string; mint: string } | null;
};
export type Envelope = {
  receipt: ReceiptBody;
  hash: string; // hex sha256(canonical(receipt))
  sig: string; // base58 Ed25519(hash bytes)
  signer_pubkey: string; // base58
  attestation_mock: boolean;
  /** on-chain refs; NOT hashed (tx carries the hash in its memo, so it can't be inside it) */
  chain: { cluster: "devnet"; anchor_tx: string | null; payment_tx: string | null } | null;
};

export const hashBody = (b: ReceiptBody) => bytesToHex(sha256(utf8ToBytes(canonicalize(b))));
export const memoFor = (e: Pick<Envelope, "hash" | "sig">) => `manifest:v1:${e.hash}:${e.sig}`;

export function readEnvelopes(file = RECEIPTS_FILE): Envelope[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

export async function buildReceipt(
  d: Decision,
  prevHash: string,
  signer: Signer,
  mint: string,
): Promise<Envelope> {
  const receipt: ReceiptBody = {
    version: 1,
    receipt_id: randomUUID(),
    ts: new Date().toISOString(),
    decision: d.decision,
    tool: d.tool,
    args: d.args,
    rule_results: d.rule_results,
    invoice_id: d.invoice_id,
    carrier_id: d.carrier_id,
    prev_receipt_hash: prevHash,
    payment: d.transfer ? { ...d.transfer, mint } : null,
  };
  const hash = hashBody(receipt);
  const sig = bs58.encode(await signer.sign(hexToBytes(hash)));
  return {
    receipt,
    hash,
    sig,
    signer_pubkey: bs58.encode(signer.publicKey()),
    attestation_mock: signer.attestation.mock,
    chain: null,
  };
}

export function appendEnvelope(e: Envelope, file = RECEIPTS_FILE) {
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(e) + "\n");
}

export type Check = { ok: boolean; checks: { name: string; ok: boolean; detail?: string }[] };

/** Offline verification of one envelope (hash, signature, optional pinned pubkey). */
export function verifyEnvelope(e: Envelope, expectedPubkey?: string): Check {
  const checks: Check["checks"] = [];
  const h = hashBody(e.receipt);
  checks.push({ name: "hash", ok: h === e.hash, detail: h === e.hash ? undefined : `recomputed ${h}` });
  let sigOk = false;
  try {
    sigOk = nacl.sign.detached.verify(hexToBytes(e.hash), bs58.decode(e.sig), bs58.decode(e.signer_pubkey));
  } catch {}
  checks.push({ name: "signature", ok: sigOk });
  if (expectedPubkey) checks.push({ name: "attested_pubkey", ok: e.signer_pubkey === expectedPubkey });
  return { ok: checks.every((c) => c.ok), checks };
}

/** Verify the whole chain: each receipt valid and linked to its predecessor. */
export function verifyChain(envs: Envelope[], expectedPubkey?: string) {
  let prev = GENESIS;
  return envs.map((e, i) => {
    const v = verifyEnvelope(e, expectedPubkey);
    const linked = e.receipt.prev_receipt_hash === prev;
    v.checks.push({ name: "chain_link", ok: linked, detail: linked ? undefined : `expected prev ${prev}` });
    v.ok = v.checks.every((c) => c.ok);
    prev = e.hash;
    return { index: i, receipt_id: e.receipt.receipt_id, ...v };
  });
}
