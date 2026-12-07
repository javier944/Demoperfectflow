import { analyzeDocumentFrame } from "./DocumentQuality.js";
import { detectDocumentQuad, documentPhotoQuality, documentTextContrast, fuseRectifiedBurstJpegs, prepareDocumentPhoto, validateDocumentQuad } from "./DocumentPhoto.js";
import { loadDocumentOpenCV } from "./DocumentOpenCV.js";
import { documentOcrBudgetMs } from "./DocumentLocalOcr.js";

const maximumCandidates = 4;
const maximumPixels = 145000;
const minimumCardWidth = 720;
const minimumCardHeight = 450;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const dimensions = source => ({ width: source?.naturalWidth || source?.videoWidth || source?.width || 0,
    height: source?.naturalHeight || source?.videoHeight || source?.height || 0 });

function samplePhoto(source, createCanvas) {
    const { width, height } = dimensions(source);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 48 || height < 36) return null;
    const scale = Math.min(1, 480 / Math.max(width, height), Math.sqrt(maximumPixels / (width * height)));
    let canvas;
    try {
        canvas = createCanvas();
        canvas.width = Math.max(1, Math.floor(width * scale));
        canvas.height = Math.max(1, Math.floor(height * scale));
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context?.getImageData) return null;
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = "high";
        context.drawImage(source, 0, 0, canvas.width, canvas.height);
        return context.getImageData(0, 0, canvas.width, canvas.height);
    } finally {
        if (canvas && canvas !== source) canvas.width = canvas.height = 0;
    }
}

function findQuad(image, cv, guide) {
    if (cv) {
        try {
            const quad = detectDocumentQuad(cv, image, guide);
            if (quad) return quad;
        } catch { /* El detector secundario también es orientativo. */ }
    }
    const found = analyzeDocumentFrame(image);
    if (!found.detected || !Array.isArray(found.corners)) return null;
    return validateDocumentQuad(found.corners.map(point => ({ x: point.x * image.width, y: point.y * image.height })),
        image.width, image.height);
}

function cardPoint(corners, u, v) {
    const [tl, tr, br, bl] = corners;
    return { x: (1 - v) * (tl.x + (tr.x - tl.x) * u) + v * (bl.x + (br.x - bl.x) * u),
        y: (1 - v) * (tl.y + (tr.y - tl.y) * u) + v * (bl.y + (br.y - bl.y) * u) };
}

/** Muestra sólo el interior de las cuatro esquinas, sin bordes de la mesa. */
function sampleCard(image, quad) {
    const corners = quad.orientation === "portrait" ? [quad.corners[3], quad.corners[0], quad.corners[1], quad.corners[2]] : quad.corners;
    const width = Math.min(360, Math.floor(quad.smallestWidth * 0.88));
    const height = Math.min(240, Math.floor(quad.smallestHeight * 0.84));
    if (width < 48 || height < 36) return null;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const point = cardPoint(corners, .06 + x / (width - 1) * .88, .08 + y / (height - 1) * .84);
        const px = Math.max(0, Math.min(image.width - 1.001, point.x));
        const py = Math.max(0, Math.min(image.height - 1.001, point.y));
        const ix = Math.floor(px), iy = Math.floor(py), fx = px - ix, fy = py - iy;
        const a = (iy * image.width + ix) * 4, b = a + 4, c = a + image.width * 4, d = c + 4;
        const offset = (y * width + x) * 4;
        for (let channel = 0; channel < 3; channel++) {
            data[offset + channel] = (1 - fy) * ((1 - fx) * image.data[a + channel] + fx * image.data[b + channel]) +
                fy * ((1 - fx) * image.data[c + channel] + fx * image.data[d + channel]);
        }
        data[offset + 3] = 255;
    }
    return { width, height, data };
}

