import path from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createLivenessServer } from "./app.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const localEnvPath = path.resolve(__dirname, "..", ".env");
if (typeof process.loadEnvFile === "function" && existsSync(localEnvPath)) {
    try { process.loadEnvFile(localEnvPath); } catch { /* noop */ }
}

const port = Number(process.env.PERFECT_FLOW_LIVENESS_PORT || process.env.PORT || 4022);
const host = process.env.PERFECT_FLOW_LIVENESS_HOST || "127.0.0.1";

const server = createLivenessServer({ env: process.env });
server.listen(port, host, () => {
    console.log(`[perfect-flow-liveness] escuchando en http://${host}:${port} (Node.js + onnxruntime-node + sharp)`);
});
