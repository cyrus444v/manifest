import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

// Root = web/. data/ is served as public dir so /receipts.jsonl and
// /attestation.json always reflect the latest run (fetched with no-store).
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  publicDir: "../data",
  server: { fs: { allow: [".."] } },
});
