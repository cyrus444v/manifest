import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

// Root = web/. Dev: data/ is served as public dir so /receipts.jsonl and
// /attestation.json always reflect the latest run (fetched with no-store).
// publish:web sets WEB_PUBLIC_DIR to a staging dir holding ONLY those two files.
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  envDir: fileURLToPath(new URL(".", import.meta.url)), // never read the repo-root .env
  publicDir: process.env.WEB_PUBLIC_DIR ?? "../data",
  server: { fs: { allow: [".."] } },
  build: { outDir: "dist", emptyOutDir: true },
});
