import { createHash } from "node:crypto";
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODELS_DIR = path.resolve(__dirname, "..", "models");

export const MODEL_MANIFEST = Object.freeze([
    {
        id: "detector",
        filename: "face_detection_yunet_2023mar.onnx",
        minBytes: 150_000,
        urls: [
            "https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
            "https://huggingface.co/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx"
        ]
    },
    {
        id: "antiSpoof",
        filename: "2.7_80x80_MiniFASNetV2.onnx",
        minBytes: 500_000,
        urls: [
            "https://huggingface.co/garciafido/minifasnet-v2-anti-spoofing-onnx/resolve/main/minifasnet_v2.onnx",
            "https://github.com/yakhyo/face-anti-spoofing/releases/download/weights/MiniFASNetV2.onnx",
            "https://huggingface.co/spaces/fffiloni/Face-Anti-Spoofing/resolve/main/2.7_80x80_MiniFASNetV2.onnx"
        ]
    },
    {
        id: "recognizer",
        filename: "w600k_mbf.onnx",
        minBytes: 5_000_000,
        urls: [
            "https://huggingface.co/deepghs/insightface/resolve/main/buffalo_s/w600k_mbf.onnx",
            "https://huggingface.co/immich-app/buffalo_s/resolve/main/recognition/model.onnx",
            "https://github.com/opencv/opencv_zoo/raw/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx"
        ]
    }
]);

async function downloadBuffer(url) {
    const response = await fetch(url, {
        redirect: "follow",
        headers: { "User-Agent": "perfect-flow-liveness-model-installer/1.0" },
        signal: AbortSignal.timeout(120000)
    });
    if (!response.ok) {
        throw new Error(`HTTP ${response.status} al descargar ${url}`);
    }
    const arrayBuffer = await response.arrayBuffer();
    return Buffer.from(arrayBuffer);
}

async function ensureModel(entry) {
    const dest = path.join(MODELS_DIR, entry.filename);
    try {
        const info = await stat(dest);
        if (info.size >= entry.minBytes) {
            console.log(`[ok] ${entry.id}: ${entry.filename} ya existe (${info.size} bytes)`);
            return dest;
        }
    } catch { /* download below */ }

    let lastError = null;
    for (const url of entry.urls) {
        try {
            console.log(`[descargando] ${entry.id} desde ${url}`);
            const bytes = await downloadBuffer(url);
            if (bytes.length < entry.minBytes) {
                throw new Error(`Archivo demasiado pequeno (${bytes.length} bytes < ${entry.minBytes})`);
            }
            const sha256 = createHash("sha256").update(bytes).digest("hex");
            await writeFile(dest, bytes);
            console.log(`[guardado] ${entry.filename} (${bytes.length} bytes, sha256=${sha256.slice(0, 16)}...)`);
            return dest;
        } catch (error) {
            lastError = error;
            console.warn(`[reintento] fallo ${url}: ${error.message}`);
        }
    }
    throw new Error(`No se pudo descargar el modelo ${entry.filename}: ${lastError?.message || "desconocido"}`);
}

async function main() {
    await mkdir(MODELS_DIR, { recursive: true });
    for (const entry of MODEL_MANIFEST) {
        await ensureModel(entry);
    }
    console.log("Todos los modelos ONNX de perfect-flow-liveness estan listos.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().catch(error => {
        console.error(error.message);
        process.exit(1);
    });
}
