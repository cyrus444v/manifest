// Build/deploy the Anchor program, initialize policy accounts, and fund its PDA vault.
// Only public addresses and transaction signatures are printed. Key files stay gitignored.
import "dotenv/config";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  Connection, PublicKey, Transaction, sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { getSigner } from "../src/signer/index.ts";
import { toBaseUnits } from "../src/harness/harness.ts";
import { loadKeypair, RPC_URL, withRetry } from "../src/solana/chain.ts";
import {
  PROGRAM_ID, configPda, vaultPda, carrierPda, agreementPda, feePayerPath, initializeIx, setHarnessKeyIx,
  upsertCarrierIx, upsertAgreementIx, writeProgramMetadata,
} from "../src/solana/program.ts";

if (RPC_URL !== "https://api.devnet.solana.com" && !/devnet/i.test(RPC_URL)) {
  throw new Error("T13 deploy script is devnet-only; set RPC_URL to a devnet endpoint");
}
const cliArgs = process.argv.slice(2);
const rotateAt = cliArgs.indexOf("--set-harness-key");
if (rotateAt >= 0) {
  const value = cliArgs[rotateAt + 1];
  if (!value) throw new Error("Usage: --set-harness-key <runtime TDX public key>");
  const newKey = new PublicKey(value);
  const fee = loadKeypair(feePayerPath());
  const conn = new Connection(RPC_URL, "confirmed");
  const config = await conn.getAccountInfo(configPda());
  if (!config || !config.owner.equals(PROGRAM_ID)) throw new Error("Program config missing");
  if (!Buffer.from(config.data.subarray(8, 40)).equals(fee.publicKey.toBuffer())) throw new Error("This wallet is not the config authority");
  const tx = await sendAndConfirmTransaction(conn, new Transaction().add(setHarnessKeyIx(fee.publicKey, newKey)), [fee], { commitment: "confirmed" });
  writeProgramMetadata();
  console.log(`set_harness_key ${newKey.toBase58()}: https://explorer.solana.com/tx/${tx}?cluster=devnet`);
  process.exit(0);
}
const feePath = feePayerPath();
const programKeyPath = process.env.MANIFEST_PROGRAM_KEYPAIR ?? ".keys/manifest-program-t13.json";
const bufferKeyPath = process.env.MANIFEST_BUFFER_KEYPAIR ?? ".keys/manifest-buffer-t13.json";
if (!existsSync(programKeyPath)) throw new Error(`Missing program keypair at ${programKeyPath}`);
if (!existsSync(bufferKeyPath)) throw new Error(`Missing deployment buffer keypair at ${bufferKeyPath}`);
const programKey = loadKeypair(programKeyPath);
if (!programKey.publicKey.equals(PROGRAM_ID)) throw new Error("Program keypair does not match declare_id!/MANIFEST_PROGRAM_ID");
const fee = loadKeypair(feePath);
const conn = new Connection(RPC_URL, "confirmed");
const mint = new PublicKey(process.env.USDC_MINT ?? "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
const signer = await getSigner();
const harnessKey = new PublicKey(signer.publicKey());
const args = new Set(process.argv.slice(2));
const releaseDir = path.join(homedir(), ".local/share/solana/install/releases");
const cliCandidates = [
  ...(process.env.SOLANA_CLI ? [process.env.SOLANA_CLI] : []),
  ...(existsSync(releaseDir) ? readdirSync(releaseDir).filter((x) => x.startsWith("stable-")).map((x) => path.join(releaseDir, x, "solana-release/bin/solana")) : []),
  "solana",
];
const solanaCli = cliCandidates.find((candidate) => {
  try {
    const version = execFileSync(candidate, ["--version"], { encoding: "utf8" });
    const match = version.match(/solana-cli (\d+)\.(\d+)/);
    return !!match && (Number(match[1]) > 4 || Number(match[1]) === 4 && Number(match[2]) >= 3);
  } catch { return false; }
});
if (!solanaCli) throw new Error("Solana CLI >=4.3 is required to deploy SBPFv3; set SOLANA_CLI");

if (!args.has("--skip-build")) {
  execFileSync("cargo", ["build-sbf", "--tools-version", "v1.57", "--arch", "v3", "--manifest-path", "programs/manifest/Cargo.toml"], { stdio: "inherit" });
}
const so = "programs/manifest/target/deploy/manifest.so";
if (!existsSync(so)) throw new Error(`Missing program binary ${so}`);
if (!args.has("--skip-deploy")) {
  execFileSync(solanaCli, [
    "program", "deploy", so, "--program-id", programKeyPath, "--buffer", bufferKeyPath,
    "--fee-payer", feePath, "--upgrade-authority", feePath, "--url", RPC_URL,
  ], { stdio: "inherit" });
}
console.log(`Program: https://explorer.solana.com/address/${PROGRAM_ID.toBase58()}?cluster=devnet`);

const send = (label: string, ixs: Transaction["instructions"]) => withRetry(async () => {
  // Public devnet RPC throttles bursts of transactions during account seeding.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const tx = await sendAndConfirmTransaction(conn, new Transaction().add(...ixs), [fee], { commitment: "confirmed" });
  console.log(`${label}: https://explorer.solana.com/tx/${tx}?cluster=devnet`);
  return tx;
}, label);

const config = await conn.getAccountInfo(configPda());
if (!config) {
  await send("initialize", [initializeIx(fee.publicKey, harnessKey, mint)]);
} else {
  if (!config.owner.equals(PROGRAM_ID)) throw new Error("Config PDA has unexpected owner");
  if (!Buffer.from(config.data.subarray(8, 40)).equals(fee.publicKey.toBuffer())) {
    throw new Error("Configured authority differs from fee payer");
  }
  if (!Buffer.from(config.data.subarray(40, 72)).equals(harnessKey.toBuffer())) {
    await send("set_harness_key", [setHarnessKeyIx(fee.publicKey, harnessKey)]);
  }
}
writeProgramMetadata();

const master = JSON.parse(readFileSync("fixtures/masterdata.json", "utf8")) as {
  carriers: Record<string, { wallet: string }>;
  agreements: Record<string, {
    carrier_id: string;
    agreed_price_usdc: string;
    allowed_surcharges: Record<string, string>;
  }>;
};
const carriers = Object.entries(master.carriers);
const agreements = Object.entries(master.agreements);
const carrierAccounts = await withRetry(() => conn.getMultipleAccountsInfo(
  carriers.flatMap(([id, carrier]) => [carrierPda(id), getAssociatedTokenAddressSync(mint, new PublicKey(carrier.wallet))]),
), "existing carrier accounts", 12);
const agreementAccounts = await withRetry(() => conn.getMultipleAccountsInfo(
  agreements.map(([shipment]) => agreementPda(shipment)),
), "existing agreement accounts", 12);
for (const [index, [id, carrier]] of carriers.entries()) {
  const wallet = new PublicKey(carrier.wallet);
  if (!carrierAccounts[index * 2]) await send(`carrier ${id}`, [upsertCarrierIx(fee.publicKey, id, wallet)]);
  if (!carrierAccounts[index * 2 + 1]) await send(`carrier ATA ${id}`, [createAssociatedTokenAccountIdempotentInstruction(
    fee.publicKey, getAssociatedTokenAddressSync(mint, wallet), wallet, mint,
  )]);
}
for (const [index, [shipment, agreement]] of agreements.entries()) {
  if (agreementAccounts[index]) continue;
  const cap = Object.values(agreement.allowed_surcharges).reduce((sum, amount) => sum + toBaseUnits(amount), 0n);
  await send(`agreement ${shipment}`, [upsertAgreementIx(
    fee.publicKey, shipment, agreement.carrier_id, toBaseUnits(agreement.agreed_price_usdc), cap,
  )]);
}

// The treasury is the CLI fee payer by default. Circle's devnet faucet can fund this public wallet.
const treasuryPath = process.env.TREASURY_KEYPAIR ?? feePath;
const treasury = loadKeypair(treasuryPath);
const treasuryAta = getAssociatedTokenAddressSync(mint, treasury.publicKey);
await send("treasury ATA", [createAssociatedTokenAccountIdempotentInstruction(
  fee.publicKey, treasuryAta, treasury.publicKey, mint,
)]);
const balance = BigInt((await conn.getTokenAccountBalance(treasuryAta)).value.amount);
const desired = toBaseUnits(process.env.VAULT_FUND_USDC ?? "1000000.00");
const vaultBalance = BigInt((await conn.getTokenAccountBalance(vaultPda())).value.amount);
const needed = desired > vaultBalance ? desired - vaultBalance : 0n;
if (needed > 0n && balance >= needed) {
  await withRetry(async () => {
    const tx = await sendAndConfirmTransaction(conn, new Transaction().add(
      createTransferCheckedInstruction(treasuryAta, mint, vaultPda(), treasury.publicKey, needed, 6),
    ), [fee, ...(fee.publicKey.equals(treasury.publicKey) ? [] : [treasury])], { commitment: "confirmed" });
    console.log(`vault funding: https://explorer.solana.com/tx/${tx}?cluster=devnet`);
  }, "vault funding");
} else if (needed > 0n) {
  console.log(`Vault funding pending: treasury ${treasury.publicKey.toBase58()} has ${balance} base units; needs ${needed}. Use Circle devnet faucet, then rerun with --skip-build --skip-deploy.`);
}
console.log(`Vault ${vaultPda().toBase58()} balance=${(await conn.getTokenAccountBalance(vaultPda())).value.uiAmountString} USDC`);
