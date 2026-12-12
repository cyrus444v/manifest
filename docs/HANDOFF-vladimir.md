# Handoff: Vladimir – Confidential VM, attestation & Solana verifier

**Project:** Manifest – a trust layer for AI agents that move money (first use case: freight payments).
**Repo:** https://github.com/cyrus444v/manifest
**Your role:** everything that makes the harness *provable*: the Intel TDX confidential VM, the hardware attestation, and registering our key with the Solana Confidential Compute verifier on devnet. Cyrus builds the agent, harness, Solana payments/receipts and the verification page.

---

## 1. Why your part matters

Track 3 requires a verifiable record **using Solana Confidential Compute**. Our proof chain:

1. The harness generates a Solana keypair (Ed25519) **in memory inside the TDX VM**. It is the only key that can move money from the harness wallet.
2. The CPU signs a TDX quote whose `REPORT_DATA` binds that public key (plus a fresh on-chain challenge).
3. The Solana verifier checks the quote and writes an on-chain record: "this key belongs to attested code on genuine Intel TDX hardware".
4. Every payment and every blocked attempt is a Solana transaction signed with that key (Cyrus's part).

→ Anyone can check: every action came from the attested harness, and the agent never had the key.

---

## 2. Verifier facts (from the repo, read this morning)

- Repo: https://github.com/solana-foundation/confidential-compute (devnet beta, unaudited)
- Verifier program id (devnet): `EKfHCTnsbRQfURsdmzkmuoxUx7DVt8WsQ5X7t49ZZZh`
- Reference consumer (devnet): `A5cSGHXvQmAejZSVu3D1HwMuaVBJnrt2khz7GVy4cUZZ`
- **Use Intel TDX, not AMD.** TDX quotes are ECDSA P-256 → verified natively via the `secp256r1` precompile. AMD SEV-SNP (P-384) goes through an experimental Groth16 path that is not the default.
- `REPORT_DATA` for **TDX** is NOT simply pubkey||slot_hash (that is the generic Mode A description). From `tdx.rs::expected_report_data`:
  ```
  composite  = SHA-256(signer || slot_hash || gpu_rim || model)
  REPORTDATA = SHA-512(u32le(42) || "solana-confidential-compute/v1/report-data"
                       || signer || composite || slot_hash || gpu_rim || model || challenge_nonce)
  ```
  `slot_hash` and `challenge_nonce` come from the on-chain challenge, so **issue the challenge first, then request the quote**. `gpu_rim` / `model` = zeros for us (also passed to `verify_tdx_qe_report`). Already implemented in `src/attestation.ts` → `expectedReportData()`.
- TDX flow on the verifier (three instructions):
  1. `issue_tdx_challenge` – pins a fresh slot hash (challenge PDA, seeds `[ChallengeAccount::SEED, [5], nonce]`)
  2. `verify_tdx_qe_report` – Quoting Enclave report signed by the platform PCK key
  3. `verify_tdx_quote` – the TD quote body; checks measurements against the **source-5 allowlist** and that `REPORT_DATA` contains the workload signer, then writes the record
- Result: `AttestedSignerAccount` PDA, seeds `["attested_signer_v2", workload_pubkey]` on the verifier program. Cyrus's verification page will just read this account.
- Code to look at: `programs/solana-confidential-compute-verifier/src/processor.rs` (`process_issue_tdx_challenge`, `process_verify_tdx_qe_report`, `process_verify_tdx_quote`), `src/payload.rs` (instruction layouts), `src/tdx.rs`.

### ⚠️ Known blockers – ask the Solana mentors FIRST
- The TS SDK, Rust SDK, CLI and sidecar daemon in the repo are **empty shells** right now (being rebuilt). Building the instructions by hand is possible but slow.
- The README says the TDX instructions are in the source tree and that you must **deploy a build of this tree before calling them** at that address. They may not be live on devnet yet.
- `verify_tdx_quote` checks our measurements against an **allowlist** controlled by the PolicyRegistry authority. Our VM's measurements may not be on it.

**Questions for the mentors (copy-paste):**
> 1. Are the Intel TDX instructions (`issue_tdx_challenge`, `verify_tdx_qe_report`, `verify_tdx_quote`) live on the devnet verifier `EKfH…ZZZh`?
> 2. Is a standard Google Cloud C3 TDX VM (Ubuntu 24.04) covered by the source-5 allowlist, or can you add our measurement?
> 3. Do you have a working script/example for registering a key, since the SDKs in the repo are empty shells?

---

## 3. Step by step

### Step 1 – Google Cloud (before 11:30)
- Get the hackathon credits from the organizers, create a project (e.g. `manifest-hackathon`).
```sh
gcloud config set project <PROJECT_ID>
gcloud services enable compute.googleapis.com
```

### Step 2 – Create the TDX VM (start right at 11:30)
```sh
gcloud compute instances create manifest-tdx \
  --machine-type=c3-standard-4 \
  --zone=us-central1-a \
  --confidential-compute-type=TDX \
  --maintenance-policy=TERMINATE \
  --image-family=ubuntu-2404-lts-amd64 \
  --image-project=ubuntu-os-cloud
gcloud compute ssh manifest-tdx --zone=us-central1-a
```
If the zone has no capacity, try `us-central1-c` or create it in the console (Security → Confidential VM → Intel TDX), which only offers supported zones.

### Step 3 – Prepare the VM
```sh
# TDX present?
sudo dmesg | grep -i tdx
ls /sys/kernel/config/tsm/report || sudo mount -t configfs none /sys/kernel/config
# Node 24 + git
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs git xxd
git clone https://github.com/cyrus444v/manifest.git
```

### Already in the repo for you
- `scripts/vm-setup.sh` – TDX check, configfs, Node 24, manual quote test
- `src/attestation.ts` – `issueTdxChallenge()` (real instruction, built from payload.rs/processor.rs), `getRecentSlotHash()`, `expectedReportData()`, `attest()` (configfs-tsm), `reportDataFromQuote()`, `attestedSignerPda()`, `isAttested()`. **Only `register()` is a TODO.**
- `src/attest-cli.ts` – runs the whole pipeline and writes `attestation.json` + `quote.bin`
- Reference for `register()`: the verifier's own tests build the full TDX flow incl. the secp256r1 precompile instructions: `programs/solana-confidential-compute-verifier/tests/tdx_handler_tests.rs`
- Not tested against devnet yet (no network from where it was written) – first thing to check.

### Step 4 – Get a TDX quote by hand (checkpoint ~12:30)
The kernel's configfs-tsm interface takes up to 64 bytes of `inblob` and returns the signed quote as `outblob`.
```sh
R=/sys/kernel/config/tsm/report/manifest0
sudo mkdir -p $R
# 64 bytes = 32-byte pubkey + 32-byte slot hash (test with zeros first)
head -c 64 /dev/zero | sudo tee $R/inblob > /dev/null
sudo cat $R/provider          # expect: tdx_guest
sudo cat $R/outblob > quote.bin
ls -l quote.bin
```
Writing a new `inblob` produces a fresh quote (check `generation` if needed).

### Step 5 – `src/attestation.ts` with the real flow (checkpoint ~13:30)
Run `sudo node src/attest-cli.ts --offline` first (quote only), then without `--offline` (needs `PAYER_KEYPAIR` = funded devnet keypair) to issue a real challenge. Check the output line `REPORT_DATA inside quote matches: YES`.
Node must run as root on the VM to write to configfs (`sudo node ...`).
```ts
// Contract with Cyrus's code:
export async function attest(pubkey: Uint8Array, slotHash: Uint8Array): Promise<Buffer>
//  - writes pubkey(32) || slotHash(32) to inblob, returns outblob (the quote)
export async function register(quote: Buffer, signer: Keypair): Promise<string>
//  - runs the verifier flow, returns the tx signature (or throws)
export function attestedSignerPda(pubkey: PublicKey): PublicKey
//  - PDA ["attested_signer_v2", pubkey] on EKfH…ZZZh
```
The slot hash comes from the challenge account (the verifier reads it from the SlotHashes sysvar), not from `getLatestBlockhash`.

### Step 6 – Register with the verifier (target ~15:30)
Depends on the mentors' answers. Options in order:
- **A.** Mentors have a working script → use it with our quote + key.
- **B.** TDX live on devnet but no SDK → build the three instructions by hand from `payload.rs` (secp256r1 precompile instruction + verifier instruction per step).
- **C.** Not possible today → fallback below.

### Step 7 – Run everything on the VM (15:30–16:30)
One process: generate harness wallet in memory → `attest()` → `register()` → start agent. Expose `/attestation` (quote as hex + pubkey) so the verification page can show it.

---

## 4. Fallback if the on-chain registration doesn't work by ~15:30
1. Show the real TDX quote on the verification page and point out that `REPORT_DATA[0..32]` equals the harness wallet that signed every receipt.
2. Verify the quote off-chain with Google's `go-tdx-guest` `check` tool (see Google codelab "TDX CVM attestation and provenance").
3. Pitch line: *"The verifier is live on devnet and our REPORT_DATA is already in its format; on-chain registration is the next step once the SDK is rebuilt."*

---

## 5. Timeline & checkpoints
| Time | You |
|---|---|
| now–11:30 | mentors' questions, GCP credits + project, accept repo invite |
| 11:30–12:30 | VM running, first quote.bin |
| 12:30–13:30 | `attestation.ts` with real pubkey + slot hash |
| 13:30–15:30 | verifier registration |
| 15:30–16:30 | everything on the VM with Cyrus, demo run ×3 |
| 16:30 | code freeze |

## 6. Don'ts
- Never write the harness keypair to disk or commit it. `.gitignore` already blocks `*keypair*.json` and `.env`.
- Stop the VM after the demo: `gcloud compute instances stop manifest-tdx --zone=us-central1-a`.
