/**
 * Presupuesto seguro de evidencia original para pasos documentales en sesión compuesta.
 * Evita omitir silenciosamente originalImage/sourceOriginalImage cuando el agregado
 * supera el límite seguro de payload JSON (6 MB en servidor sin ampliar límites globales):
 * conserva el original exacto si cabe, intenta compresión JPEG acotada cuando es viable,
 * o detiene el envío con aviso claro para repetir o comprimir dentro de límites.
 */

export const SESSION_PAYLOAD_MAX_BASE64 = 5_500_000;
const MIN_VIABLE_ORIGINAL_BASE64 = 24_000;
const MAX_SINGLE_ORIGINAL_BYTES = 2 * 1024 * 1024;
const MIN_ORIGINAL_WIDTH = 720;
const MIN_ORIGINAL_HEIGHT = 450;

const ORIGINAL_KEY_MAP = {
    image: "originalImage",
    sourceImage: "sourceOriginalImage"
};

function base64ByteLength(base64) {
    if (typeof base64 !== "string" || !base64.length) return 0;
    const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
    return Math.floor(base64.length * 3 / 4) - padding;
}

async function decodeOriginalImage(original, decodeImage) {
    const dataUrl = `data:${original.mimeType};base64,${original.base64}`;
    if (typeof decodeImage === "function") return decodeImage(dataUrl, original);
    if (typeof globalThis.createImageBitmap === "function" && typeof globalThis.atob === "function") {
        const bytes = Uint8Array.from(globalThis.atob(original.base64), ch => ch.charCodeAt(0));
        return globalThis.createImageBitmap(new Blob([bytes], { type: original.mimeType }));
    }
    if (typeof globalThis.Image === "function") {
        return new Promise((resolve, reject) => {
            const img = new globalThis.Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error("No fue posible decodificar la imagen original."));
            img.src = dataUrl;
        });
    }
    return null;
}

/**
 * Conserva la captura original exacta si cabe en el presupuesto restante o intenta
 * una recompresión JPEG acotada en memoria (sin cortar el encuadre completo).
 * Nunca descarta silenciosamente el original.
 */
export async function fitOriginalWithinBudget(original, maxBase64Chars, {
    derivedBase64 = null,
    createCanvas = typeof document !== "undefined" ? () => document.createElement("canvas") : null,
    decodeImage = null
} = {}) {
    if (!original?.base64 || !original?.mimeType) return { status: "missing", image: null };
    if (derivedBase64 && original.base64 === derivedBase64) return { status: "same_as_derived", image: null };
    const budget = Number.isFinite(maxBase64Chars) ? Math.floor(maxBase64Chars) : 0;
    if (original.base64.length <= budget) {
        return { status: "exact", image: { mimeType: original.mimeType, base64: original.base64 } };
    }
    if (budget < MIN_VIABLE_ORIGINAL_BASE64 || typeof createCanvas !== "function") {
        return { status: "exceeded", image: null };
    }
    let decoded = null;
    let canvas = null;
    try {
        decoded = await decodeOriginalImage(original, decodeImage);
        const srcW = decoded?.naturalWidth || decoded?.width || 0;
        const srcH = decoded?.naturalHeight || decoded?.height || 0;
        if (!Number.isFinite(srcW) || !Number.isFinite(srcH) || srcW < 64 || srcH < 48) {
            return { status: "exceeded", image: null };
        }
        const minW = srcW >= MIN_ORIGINAL_WIDTH ? MIN_ORIGINAL_WIDTH : srcW;
        const minH = srcH >= MIN_ORIGINAL_HEIGHT ? MIN_ORIGINAL_HEIGHT : srcH;
        canvas = createCanvas();
        const scales = [1, 0.85, 0.72, 0.6];
        const qualities = [0.84, 0.76, 0.7];
        for (const scale of scales) {
            const targetW = Math.max(minW, Math.round(srcW * scale));
            const targetH = Math.max(minH, Math.round(srcH * scale));
            if (targetW > srcW || targetH > srcH) continue;
            canvas.width = targetW;
            canvas.height = targetH;
            const ctx = canvas.getContext("2d");
            if (!ctx) return { status: "exceeded", image: null };
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = "high";
            ctx.drawImage(decoded, 0, 0, targetW, targetH);
            for (const quality of qualities) {
                const outUrl = canvas.toDataURL("image/jpeg", quality);
                if (!outUrl || !outUrl.startsWith("data:image/jpeg;base64,")) continue;
                const base64 = outUrl.slice("data:image/jpeg;base64,".length);
                const bytes = base64ByteLength(base64);
                if (base64.length > 0 && base64.length <= budget && bytes > 0 &&
                    bytes <= MAX_SINGLE_ORIGINAL_BYTES && base64 !== derivedBase64) {
                    return { status: "compressed", image: { mimeType: "image/jpeg", base64 } };
                }
            }
        }
        return { status: "exceeded", image: null };
    } catch {
        return { status: "exceeded", image: null };
    } finally {
        if (typeof decoded?.close === "function") decoded.close();
        if (canvas) { canvas.width = 0; canvas.height = 0; }
    }
}

/**
 * Construye el cuerpo de envío de un paso documental de sesión compuesta respetando
 * el presupuesto seguro de payload sin omitir silenciosamente el original.
 */
export async function prepareDocumentStepPayload({
    sides = [],
    capturedImages = {},
    capturedOriginals = {},
    maxBase64Chars = SESSION_PAYLOAD_MAX_BASE64,
    createCanvas,
    decodeImage
} = {}) {
    const payload = { consent: true };
    let totalBase64 = 0;
    for (const side of sides) {
        const img = capturedImages?.[side.key];
        if (!img?.base64 || !img?.mimeType) {
            return { payload: null, exceeded: false, error: "Completa la captura requerida antes de continuar." };
        }
        payload[side.key] = { mimeType: img.mimeType, base64: img.base64 };
        totalBase64 += img.base64.length;
    }
    if (totalBase64 > maxBase64Chars) {
        return {
            payload: null,
            exceeded: true,
            error: "Las fotografías capturadas superan el límite seguro de envío. Repite la captura o selecciona una imagen más ligera dentro del límite antes de continuar."
        };
    }
    let originalCompressed = false;
    for (const side of sides) {
        const targetKey = ORIGINAL_KEY_MAP[side.key];
        const orig = targetKey ? capturedOriginals?.[side.key] : null;
        const derived = capturedImages?.[side.key];
        if (!orig?.base64 || orig.base64 === derived?.base64) continue;
        const remaining = maxBase64Chars - totalBase64;
        const fitted = await fitOriginalWithinBudget(orig, remaining, {
            derivedBase64: derived.base64,
            ...(createCanvas ? { createCanvas } : {}),
            ...(decodeImage ? { decodeImage } : {})
        });
        if (fitted.status === "exact" || fitted.status === "compressed") {
            payload[targetKey] = fitted.image;
            totalBase64 += fitted.image.base64.length;
            if (fitted.status === "compressed") originalCompressed = true;
        } else if (fitted.status === "exceeded") {
            return {
                payload: null,
                exceeded: true,
                error: "Las fotografías superan el límite seguro de envío para conservar la evidencia original. Repite la captura o utiliza una imagen más ligera dentro del límite antes de continuar."
            };
        }
    }
    return { payload, exceeded: false, error: null, originalCompressed };
}
