/**
 * Alineacion facial por transformacion de similitud (Umeyama 5 puntos)
 * y recorte proporcional 2.7x para anti-spoofing MiniFASNetV2.
 * 100% JavaScript puro (ES modules).
 */

export const ARCFACE_TEMPLATE_112 = Object.freeze([
    Object.freeze([38.2946, 51.6963]), // ojo derecho (izquierda en imagen)
    Object.freeze([73.5318, 51.5014]), // ojo izquierdo (derecha en imagen)
    Object.freeze([56.0252, 71.7366]), // punta de nariz
    Object.freeze([41.5493, 92.3655]), // comisura derecha boca
    Object.freeze([70.7299, 92.2041])  // comisura izquierda boca
]);

/**
 * Estima la transformacion de similitud 2D (rotacion + escala isotropica + traslacion)
 * que mapea `srcPoints` (en imagen original) hacia `dstPoints` (en 112x112):
 *   x' = a * x - b * y + tx
 *   y' = b * x + a * y + ty
 * Devuelve tambien la transformacion inversa (dst -> src) para muestreo bilineal.
 */
export function estimateSimilarityTransform5pt(srcPoints, dstPoints = ARCFACE_TEMPLATE_112) {
    if (!Array.isArray(srcPoints) || srcPoints.length !== 5 || dstPoints.length !== 5) {
        throw new Error("Se requieren exactamente 5 puntos faciales para alinear el rostro.");
    }
    let sx = 0, sy = 0, dx = 0, dy = 0;
    for (let i = 0; i < 5; i++) {
        sx += srcPoints[i][0];
        sy += srcPoints[i][1];
        dx += dstPoints[i][0];
        dy += dstPoints[i][1];
    }
    sx /= 5; sy /= 5; dx /= 5; dy /= 5;

    let denom = 0;
    let numA = 0;
    let numB = 0;
    for (let i = 0; i < 5; i++) {
        const px = srcPoints[i][0] - sx;
        const py = srcPoints[i][1] - sy;
        const qx = dstPoints[i][0] - dx;
        const qy = dstPoints[i][1] - dy;
        denom += px * px + py * py;
        numA += px * qx + py * qy;
        numB += px * qy - py * qx;
    }
    if (denom < 1e-6) {
        throw new Error("Puntos faciales degenerados para alineacion.");
    }
    const a = numA / denom;
    const b = numB / denom;
    const tx = dx - (a * sx - b * sy);
    const ty = dy - (b * sx + a * sy);

    const det = a * a + b * b;
    if (det < 1e-8) {
        throw new Error("Transformacion facial degenerada.");
    }
    // Inversa: [x; y] = (1/det) * [[a, b], [-b, a]] * ([x'; y'] - [tx; ty])
    const ia = a / det;
    const ib = b / det;
    const itx = -(ia * tx + ib * ty);
    const ity = -(-ib * tx + ia * ty);

    return {
        forward: { a, b, tx, ty },
        inverse: { a: ia, b: ib, tx: itx, ty: ity },
        scale: Math.sqrt(det)
    };
}

/**
 * Ordena los 5 landmarks de YuNet garantizando que el ojo con menor X sea el indice 0
 * y la comisura con menor X sea el indice 3 (canonico de ArcFace).
 */
export function canonicalize5Landmarks(landmarks) {
    if (!Array.isArray(landmarks) || landmarks.length !== 5) {
        throw new Error("Se requieren 5 puntos de referencia faciales.");
    }
    const [e0, e1, nose, m0, m1] = landmarks;
    const eyes = e0[0] <= e1[0] ? [e0, e1] : [e1, e0];
    const mouth = m0[0] <= m1[0] ? [m0, m1] : [m1, m0];
    return [eyes[0], eyes[1], nose, mouth[0], mouth[1]];
}

/**
 * Genera una imagen RGB alineada de `outSize x outSize` (por defecto 112x112)
 * mediante interpolacion bilineal desde un buffer RGB crudo de la imagen completa.
 */