/** Desempate por detalle distribuido, evitando que una sola arista fuerte domine. */
function sharpnessScore({ data, width, height }) {
    const values = new Float32Array(width * height);
    const cells = Array.from({ length: 24 }, () => ({ count: 0, edges: 0, sharp: 0, curvature: 0 }));
    for (let i = 0; i < values.length; i++) values[i] = data[i * 4] * .299 + data[i * 4 + 1] * .587 + data[i * 4 + 2] * .114;
    for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
        const i = y * width + x;
        const cell = cells[Math.floor(y * 4 / height) * 6 + Math.floor(x * 6 / width)];
        cell.count++;
        const gradient = Math.max(Math.abs(values[i + 1] - values[i - 1]), Math.abs(values[i + width] - values[i - width]));
        if (gradient < 10) continue;
        const curvature = Math.abs(4 * values[i] - values[i - 1] - values[i + 1] - values[i - width] - values[i + width]);
        cell.edges++;
        cell.sharp += Number(gradient >= 35);
        cell.curvature += Math.min(1, curvature / gradient);
    }
    const eligible = cells.filter(cell => cell.edges / Math.max(1, cell.count) >= .035)
        .map(cell => (cell.sharp + cell.curvature) / (2 * cell.edges)).sort((a, b) => a - b);
    return eligible.length ? eligible[Math.floor(eligible.length / 2)] : 0;
}

function sliceRegion({ width, height, data }, x0, y0, w, h) {
    const startX = Math.max(0, Math.min(width - 1, Math.floor(x0)));
    const startY = Math.max(0, Math.min(height - 1, Math.floor(y0)));
    const sliceW = Math.max(1, Math.min(width - startX, Math.floor(w)));
    const sliceH = Math.max(1, Math.min(height - startY, Math.floor(h)));
    const out = new Uint8ClampedArray(sliceW * sliceH * 4);
    for (let y = 0; y < sliceH; y++) {
        const srcOffset = ((startY + y) * width + startX) * 4;
        out.set(data.subarray(srcOffset, srcOffset + sliceW * 4), y * sliceW * 4);
    }
    return { width: sliceW, height: sliceH, data: out };
}

function zoneTextScore(slice) {
    if (!slice || slice.width < 24 || slice.height < 18) return 0;
    const sharpness = sharpnessScore(slice);
    const { contrast, glareFraction } = documentTextContrast(slice);
    const contrastNorm = Math.min(1, contrast / 130);
    const glarePenalty = glareFraction > 0.35 ? (glareFraction - 0.35) * 1.4 : 0;
    return Math.max(0, sharpness * 0.72 + contrastNorm * 0.28 - glarePenalty);
}

// Reverso: evalúa franjas exteriores de MRZ/CIC (27% superior e inferior) sin que un QR central las opaque.
function backBandScore(interior) {
    const rows = Math.floor(interior.height * 0.27);
    if (rows < 18) return 0;
    const topBand = { width: interior.width, height: rows, data: interior.data.subarray(0, rows * interior.width * 4) };
    const bottomBand = { width: interior.width, height: rows, data: interior.data.subarray((interior.height - rows) * interior.width * 4) };
    return Math.max(zoneTextScore(topBand), zoneTextScore(bottomBand));
}

// Frente: evalúa la zona central de datos (nombre/CURP/fechas), libre del retrato tanto a 0° como a 180°.
function frontTextScore(interior) {
    const { width, height } = interior;
    if (width < 48 || height < 36) return 0;
    const dataZone = sliceRegion(interior, width * 0.28, height * 0.15, width * 0.46, height * 0.74);
    return zoneTextScore(dataZone);
}

function nativePreference(candidate) {
    const { width, height } = dimensions(candidate?.source);
    // El tamaño sólo desempata cuando no hay señales ópticas comparables.
    return (candidate?.sourceType === "still" ? 4 : 0) + Math.log2(Math.max(1, width * height));
}

