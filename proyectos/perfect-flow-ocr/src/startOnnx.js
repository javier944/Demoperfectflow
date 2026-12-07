import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const onnxDir = path.join(root, "python-onnx");
const candidates = process.platform === "win32"
    ? [path.join(onnxDir, ".venv", "Scripts", "python.exe"), "python"]
    : [path.join(onnxDir, ".venv", "bin", "python"), "python3", "python"];
const pythonBin = candidates.find(candidate => !candidate.includes(path.sep) || existsSync(candidate)) || "python";
let inferredHost = "127.0.0.1";
let inferredPort = "4106";
if (process.env.OCR_ONNX_ENGINE_URL) {
    try {
        const parsed = new URL(process.env.OCR_ONNX_ENGINE_URL);
        if (parsed.hostname) inferredHost = parsed.hostname;
        if (parsed.port) inferredPort = parsed.port;
    } catch {}
}
const host = process.env.OCR_ONNX_HOST || inferredHost;
const port = String(Number(process.env.OCR_ONNX_PORT) || Number(inferredPort) || 4106);

const child = spawn(pythonBin, ["-m", "uvicorn", "app:app", "--app-dir", onnxDir, "--host", host, "--port", port], {
    stdio: "inherit",
    env: process.env
});
child.on("exit", code => process.exit(code ?? 0));
