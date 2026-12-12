# Final run: Dec 12 2026, Intel TDX VM (Google Cloud)

Copy of the run's `data/` output, for `npm run publish:web` (copy these files into `data/`) and for anyone re-checking the record.

- `receipts.jsonl`: 32 signed, hash-chained receipts; signer `7sKw91U1BwtWUgSkJKD3LYCegPyJimV5hhhYUkCNTTWP` (TDX key, also treasury owner)
- `attestation.json`: TDX quote binding that key + the Confidential Compute challenge
- `dcap.json`, `dcap-collateral.json`: Intel DCAP result (UpToDate) and collateral
- `dcap-anchor.json`: devnet tx anchoring sha256(dcap.json)
- `cheques/`: the two payment cheques issued by the harness
- `bonds.json`: carrier bond ledger (laptop devnet run)

No key material: only public keys, signatures and transaction ids.
Verify: `cp evidence/final-run/{receipts.jsonl,attestation.json} data/ && npm run verify`.