/** La puntuación ordena intentos locales; jamás acredita ni descarta por sí sola. */
export function rankDocumentCandidate(candidate, { createCanvas = () => document.createElement("canvas"), cv = null, side } = {}) {
    const neutral = { tier: 2, score: nativePreference(candidate) };
    try {
        const photo = samplePhoto(candidate.source, createCanvas);
        if (!photo) return neutral;
        const quad = findQuad(photo, cv, candidate.guide);
        // Un contorno no localizado no autoriza puntuar fondo, manos ni muebles.
        if (!quad) return neutral;
        const { width, height } = dimensions(candidate.source);
        const corners = quad.corners.map(point => ({ x: point.x * width / photo.width, y: point.y * height / photo.height }));
        const [tl, tr, br, bl] = corners;
        const horizontalPx = Math.min(distance(tl, tr), distance(bl, br));
        const verticalPx = Math.min(distance(tl, bl), distance(tr, br));
        const [widthPx, heightPx] = quad.orientation === "portrait" ? [verticalPx, horizontalPx] : [horizontalPx, verticalPx];
        const resolution = Math.min(1, widthPx / 2400, heightPx / 1513);
        if (quad.clipped || !quad.framed || widthPx < minimumCardWidth || heightPx < minimumCardHeight) {
            return { tier: 0, score: resolution * 10 };
        }
        const interior = sampleCard(photo, quad);
        if (!interior) return neutral;
        const quality = documentPhotoQuality(interior);
        const inadequate = quality.light !== "good" || quality.glare !== "good" || quality.focus === "check";
        const sideScore = side === "backImage" ? backBandScore(interior) * 18
            : side === "frontImage" ? frontTextScore(interior) * 16 : 0;
        const score = (quality.sharpRegions || 0) * 3 + (quality.detailRegions || 0) * 2 -
            (quality.suspectRegions || 0) * 5 + sharpnessScore(interior) * 25 + resolution * 10 +
            (candidate.sourceType === "still" ? 2 : 0) + sideScore -
            (quality.glare === "check" ? 12 : 0) - (quality.light !== "good" ? 10 : 0);
        return { tier: quality.ready ? 4 : inadequate ? 1 : 3, score };
    } catch {
        return neutral;
    }
}

function resultTier(result, sourceType = null) {
    if (!result?.image) return 0;
    if (result.quality?.failure === "unreadable") return 1;
    if (result.status === "ready") return 4;
    // Un fotograma de vídeo alternativo donde ni se detectó el documento ni se leyó texto
    // nunca debe desplazar a una toma nativa que sí detectó el documento con defecto óptico.
    if (sourceType === "video" && result.quality?.detected === false && result.quality?.localLegibility !== "readable") {
        return 0.5;
    }
    if (result.status === "review") return 3;
    if (result.status === "unavailable") return 2;
    return 0;
}

/** Procesa primero la captura preferida; la lectura local puede elegir otra.
 * El llamador conserva propiedad de Canvas/ImageBitmap/Blob; onPrepared libera
 * cada fuente tras codificar su propia evidencia, sin perder las alternativas.
 * El presupuesto OCR es compartido, no se reinicia para cada candidato.
 */
