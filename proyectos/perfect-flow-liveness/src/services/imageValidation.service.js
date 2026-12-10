import { createHash } from "node:crypto";

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_JSON_BYTES = 14 * 1024 * 1024;

/** Valida formato, firma binaria (JPEG/PNG) y peso máximo de una imagen enviada en base64. */
export function decodeImageInput(image, label = "imagen") {
    if (!image || !["image/jpeg", "image/png"].includes(image.mimeType) || typeof image.base64 !== "string") {
        throw Object.assign(new Error(`Adjunta una ${label} JPEG o PNG válida de hasta 2 MB.`), {
            status: 400,
            code: "INVALID_LIVENESS_IMAGE"
        });
    }
    const bytes = Buffer.from(image.base64, "base64");
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) {
        throw Object.assign(new Error(`La ${label} excede el tamaño permitido de 2 MB.`), {
            status: 400,
            code: "INVALID_LIVENESS_IMAGE"
        });
    }
    const isJpg = image.mimeType === "image/jpeg" && bytes[0] === 0xff && bytes[1] === 0xd8;
    const isPng = image.mimeType === "image/png" && bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
    if (!isJpg && !isPng) {
        throw Object.assign(new Error(`Los bytes de ${label} no corresponden a JPEG o PNG.`), {
            status: 400,
            code: "INVALID_LIVENESS_IMAGE"
        });
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    return { mimeType: image.mimeType, bytes, sha256 };
}

/** Lee y analiza el cuerpo JSON de una petición HTTP respetando el límite máximo de carga. */
export function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        req.on("data", (chunk) => {
            total += chunk.length;
            if (total > MAX_JSON_BYTES) {
                reject(
                    Object.assign(new Error("El cuerpo excede el límite permitido."), {
                        status: 413,
                        code: "PAYLOAD_TOO_LARGE"
                    })
                );
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => {
            try {
                const raw = Buffer.concat(chunks).toString("utf8");
                resolve(raw ? JSON.parse(raw) : {});
            } catch {
                reject(Object.assign(new Error("JSON inválido."), { status: 400, code: "INVALID_JSON" }));
            }
        });
        req.on("error", reject);
    });
}
