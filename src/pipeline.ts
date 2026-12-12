// Wraps agent + harness: every model tool request -> harness decision ->
// signed hash-chained receipt -> (devnet) memo anchor or USDC pay+memo tx.
import "dotenv/config";
import { runAgent } from "./agent/agent.ts";
import { getSigner, type Signer } from "./signer/index.ts";
import type { Envelope } from "./receipts/receipts.ts";
import { writeFileSync, mkdirSync } from "node:fs";
import { createSession } from "./sidecar/session.ts";

export const USDC_MINT = process.env.USDC_MINT ?? "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

/** On-chain side. NoChain keeps the demo runnable offline (CHAIN=off). */
export interface Chain {
  anchor(e: Envelope): Promise<string>;
  pay(e: Envelope): Promise<string>;
  issueCheque?(e: Envelope): Promise<import("./solana/chain.ts").Cheque>;
  submitCheque?(c: { tx_base64: string }): Promise<string>;
}

export async function makeContext(log = console.log) {
  const signer = await getSigner(log);
  mkdirSync("data", { recursive: true });
  let chain: Chain | null = null;
  if ((process.env.CHAIN ?? "off") === "devnet") {
    const { DevnetChain } = await import("./solana/chain.ts");
    if (process.env.ONE_KEY === "1" && signer.solanaSecretKey) {
      // one key: the attested receipt key also owns the treasury and pays fees (T7, see docs/INNOVATION-cheques-not-keys.md)
      const { Keypair } = await import("@solana/web3.js");
      chain = await DevnetChain.oneKey(Keypair.fromSecretKey(signer.solanaSecretKey()), log);
      signer.attestation.treasury_owner = signer.attestation.signer_pubkey;
    } else chain = await DevnetChain.fromEnv(log);
  } else if (process.env.CHAIN === "program") {
    if (process.env.PROGRAM_REQUIRE_TDX === "1" && signer.attestation.mock) {
      throw new Error("PROGRAM_REQUIRE_TDX=1 refuses a mock signer");
    }
    const { ProgramChain } = await import("./solana/program.ts");
    chain = await ProgramChain.fromEnv(signer.publicKey(), log);
  }
  writeFileSync("data/attestation.json", JSON.stringify(signer.attestation, null, 2));
  return { signer, chain };
}

export async function runScene(
  folder: string,
  ctx: { signer: Signer; chain: Chain | null },
  opts: { harness: boolean } = { harness: true },
  log = console.log,
) {
  const onToolCall = createSession(ctx, opts, log);
  const summary = await runAgent(folder, onToolCall, log);
  if (opts.harness) log(`  summary: ${summary}`);
}