export async function selectDocumentPhoto(candidates, {
    preparePhoto = prepareDocumentPhoto, createCanvas = () => document.createElement("canvas"),
    isCurrent = () => true, rankPhoto = rankDocumentCandidate, loadOpenCV = loadDocumentOpenCV, onProgress = () => {},
    onPrepared = () => {}, side, reviewPhoto = null, reviewBudgetMs = documentOcrBudgetMs, now = () => performance.now()
} = {}) {
    const list = Array.isArray(candidates) ? candidates.slice(0, maximumCandidates).filter(item => item?.source) : [];
    if (!list.length || !isCurrent()) return null;
    let cv = null, loading;
    // Compartir la carga con el análisis final evita otra inicialización si falla.
    if (list.length > 1 && rankPhoto === rankDocumentCandidate && preparePhoto === prepareDocumentPhoto) {
        loading = Promise.resolve().then(loadOpenCV);
        try { cv = await loading; } catch {}
    }
    if (!isCurrent()) return null;
    const ranked = [];
    for (const [index, candidate] of list.entries()) {
        if (!isCurrent()) return null;
        let ranking;
        if (list.length > 1) {
            try { ranking = await rankPhoto(candidate, { createCanvas, cv, side }); } catch {}
        }
        ranked.push({ candidate, index, tier: Number.isFinite(ranking?.tier) ? ranking.tier : 2,
            score: Number.isFinite(ranking?.score) ? ranking.score : nativePreference(candidate) });
    }
    ranked.sort((a, b) => b.tier - a.tier || b.score - a.score || a.index - b.index);
    const budget = Number.isFinite(reviewBudgetMs) ? Math.max(0, Math.min(documentOcrBudgetMs, reviewBudgetMs)) : documentOcrBudgetMs;
    let deadline = null, best = null, bestTier = -1, bestRead = -1, bestTieScore = -Infinity;
    const rectifiedPool = [];
    const tieScore = item => {
        const q = item?.quality;
        if (!q || typeof q !== "object") return 0;
        const ocr = Number.isFinite(q.localLegibilityScore) ? q.localLegibilityScore : 0;
        const sharp = Number.isFinite(q.fineSharpRegions) ? q.fineSharpRegions : (Number.isFinite(q.sharpRegions) ? q.sharpRegions : 0);
        const suspect = Number.isFinite(q.suspectRegions) ? q.suspectRegions : 0;
        return ocr * 2 + sharp * 3 - suspect * 4;
    };
    const uncertain = result => ({ ...result, status: result.status === "ready" ? "review" : result.status,
        quality: { ...result.quality, ready: false, localLegibility: "unavailable" },
        message: result.status === "ready" ? "No pudimos comprobar la lectura automáticamente. Revisa la fotografía." : result.message });
    for (let i = 0; i < ranked.length; i++) {
        if (!isCurrent()) return null;
        onProgress({ index: i + 1, total: ranked.length });
        const candidate = ranked[i].candidate;
        const { source, originalBlob, sourceType, guide } = candidate;
        let result;
        try {
            result = await preparePhoto(source, { originalBlob, sourceType, guide, createCanvas, isCurrent, side,
                loadOpenCV: loading ? () => loading : loadOpenCV });
        } catch {} finally {
            onPrepared(candidate);
            ranked[i].candidate = null;
        }
        if (!isCurrent()) return null;
        if (typeof reviewPhoto === "function" && resultTier(result) >= 2) {
            if (deadline === null) deadline = now() + budget;
            const remaining = Math.max(0, Math.floor(deadline - now()));
            // Dar dos tercios del presupuesto a la mejor fotografía (40 s de 60)
            // y compartir el resto con sus alternativas, sin reiniciar el plazo.
            const timeoutMs = Math.min(remaining, i < ranked.length - 1 ? Math.floor(budget * 2 / 3) : remaining);
            try { result = timeoutMs > 0 ? await reviewPhoto(result, { timeoutMs }) : uncertain(result); }
            catch { result = uncertain(result); }
        }
        if (!isCurrent()) return null;
        const tier = resultTier(result, sourceType);
        if (tier === 4) return result;
        const read = result?.quality?.localLegibility === "readable" ? 2 : result?.quality?.localLegibility === "review" ? 1 : 0;
        const score = tieScore(result);
        if (result?.corrected === true && (result.fullImage?.base64 || result.image?.base64) && rectifiedPool.length < 3) {
            rectifiedPool.push(result);
        }
        if (result && (tier > bestTier || tier === bestTier && (read > bestRead || read === bestRead && score > bestTieScore))) {
            best = result;
            bestTier = tier;
            bestRead = read;
            bestTieScore = score;
        }
    }
    // Fusión multi-foto anti-holograma cuando la ráfaga obtuvo 2+ rectificadas y persiste reflejo/revisión.
    if (best && bestTier < 4 && rectifiedPool.length >= 2 && best.corrected === true) {
        const alternate = rectifiedPool.find(item => item !== best && (item.fullImage?.base64 || item.image?.base64));
        if (alternate) {
            try {
                const fused = await fuseRectifiedBurstJpegs(
                    best.fullImage || best.image,
                    alternate.fullImage || alternate.image,
                    { createCanvas }
                );
                if (fused.applied && fused.image?.base64 && isCurrent()) {
                    best = {
                        ...best,
                        image: fused.image,
                        fullImage: fused.image,
                        quality: {
                            ...best.quality,
                            antiGlareFusionApplied: true,
                            antiGlarePixelsReplaced: fused.pixelsReplaced
                        }
                    };
                }
            } catch { /* Conserva la mejor toma sin alterar originalImage. */ }
        }
    }
    return best;
}
