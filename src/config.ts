// Shared constants for Manifest.
import { PublicKey } from "@solana/web3.js";

export const RPC_URL = process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";

// Solana Confidential Compute (devnet beta, unaudited)
// https://github.com/solana-foundation/confidential-compute
export const VERIFIER_PROGRAM_ID = new PublicKey("EKfHCTnsbRQfURsdmzkmuoxUx7DVt8WsQ5X7t49ZZZh");
export const CONSUMER_REFERENCE_PROGRAM_ID = new PublicKey("A5cSGHXvQmAejZSVu3D1HwMuaVBJnrt2khz7GVy4cUZZ");

// Solana's built-in Memo program (receipts are written as memos)
export const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