export function warpFaceRgb(rawRgb, width, height, landmarks, outSize = 112) {
    const ordered = canonicalize5Landmarks(landmarks);
    const { inverse } = estimateSimilarityTransform5pt(ordered, ARCFACE_TEMPLATE_112);
    const out = new Uint8Array(outSize * outSize * 3);
    const maxX = width - 1;
    const maxY = height - 1;

    for (let y = 0; y < outSize; y++) {
        for (let x = 0; x < outSize; x++) {
            const srcX = inverse.a * x + inverse.b * y + inverse.tx;
            const srcY = -inverse.b * x + inverse.a * y + inverse.ty;
            const outIdx = (y * outSize + x) * 3;
            if (srcX < 0 || srcY < 0 || srcX > maxX || srcY > maxY) {
                out[outIdx] = 0;
                out[outIdx + 1] = 0;
                out[outIdx + 2] = 0;
                continue;
            }
            const x0 = Math.floor(srcX);
            const y0 = Math.floor(srcY);
            const x1 = Math.min(x0 + 1, maxX);
            const y1 = Math.min(y0 + 1, maxY);
            const fx = srcX - x0;
            const fy = srcY - y0;
            const w00 = (1 - fx) * (1 - fy);
            const w10 = fx * (1 - fy);
            const w01 = (1 - fx) * fy;
            const w11 = fx * fy;

            const i00 = (y0 * width + x0) * 3;
            const i10 = (y0 * width + x1) * 3;
            const i01 = (y1 * width + x0) * 3;
            const i11 = (y1 * width + x1) * 3;

            out[outIdx] = Math.round(rawRgb[i00] * w00 + rawRgb[i10] * w10 + rawRgb[i01] * w01 + rawRgb[i11] * w11);
            out[outIdx + 1] = Math.round(rawRgb[i00 + 1] * w00 + rawRgb[i10 + 1] * w10 + rawRgb[i01 + 1] * w01 + rawRgb[i11 + 1] * w11);
            out[outIdx + 2] = Math.round(rawRgb[i00 + 2] * w00 + rawRgb[i10 + 2] * w10 + rawRgb[i01 + 2] * w01 + rawRgb[i11 + 2] * w11);
        }
    }
    return out;
}

/**
 * Calcula el recorte cuadrado proporcional utilizado por MiniFASNetV2 (Silent-Face-Anti-Spoofing).
 * Replica CropImage._get_new_box manteniendo margen contextual alrededor del rostro.
 */
export function computeAntiSpoofCropBox(bbox, imgWidth, imgHeight, scale = 2.7) {
    const x = Math.max(0, bbox.x);
    const y = Math.max(0, bbox.y);
    const w = Math.max(1, bbox.width);
    const h = Math.max(1, bbox.height);
    const effectiveScale = Math.min((imgHeight - 1) / h, Math.min((imgWidth - 1) / w, scale));
    const newW = w * effectiveScale;
    const newH = h * effectiveScale;
    const centerX = x + w / 2;
    const centerY = y + h / 2;

    let left = Math.round(centerX - newW / 2);
    let top = Math.round(centerY - newH / 2);
    let right = Math.round(centerX + newW / 2);
    let bottom = Math.round(centerY + newH / 2);

    if (left < 0) { right -= left; left = 0; }
    if (top < 0) { bottom -= top; top = 0; }
    if (right > imgWidth) { left = Math.max(0, left - (right - imgWidth)); right = imgWidth; }
    if (bottom > imgHeight) { top = Math.max(0, top - (bottom - imgHeight)); bottom = imgHeight; }

    return {
        left: Math.max(0, Math.min(imgWidth - 1, left)),
        top: Math.max(0, Math.min(imgHeight - 1, top)),
        width: Math.max(1, Math.min(imgWidth - Math.max(0, left), right - left)),
        height: Math.max(1, Math.min(imgHeight - Math.max(0, top), bottom - top))
    };
}

/**
 * Calcula una metrica deterministica de apertura ocular (varianza vertical / contraste local)
 * sobre las regiones alrededor de ambos ojos en el buffer RGB crudo.
 */
