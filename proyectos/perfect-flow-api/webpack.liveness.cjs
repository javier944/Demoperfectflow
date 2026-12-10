/** Recursos del detector facial local (YuNet ONNX + onnxruntime-web WASM) empaquetados sin CDN. */
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

const livenessAssetDirectory = "shared/liveness";
const EXPECTED_YUNET_SHA256 = "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4";

function requirePackage(name, version) {
    const pkgDir = path.join(__dirname, "node_modules", name);
    const manifest = path.join(pkgDir, "package.json");
    if (!fs.existsSync(manifest)) {
        throw new Error("Liveness detector: falta el paquete " + name);
    }
    const parsed = JSON.parse(fs.readFileSync(manifest, "utf8"));
    if (parsed.version !== version) {
        throw new Error("Liveness detector: verifica la versión de " + name);
    }
    return pkgDir;
}

function writeLivenessDetectorAssets(destination) {
    const ortWeb = requirePackage("onnxruntime-web", "1.21.0");
    const sourceDir = path.join(__dirname, "public", "liveness-detector");
    const modelPath = path.join(sourceDir, "face_detection_yunet_2023mar.onnx");
    const workerPath = path.join(sourceDir, "worker.js");

    if (!fs.existsSync(modelPath)) {
        throw new Error("Liveness detector: falta face_detection_yunet_2023mar.onnx en public/liveness-detector.");
    }
    const modelBytes = fs.readFileSync(modelPath);
    const actualHash = createHash("sha256").update(modelBytes).digest("hex");
    if (actualHash !== EXPECTED_YUNET_SHA256) {
        throw new Error("Liveness detector: cambió el hash SHA-256 del modelo YuNet.");
    }

    fs.mkdirSync(destination, { recursive: true });
    const ortManifest = JSON.parse(fs.readFileSync(path.join(ortWeb, "package.json"), "utf8"));
    const assets = [
        [path.join(ortWeb, "dist/ort.wasm.min.js"), "ort.wasm.min.js"],
        [path.join(ortWeb, "dist/ort-wasm-simd-threaded.mjs"), "ort-wasm-simd-threaded.mjs"],
        [path.join(ortWeb, "dist/ort-wasm-simd-threaded.wasm"), "ort-wasm-simd-threaded.wasm"],
        [modelPath, "face_detection_yunet_2023mar.onnx"],
        [workerPath, "worker.js"],
    ];
    for (const [origin, name] of assets) {
        fs.copyFileSync(origin, path.join(destination, name));
    }

    fs.writeFileSync(
        path.join(destination, "onnxruntime-NOTICE.txt"),
        `ONNX Runtime Web (${ortManifest.name}@${ortManifest.version})\n` +
            `Licencia: ${ortManifest.license || "MIT"}\n` +
            "Modelo de detección facial YuNet (face_detection_yunet_2023mar.onnx) de OpenCV Zoo (licencia MIT).\n",
    );
}

module.exports = { livenessAssetDirectory, writeLivenessDetectorAssets };