export function computeEyeOpennessMetric(rawRgb, width, height, landmarks) {
    const [eyeLeftImg, eyeRightImg] = canonicalize5Landmarks(landmarks);
    const interOcular = Math.hypot(eyeRightImg[0] - eyeLeftImg[0], eyeRightImg[1] - eyeLeftImg[1]);
    if (!Number.isFinite(interOcular) || interOcular < 12) return 0;

    const halfW = Math.max(4, Math.round(interOcular * 0.22));
    const halfH = Math.max(3, Math.round(interOcular * 0.14));

    const eyeScore = (cx, cy) => {
        const x0 = Math.max(1, Math.round(cx) - halfW);
        const x1 = Math.min(width - 2, Math.round(cx) + halfW);
        const y0 = Math.max(1, Math.round(cy) - halfH);
        const y1 = Math.min(height - 2, Math.round(cy) + halfH);
        let gradSum = 0;
        let darkCount = 0;
        let total = 0;
        let lumSum = 0;
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                const idx = (y * width + x) * 3;
                const upIdx = ((y - 1) * width + x) * 3;
                const dnIdx = ((y + 1) * width + x) * 3;
                const lum = 0.299 * rawRgb[idx] + 0.587 * rawRgb[idx + 1] + 0.114 * rawRgb[idx + 2];
                const lumUp = 0.299 * rawRgb[upIdx] + 0.587 * rawRgb[upIdx + 1] + 0.114 * rawRgb[upIdx + 2];
                const lumDn = 0.299 * rawRgb[dnIdx] + 0.587 * rawRgb[dnIdx + 1] + 0.114 * rawRgb[dnIdx + 2];
                gradSum += Math.abs(lumDn - lumUp);
                lumSum += lum;
                total++;
            }
        }
        if (!total) return 0;
        const meanLum = lumSum / total;
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                const idx = (y * width + x) * 3;
                const lum = 0.299 * rawRgb[idx] + 0.587 * rawRgb[idx + 1] + 0.114 * rawRgb[idx + 2];
                if (lum < meanLum * 0.72) darkCount++;
            }
        }
        const verticalEdge = gradSum / total;
        const irisDarkRatio = darkCount / total;
        return Number((verticalEdge * 0.7 + irisDarkRatio * 60).toFixed(4));
    };

    const leftScore = eyeScore(eyeLeftImg[0], eyeLeftImg[1]);
    const rightScore = eyeScore(eyeRightImg[0], eyeRightImg[1]);
    return Number(((leftScore + rightScore) / 2).toFixed(4));
}

/**
 * Calcula nitidez (varianza del Laplaciano en luminancia) dentro del bounding box facial.
 */
export function computeFaceSharpness(rawRgb, width, height, bbox) {
    const x0 = Math.max(1, Math.round(bbox.x));
    const y0 = Math.max(1, Math.round(bbox.y));
    const x1 = Math.min(width - 2, Math.round(bbox.x + bbox.width));
    const y1 = Math.min(height - 2, Math.round(bbox.y + bbox.height));
    const step = Math.max(1, Math.floor(Math.max(x1 - x0, y1 - y0) / 80));
    let sum = 0;
    let sumSq = 0;
    let count = 0;
    const lumAt = (x, y) => {
        const i = (y * width + x) * 3;
        return 0.299 * rawRgb[i] + 0.587 * rawRgb[i + 1] + 0.114 * rawRgb[i + 2];
    };
    for (let y = y0; y <= y1; y += step) {
        for (let x = x0; x <= x1; x += step) {
            const lap = -4 * lumAt(x, y) + lumAt(x - 1, y) + lumAt(x + 1, y) + lumAt(x, y - 1) + lumAt(x, y + 1);
            sum += lap;
            sumSq += lap * lap;
            count++;
        }
    }
    if (!count) return 0;
    const mean = sum / count;
    return Number(Math.max(0, sumSq / count - mean * mean).toFixed(2));
}
