import { analyzeDocumentFrame } from "./DocumentQuality.js";
import { loadDocumentOpenCV } from "./DocumentOpenCV.js";


// Sólo geometría y calidad fotográfica. No acredita identidad ni validez del INE.
const ratioINE = 85.6 / 54;
const maxBytes = 2 * 1024 * 1024;
const upscaleMinWidth = 720;
const upscaleTriggerWidth = 1560;
const upscaleMaxWidth = 2000;
const upscaleMaxPixels = 2600000;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const cross = (a, b, c) => (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function orderDocumentCorners(points) {
    if (!Array.isArray(points) || points.length !== 4 ||
        points.some(point => !Number.isFinite(point?.x) || !Number.isFinite(point?.y))) return null;
    const center = points.reduce((sum, point) => ({ x: sum.x + point.x / 4, y: sum.y + point.y / 4 }), { x: 0, y: 0 });
    const sorted = points.map(point => ({ x: point.x, y: point.y })).sort((a, b) =>
        Math.atan2(a.y - center.y, a.x - center.x) - Math.atan2(b.y - center.y, b.x - center.x));
    const first = sorted.reduce((best, point, index) => point.x + point.y < sorted[best].x + sorted[best].y ? index : best, 0);
    const corners = [...sorted.slice(first), ...sorted.slice(0, first)];
    if (corners.some((point, index) => cross(point, corners[(index + 1) % 4], corners[(index + 2) % 4]) <= 0.01)) return null;
    // Convención: esquinas de la foto en orden TL, TR, BR, BL, no del texto.
    // La orientación de la tarjeta se decide más adelante por sus lados largos.
    const [tl, tr, br, bl] = corners;
    if (tr.x <= tl.x || br.x <= bl.x || bl.y <= tl.y || br.y <= tr.y) return null;
    return corners;
}

function areaOf(corners) {
    return Math.abs(corners.reduce((sum, point, index) => {
        const next = corners[(index + 1) % 4];
        return sum + point.x * next.y - point.y * next.x;
    }, 0)) / 2;
}

export function validateDocumentQuad(points, width, height, guide = null) {
    const corners = orderDocumentCorners(points);
    if (!corners || !(width > 0) || !(height > 0)) return null;
    const [tl, tr, br, bl] = corners;
    const top = distance(tl, tr), bottom = distance(bl, br), left = distance(tl, bl), right = distance(tr, br);
    const across = (top + bottom) / 2, along = (left + right) / 2;
    const orientation = across >= along ? "landscape" : "portrait";
    const cardWidth = Math.max(across, along), cardHeight = Math.min(across, along);
    const proportion = cardWidth / cardHeight;
    const area = areaOf(corners) / (width * height);
    const sides = Math.min(top, bottom) / Math.max(top, bottom) >= 0.58 &&
        Math.min(left, right) / Math.max(left, right) >= 0.58;
    const maxTilt = 32 * Math.PI / 180;
    const angles = [Math.atan2(tr.y - tl.y, tr.x - tl.x), Math.atan2(br.y - bl.y, br.x - bl.x),
        Math.atan2(bl.x - tl.x, bl.y - tl.y), Math.atan2(br.x - tr.x, br.y - tr.y)];
    // Descarta contornos interiores y rectángulos muy distintos de la forma de una tarjeta.
    if (area < 0.11 || area > 0.96 || proportion < 1.13 || proportion > 2.25 || !sides ||
        angles.some(value => Math.abs(value) > maxTilt)) return null;
    const normalized = corners.map(point => ({ x: point.x / width, y: point.y / height }));
    const center = normalized.reduce((sum, point) => ({ x: sum.x + point.x / 4, y: sum.y + point.y / 4 }), { x: 0, y: 0 });
    const bounds = { left: Math.min(...normalized.map(point => point.x)), right: Math.max(...normalized.map(point => point.x)),
        top: Math.min(...normalized.map(point => point.y)), bottom: Math.max(...normalized.map(point => point.y)) };
    const validGuide = guide && [guide.left, guide.right, guide.top, guide.bottom].every(Number.isFinite) &&
        guide.left >= 0 && guide.top >= 0 && guide.right <= 1 && guide.bottom <= 1 &&
        guide.right - guide.left > 0.3 && guide.bottom - guide.top > 0.25;
    const frame = validGuide ? guide : { left: 0, top: 0, right: 1, bottom: 1 };
    const fw = frame.right - frame.left, fh = frame.bottom - frame.top;
    const guideAligned = Math.abs(center.x - (frame.left + frame.right) / 2) <= fw * 0.24 &&
        Math.abs(center.y - (frame.top + frame.bottom) / 2) <= fh * 0.24 &&
        bounds.right - bounds.left >= fw * 0.58 && bounds.bottom - bounds.top >= fh * 0.38 &&
        normalized.every(point => point.x > frame.left + fw * 0.012 && point.x < frame.right - fw * 0.012 &&
            point.y > frame.top + fh * 0.012 && point.y < frame.bottom - fh * 0.012);
    // La guía es orientativa. La foto puede corregirse si las esquinas reales están
    // completas dentro de la imagen y existe resolución suficiente (comprobada después).
    const framed = area >= 0.16 && normalized.every(point =>
        point.x > 0.012 && point.x < 0.988 && point.y > 0.012 && point.y < 0.988);
    return { corners, normalized, bounds, framed, guideAligned, area, proportion, cardWidth, cardHeight, orientation,
        smallestWidth: orientation === "landscape" ? Math.min(top, bottom) : Math.min(left, right),
        smallestHeight: orientation === "landscape" ? Math.min(left, right) : Math.min(top, bottom) };
}

function edgeSupport(values, width, height, corners, channels = 1, requireVisibleExterior = false) {
    const pixelIndex = (x, y) => (clamp(Math.round(y), 0, height - 1) * width + clamp(Math.round(x), 0, width - 1)) * channels;
    const sides = corners.map((a, index) => {
        const b = corners[(index + 1) % 4], length = distance(a, b);
        const nx = -(b.y - a.y) / length, ny = (b.x - a.x) / length;
        const samples = Math.max(18, Math.min(90, Math.round(length / 5)));
        const positive = [0, 0, 0, 0], negative = [0, 0, 0, 0];
        // Compara ambos lados del borde, omitiendo esquinas redondeadas.
        const baseOffset = clamp(Math.min(width, height) * 0.009, 2, 7);
        let observed = 0;
        for (let i = 0; i < samples; i++) {
            const t = 0.09 + 0.82 * i / (samples - 1);
            const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
            // Cerca del borde de la foto se comprueba que AMBOS lados de la
            // transicion existen, no se reutilizan pixeles truncados del limite.
            let offset = baseOffset;
            if (requireVisibleExterior) {
                const mx = Math.abs(nx) < 1e-6 ? Infinity : Math.min(x, width - 1 - x) / Math.abs(nx);
                const my = Math.abs(ny) < 1e-6 ? Infinity : Math.min(y, height - 1 - y) / Math.abs(ny);
                offset = Math.min(offset, Math.min(mx, my) / 1.65);
                if (offset < 2) continue;
            }
            observed++;
            const indices = [pixelIndex(x + nx * offset, y + ny * offset),
                pixelIndex(x + nx * offset * 1.5, y + ny * offset * 1.5),
                pixelIndex(x - nx * offset, y - ny * offset),
                pixelIndex(x - nx * offset * 1.5, y - ny * offset * 1.5)];
            const count = (delta, channel, minimum) => {
                if (delta >= minimum) positive[channel]++;
                else if (delta <= -minimum) negative[channel]++;
            };
            const difference = c => (values[indices[0] + c] + values[indices[1] + c] -
                values[indices[2] + c] - values[indices[3] + c]) / 2;
            const r = difference(0);
            if (channels === 4) {
                const g = difference(1), b = difference(2);
                count(r * .299 + g * .587 + b * .114, 0, 10);
                // Sólo contraste cromático sostenido en el mismo canal y signo;
                // no sumamos ruido multicolor de diferentes posiciones.
                count(r, 1, 18); count(g, 2, 18); count(b, 3, 18);
            } else count(r, 0, 10);
        }
        return { score: Math.max(...positive, ...negative) / samples, observed: observed / samples };
    });
    const scores = sides.map(side => side.score);
    return { scores, minimum: Math.min(...scores), mean: scores.reduce((sum, value) => sum + value, 0) / 4,
        observedMinimum: Math.min(...sides.map(side => side.observed)) };
}

function sameQuad(a, b, width, height) {
    return a.corners.every((point, index) => Math.hypot((point.x - b.corners[index].x) / width,
        (point.y - b.corners[index].y) / height) <= Math.min(.025, Math.sqrt(Math.min(a.area, b.area)) * .04));
}

// Varias mascaras del mismo plastico pueden delimitar unos pixeles diferentes.
// Solo unimos variantes proximas de la MISMA silueta, nunca tarjetas distintas.
function samePhysicalOutline(a, b) {
    if (Math.min(a.area, b.area) / Math.max(a.area, b.area) < .86) return false;
    return a.normalized.every((point, i) => Math.hypot(point.x - b.normalized[i].x,
        point.y - b.normalized[i].y) <= .035);
}

// Una tarjeta cortada puede dejar un contorno abierto en Canny. Cuando la
// silueta segmentada conserva tres bordes contrastantes y el cuarto coincide
// exactamente con el borde de la foto, sabemos que falta margen. Esto sólo
// bloquea; jamás se usa la silueta parcial para corregir la perspectiva.
function clippedDocument(cv, smooth, gray, width, height, guide) {
    const mask = new cv.Mat();
    try {
        cv.threshold(smooth, mask, 0, 255, cv.THRESH_BINARY | cv.THRESH_OTSU);
        for (let polarity = 0; polarity < 2; polarity++) {
            if (polarity) cv.bitwise_not(mask, mask);
            const contours = new cv.MatVector(), hierarchy = new cv.Mat();
            try {
                cv.findContours(mask, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
                for (let i = 0; i < contours.size(); i++) {
                    const contour = contours.get(i), approx = new cv.Mat();
                    try {
                        const area = Math.abs(cv.contourArea(contour));
                        if (area < width * height * 0.20 || area > width * height * 0.85) continue;
                        const length = cv.arcLength(contour, true);
                        for (const epsilon of [0.02, 0.03, 0.04]) {
                            cv.approxPolyDP(contour, approx, length * epsilon, true);
                            if (approx.rows !== 4 || !cv.isContourConvex(approx)) continue;
                            const points = approx.data32S;
                            const quad = validateDocumentQuad([0, 1, 2, 3].map(n => ({ x: points[n * 2], y: points[n * 2 + 1] })),
                                width, height, guide);
                            if (!quad || quad.framed) continue;
                            const sides = quad.normalized.map((a, j) => {
                                const b = quad.normalized[(j + 1) % 4];
                                return (a.x <= .004 && b.x <= .004) || (a.x >= .996 && b.x >= .996) ||
                                    (a.y <= .004 && b.y <= .004) || (a.y >= .996 && b.y >= .996);
                            });
                            if (sides.filter(Boolean).length !== 1) continue;
                            const support = edgeSupport(gray.data, width, height, quad.corners);
                            if (support.scores.filter((_, j) => !sides[j]).every(score => score >= .60)) {
                                return { ...quad, confidence: support.mean, clipped: true, framed: false };
                            }
                        }
                    } finally {
                        approx.delete();
                        contour.delete();
                    }
                }
            } finally {
                hierarchy.delete();
                contours.delete();
            }
        }
        return null;
    } finally {
        mask.delete();
    }
}

export function detectDocumentQuad(cv, image, guide = null, isCurrent = () => true, diagnostics = {}) {
    const { width, height } = image;
    const mats = [];
    const track = mat => { mats.push(mat); return mat; };
    const candidates = [];
    try {
        if (!isCurrent()) return null;
        const src = track(cv.matFromImageData(image)), gray = track(new cv.Mat()), smooth = track(new cv.Mat());
        cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
        cv.GaussianBlur(gray, smooth, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);
        const kernel = track(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3)));
        // Todos los detectores aportan candidatos, no veredictos. La geometría,
        // el contraste sostenido de los cuatro bordes y la ausencia de ambigüedad
        // son comunes a todos, también si el reverso tiene muchos detalles.
        const scan = (mask, method) => {
            const contours = new cv.MatVector(), hierarchy = new cv.Mat();
            try {
                cv.morphologyEx(mask, mask, cv.MORPH_CLOSE, kernel);
                cv.findContours(mask, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
                // Recorremos los contornos sin retener referencias WASM.
                for (let i = 0; i < contours.size(); i++) {
                    if (i % 32 === 0 && !isCurrent()) break;
                    const contour = contours.get(i), approx = new cv.Mat();
                    try {
                        const area = Math.abs(cv.contourArea(contour));
                        if (area < width * height * 0.10 || area > width * height * 0.97) continue;
                        const length = cv.arcLength(contour, true);
                        const tryPoly = sourceContour => {
                            const peri = sourceContour === contour ? length : cv.arcLength(sourceContour, true);
                            for (const epsilon of [0.012, 0.020, 0.030, 0.040]) {
                                cv.approxPolyDP(sourceContour, approx, peri * epsilon, true);
                                if (approx.rows !== 4 || !cv.isContourConvex(approx)) continue;
                                const coords = approx.data32S;
                                const quad = validateDocumentQuad([0, 1, 2, 3].map(n => ({ x: coords[n * 2], y: coords[n * 2 + 1] })),
                                    width, height, guide);
                                if (!quad) continue;
                                // La confirmación se hace contra la foto original del
                                // detector, no contra la máscara que figura el contorno.
                                const support = edgeSupport(image.data, width, height, quad.corners, 4);
                                if (support.minimum < 0.42 || support.mean < 0.58) continue;
                                const score = support.mean * 0.65 + quad.area * 0.30 +
                                    (1 - Math.min(1, Math.abs(quad.proportion - ratioINE))) * 0.05;
                                const candidate = { ...quad, confidence: support.mean, score, detector: method };
                                const duplicate = candidates.findIndex(item => sameQuad(item, candidate, width, height));
                                if (duplicate < 0) candidates.push(candidate);
                                else if (candidates[duplicate].score < score) candidates[duplicate] = candidate;
                                return true;
                            }
                            return false;
                        };
                        if (!tryPoly(contour) && typeof cv.convexHull === "function") {
                            const hull = new cv.Mat();
                            try {
                                cv.convexHull(contour, hull, false, true);
                                tryPoly(hull);
                            } finally {
                                hull.delete();
                            }
                        }
                    } finally {
                        approx.delete();
                        contour.delete();
                    }
                }
            } finally {
                hierarchy.delete();
                contours.delete();
            }
        };
        const mask = track(new cv.Mat());
        const edgesOf = (source, low, high, method) => {
            if (!isCurrent()) return;
            cv.Canny(source, mask, low, high);
            scan(mask, method);
        };
        edgesOf(smooth, 32, 90, "canny");
        edgesOf(smooth, 60, 150, "canny");
        // La segmentación de silueta complementa los bordes abiertos de Canny
        // cuando hay texto, códigos o reflejos cerca del perímetro.
        if (isCurrent()) {
            cv.threshold(smooth, mask, 0, 255, cv.THRESH_BINARY | cv.THRESH_OTSU);
            scan(mask, "segmentation");
            cv.threshold(smooth, mask, 0, 255, cv.THRESH_BINARY_INV | cv.THRESH_OTSU);
            scan(mask, "segmentation");
        }
        const confident = () => {
            candidates.sort((a, b) => b.score - a.score);
            return candidates[0]?.framed && candidates[0].area >= .30 && candidates[0].confidence >= .75 &&
                (!candidates[1] || candidates[0].score - candidates[1].score >= .07);
        };
        // Contrastes discretos o de color: sólo se amplía la búsqueda cuando
        // los métodos primarios no distinguen un documento completo.
        if (!confident()) edgesOf(smooth, 12, 34, "canny-low-contrast");
        if (!confident() && isCurrent()) {
            const channel = track(new cv.Mat(height, width, cv.CV_8UC1)), filtered = track(new cv.Mat());
            for (let c = 0; c < 3 && isCurrent(); c++) {
                const data = channel.data;
                for (let i = 0; i < data.length; i++) data[i] = image.data[i * 4 + c];
                cv.GaussianBlur(channel, filtered, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);
                edgesOf(filtered, 18, 52, "color");
            }
        }
        // Iluminación irregular o sombras sobre superficies poco contrastadas:
        // umbral adaptativo local, siempre confirmado contra los bordes reales RGBA.
        if (!confident() && isCurrent() && typeof cv.adaptiveThreshold === "function") {
            const blockSize = Math.max(21, (Math.round(Math.min(width, height) * 0.08) | 1));
            cv.adaptiveThreshold(smooth, mask, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, blockSize, 5);
            scan(mask, "adaptive");
            cv.adaptiveThreshold(smooth, mask, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY_INV, blockSize, 5);
            scan(mask, "adaptive");
        }
        // Segmentación cromática CIE LAB (canal b y distancia cromática al fondo exterior):
        // separa el plástico de la credencial sobre mesas de madera, beige, mármol o superficies claras,
        // siempre confirmada contra los bordes reales RGBA.
        if (!confident() && isCurrent() && Number.isInteger(cv.COLOR_RGBA2RGB) && Number.isInteger(cv.COLOR_RGB2Lab) &&
            typeof cv.split === "function") {
            const rgb = track(new cv.Mat()), lab = track(new cv.Mat());
            const labBlur = track(new cv.Mat()), labMask = track(new cv.Mat());
            const kClose = track(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(15, 15)));
            const kOpen = track(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(11, 11)));
            cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);
            cv.cvtColor(rgb, lab, cv.COLOR_RGB2Lab);
            const channels = track(new cv.MatVector());
            cv.split(lab, channels);
            const labB = track(channels.get(2));
            cv.GaussianBlur(labB, labBlur, new cv.Size(7, 7), 0, 0, cv.BORDER_DEFAULT);
            cv.threshold(labBlur, labMask, 0, 255, cv.THRESH_BINARY_INV | cv.THRESH_OTSU);
            cv.morphologyEx(labMask, labMask, cv.MORPH_CLOSE, kClose);
            cv.morphologyEx(labMask, labMask, cv.MORPH_OPEN, kOpen);
            scan(labMask, "lab-chroma");
            if (!confident() && isCurrent()) {
                const distMat = track(new cv.Mat(height, width, cv.CV_8UC1));
                const labData = lab.data;
                const bx = Math.max(2, Math.round(width * 0.04));
                const by = Math.max(2, Math.round(height * 0.04));
                let sumL = 0, sumA = 0, sumB = 0, borderCount = 0;
                for (let y = 0; y < height; y += 2) {
                    for (let x = 0; x < width; x += 2) {
                        if (y < by || y >= height - by || x < bx || x >= width - bx) {
                            const idx = (y * width + x) * 3;
                            sumL += labData[idx];
                            sumA += labData[idx + 1];
                            sumB += labData[idx + 2];
                            borderCount++;
                        }
                    }
                }
                const bgL = sumL / Math.max(1, borderCount);
                const bgA = sumA / Math.max(1, borderCount);
                const bgB = sumB / Math.max(1, borderCount);
                const out = distMat.data;
                for (let i = 0, j = 0; j < out.length; i += 3, j++) {
                    const delta = Math.abs(labData[i] - bgL) * 0.8 +
                        Math.abs(labData[i + 1] - bgA) * 1.8 +
                        Math.abs(labData[i + 2] - bgB) * 1.8;
                    out[j] = delta > 255 ? 255 : Math.round(delta);
                }
                cv.GaussianBlur(distMat, labBlur, new cv.Size(9, 9), 0, 0, cv.BORDER_DEFAULT);
                cv.threshold(labBlur, labMask, 0, 255, cv.THRESH_BINARY | cv.THRESH_OTSU);
                const kCloseBg = track(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(21, 21)));
                cv.morphologyEx(labMask, labMask, cv.MORPH_CLOSE, kCloseBg);
                cv.morphologyEx(labMask, labMask, cv.MORPH_OPEN, kOpen);
                scan(labMask, "lab-background");
            }
        }
        if (!isCurrent()) return null;
        candidates.sort((a, b) => b.score - a.score);
        const first = candidates[0];
        if (!first) return clippedDocument(cv, smooth, gray, width, height, guide);
        const contenders = candidates.filter(candidate => first.score - candidate.score < .07);
        // No confundir doble borde o sombra proxima del mismo documento con dos tarjetas.
        // Dos tarjetas competidoras no deben seleccionarse por otro detector arbitrariamente.
        if (contenders.some(candidate => !samePhysicalOutline(first, candidate))) {
            diagnostics.ambiguous = true;
            return null;
        }
        // Preferir el perimetro externo ya medido para no perder datos del borde.
        return contenders.reduce((best, candidate) => candidate.area > best.area ? candidate : best, first);
    } finally {
        mats.reverse().forEach(mat => mat.delete());
    }
}

function largestWhiteRegion(white, width, height) {
    const visited = new Uint8Array(white.length), queue = new Int32Array(white.length);
    let maximum = 0;
    for (let i = 0; i < white.length; i++) {
        if (!white[i] || visited[i]) continue;
        let start = 0, end = 1;
        queue[0] = i;
        visited[i] = 1;
        while (start < end) {
            const index = queue[start++], x = index % width;
            const neighbors = [x > 0 ? index - 1 : -1, x < width - 1 ? index + 1 : -1, index - width, index + width];
            for (const next of neighbors) {
                if (next >= 0 && next < white.length && white[next] && !visited[next]) {
                    visited[next] = 1;
                    queue[end++] = next;
                }
            }
        }
        maximum = Math.max(maximum, end);
    }
    return maximum / white.length;
}

// Comprobación de detalle óptico distribuido, no reconocimiento de texto.
// Una foto con una mitad bien enfocada puede ocultar la otra tras una media global.
export function documentRegionQuality(image) {
    const { data, width, height } = image || {};
    if (!data || width < 48 || height < 36 || width * height > 150000 || data.length !== width * height * 4) {
        return { legibility: "unknown", sharpRegions: 0, suspectRegions: 0 };
    }
    const values = new Float32Array(width * height), columns = 6, rows = 4;
    const cells = Array.from({ length: columns * rows }, () => ({ count: 0, edges: 0, strong: 0,
        gradient: 0, curvature: 0, minimum: 255, maximum: 0 }));
    for (let i = 0; i < values.length; i++) {
        const offset = i * 4;
        values[i] = data[offset] * 0.299 + data[offset + 1] * 0.587 + data[offset + 2] * 0.114;
    }
    for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
        const i = y * width + x, value = values[i];
        const cell = cells[Math.floor(y * rows / height) * columns + Math.floor(x * columns / width)];
        cell.count++;
        cell.minimum = Math.min(cell.minimum, value);
        cell.maximum = Math.max(cell.maximum, value);
        const gradient = Math.max(Math.abs(values[i + 1] - values[i - 1]), Math.abs(values[i + width] - values[i - width]));
        if (gradient < 8) continue;
        cell.edges++;
        cell.strong += Number(gradient >= 35);
        cell.gradient += gradient;
        cell.curvature += Math.abs(4 * value - values[i - 1] - values[i + 1] - values[i - width] - values[i + width]);
    }
    const sharp = [], suspect = [];
    cells.forEach((cell, i) => {
        const contrast = cell.maximum - cell.minimum;
        const density = cell.edges / Math.max(1, cell.count);
        const crisp = cell.strong / Math.max(1, cell.edges);
        const curvature = cell.curvature / Math.max(1, cell.gradient);
        // Nunca exigimos texto en cada mosaico: fotografía, logotipos y blancos de la
        // credencial pueden ser perfectamente válidos. Sólo consideramos zonas con textura.
        if (contrast >= 35 && density >= 0.025 && crisp >= 0.25 && curvature >= 0.46) sharp.push(i);
        else if (contrast >= 30 && density >= 0.08 && crisp < 0.35 && curvature < 0.34) suspect.push(i);
    });
    const hasNeighbor = i => suspect.some(j =>
        Math.abs(j % columns - i % columns) + Math.abs(Math.floor(j / columns) - Math.floor(i / columns)) === 1);
    const suspectRegions = suspect.filter(hasNeighbor).length;
    const columnsWithDetail = new Set(sharp.map(i => i % columns)).size;
    const rowsWithDetail = new Set(sharp.map(i => Math.floor(i / columns))).size;
    // Una región aislada no permite saber si es texto o fotografía. Varias zonas
    // contiguas de detalle débil obligan a repetir; las dudas se revisan visualmente.
    const legibility = suspectRegions >= 6 && sharp.length >= 3 ? "check" :
        suspectRegions >= 2 || sharp.length < 5 || columnsWithDetail < 2 || rowsWithDetail < 2 ? "unknown" : "good";
    return { legibility, sharpRegions: sharp.length, suspectRegions };
}

// Segundas señales de calidad sobre la imagen que realmente recibe el OCR (no sólo previsualización).
export function documentPhotoQuality(image) {
    const { data, width, height } = image || {};
    if (!data || width < 48 || height < 36 || width * height > 150000 || data.length !== width * height * 4) {
        return { light: "unknown", focus: "unknown", glare: "unknown", ready: false };
    }
    const values = new Float32Array(width * height), white = new Uint8Array(values.length);
    const cells = Array.from({ length: 24 }, () => ({ count: 0, detail: 0, bright: 0, total: 0 }));
    let mean = 0, dark = 0, bright = 0;
    for (let i = 0; i < values.length; i++) {
        const offset = i * 4;
        const lum = data[offset] * 0.299 + data[offset + 1] * 0.587 + data[offset + 2] * 0.114;
        values[i] = lum;
        white[i] = data[offset] >= 248 && data[offset + 1] >= 248 && data[offset + 2] >= 248 ? 1 : 0;
        mean += lum;
        if (lum < 35) dark++;
        if (white[i]) bright++;
    }
    const count = values.length;
    let energy = 0, samples = 0;
    for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
        const i = y * width + x;
        const cell = cells[Math.min(3, Math.floor(y * 4 / height)) * 6 + Math.min(5, Math.floor(x * 6 / width))];
        const lap = 4 * values[i] - values[i - 1] - values[i + 1] - values[i - width] - values[i + width];
        energy += lap * lap;
        samples++;
        cell.count++;
        cell.total += values[i];
        cell.bright += white[i];
        if (Math.abs(lap) >= 16) cell.detail++;
    }
    const detailRegions = cells.filter(cell => cell.detail / Math.max(1, cell.count) >= 0.035).length;
    const brightFraction = bright / count;
    // El papel blanco no es por sí solo evidencia de sobreexposición. Exigimos
    // pérdida de textura para bloquear zonas saturadas, especialmente en fondos claros.
    const light = mean / count < 48 || dark / count > 0.62 ? "dark" :
        ((mean / count > 237 || brightFraction > 0.68) && detailRegions < 5) ? "bright" : "good";
    const focus = light !== "good" ? "unknown" :
        energy / Math.max(1, samples) >= 250 && detailRegions >= 5 ? "good" : "check";
    const glareRegions = cells.filter(cell => cell.bright / Math.max(1, cell.count) >
        Math.max(0.36, brightFraction + 0.24) && cell.total / Math.max(1, cell.count) >= 205 &&
        cell.detail / Math.max(1, cell.count) <= 0.075).length;
    const localizedGlare = brightFraction < 0.56 && largestWhiteRegion(white, width, height) >= 0.075 &&
        glareRegions >= 2;
    const glare = light === "bright" || localizedGlare ? "check" : "good";
    const detail = documentRegionQuality(image);
    return { light, focus: detail.legibility === "check" ? "check" : focus, glare, detailRegions, ...detail,
        ready: light === "good" && focus === "good" && glare === "good" && detail.legibility === "good" };
}

function dimensions(source) {
    return { width: source?.naturalWidth || source?.videoWidth || source?.width || 0,
        height: source?.naturalHeight || source?.videoHeight || source?.height || 0 };
}

function resizedCanvas(source, maximum, createCanvas, canvases, crop = null, maxPixels = Infinity) {
    const { width, height } = dimensions(source);
    const rect = crop || { x: 0, y: 0, width, height };
    const scale = Math.min(1, maximum / Math.max(rect.width, rect.height), Math.sqrt(maxPixels / (rect.width * rect.height)));
    const canvas = createCanvas();
    canvases.push(canvas);
    canvas.width = Math.max(1, Math.round(rect.width * scale));
    canvas.height = Math.max(1, Math.round(rect.height * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("CANVAS_UNAVAILABLE");
    // Fondo negro evita interpretar transparencias como documento blanco.
    context.fillStyle = "#000";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(source, rect.x, rect.y, rect.width, rect.height, 0, 0, canvas.width, canvas.height);
    return canvas;
}

function pixels(canvas) {
    return canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height);
}

const byteLength = base64 => Math.floor(base64.length * 3 / 4) - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);

/** Mide contraste local de texto y reflejos concentrados en una subregión sin inferir caracteres. */
export function documentTextContrast(image) {
    const { data, width, height } = image || {};
    if (!data || width < 24 || height < 18 || data.length !== width * height * 4) {
        return { contrast: 0, glareFraction: 0 };
    }
    const histogram = new Uint32Array(256);
    let bright = 0;
    const total = width * height;
    for (let i = 0; i < total; i++) {
        const offset = i * 4;
        const r = data[offset], g = data[offset + 1], b = data[offset + 2];
        const lum = Math.min(255, Math.max(0, Math.round(r * 0.299 + g * 0.587 + b * 0.114)));
        histogram[lum]++;
        if (r >= 248 && g >= 248 && b >= 248) bright++;
    }
    const percentile = fraction => {
        const target = Math.floor(total * fraction);
        let acc = 0;
        for (let v = 0; v < 256; v++) {
            acc += histogram[v];
            if (acc >= target) return v;
        }
        return 255;
    };
    // El texto impreso delgado ocupa pocos píxeles del área total; el percentil bajo captura los trazos reales.
    const low = percentile(0.015);
    const high = percentile(0.90);
    return { contrast: Math.max(0, high - low), glareFraction: bright / Math.max(1, total) };
}

/** Calcula ampliación selectiva clásica hasta 2x sólo si ayuda a OCR y cabe en memoria móvil. */
export function computeSelectiveUpscale(width, height, {
    maxFactor = 2, triggerWidth = upscaleTriggerWidth, maxWidth = upscaleMaxWidth, maxPixels = upscaleMaxPixels
} = {}) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < upscaleMinWidth || height < 450) {
        return { width: Math.max(0, Math.round(width || 0)), height: Math.max(0, Math.round(height || 0)), factor: 1, applied: false };
    }
    const cappedMaxFactor = clamp(Number(maxFactor) || 1, 1, 2);
    if (width >= triggerWidth || cappedMaxFactor <= 1.05) {
        return { width: Math.round(width), height: Math.round(height), factor: 1, applied: false };
    }
    const byWidth = maxWidth / width;
    const byPixels = Math.sqrt(maxPixels / (width * height));
    const rawFactor = Math.min(cappedMaxFactor, byWidth, byPixels);
    if (!(rawFactor > 1.05)) {
        return { width: Math.round(width), height: Math.round(height), factor: 1, applied: false };
    }
    const targetWidth = Math.round(width * rawFactor);
    const targetHeight = Math.round(height * rawFactor);
    const factor = Number((targetWidth / width).toFixed(2));
    return { width: targetWidth, height: targetHeight, factor: Math.min(2, factor), applied: targetWidth > width };
}

/** Mide uniformidad de iluminación de fondo (percentil 85 por celda, inmune al retrato) y contraste local. */
export function measureDocumentIllumination(image) {
    const { data, width, height } = image || {};
    if (!data || width < 24 || height < 18 || data.length !== width * height * 4) {
        return { unevenLight: false, lowContrast: false, luminanceSpread: 0, contrast: 0 };
    }
    const cols = 4, rows = 3;
    const hists = Array.from({ length: cols * rows }, () => new Uint32Array(256));
    const counts = new Uint32Array(cols * rows);
    for (let y = 0; y < height; y++) {
        const gy = Math.min(rows - 1, Math.floor(y * rows / height));
        for (let x = 0; x < width; x++) {
            const gx = Math.min(cols - 1, Math.floor(x * cols / width));
            const i = (y * width + x) * 4;
            const lum = clamp(Math.round(data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114), 0, 255);
            const idx = gy * cols + gx;
            hists[idx][lum]++;
            counts[idx]++;
        }
    }
    let minBg = 255, maxBg = 0;
    for (let idx = 0; idx < hists.length; idx++) {
        if (!counts[idx]) continue;
        const target = Math.floor(counts[idx] * 0.85);
        let acc = 0, p85 = 255;
        for (let v = 0; v < 256; v++) {
            acc += hists[idx][v];
            if (acc >= target) { p85 = v; break; }
        }
        if (p85 < minBg) minBg = p85;
        if (p85 > maxBg) maxBg = p85;
    }
    const luminanceSpread = Math.round(maxBg - minBg);
    const tone = documentTextContrast(image);
    return {
        unevenLight: luminanceSpread >= 32,
        lowContrast: tone.contrast < 115,
        luminanceSpread,
        contrast: tone.contrast
    };
}

/**
 * Fusión multi-foto anti-holograma: combina únicamente los píxeles con reflejo o
 * brillo especular del fotograma principal usando las zonas libres de reflejo de
 * una segunda toma rectificada de la misma ráfaga. Jamás inventa trazos ni altera
 * el archivo original inmutable.
 */
export function fuseAntiGlareFrames(primary, secondary) {
    if (!primary?.data || !secondary?.data ||
        primary.width !== secondary.width || primary.height !== secondary.height ||
        primary.width < 32 || primary.height < 24 ||
        primary.width * primary.height > upscaleMaxPixels ||
        primary.data.length !== primary.width * primary.height * 4 ||
        secondary.data.length !== primary.data.length) {
        return { image: primary || null, applied: false, pixelsReplaced: 0, glareFractionBefore: 0, glareFractionAfter: 0 };
    }
    const { width, height, data: p } = primary;
    const s = secondary.data;
    const out = new Uint8ClampedArray(p);
    const total = width * height;
    let glareBefore = 0;
    let glareAfter = 0;
    let pixelsReplaced = 0;
    for (let i = 0; i < p.length; i += 4) {
        const pr = p[i], pg = p[i + 1], pb = p[i + 2];
        const sr = s[i], sg = s[i + 1], sb = s[i + 2];
        const pLum = pr * 0.299 + pg * 0.587 + pb * 0.114;
        const sLum = sr * 0.299 + sg * 0.587 + sb * 0.114;
        const pGlare = (pr >= 235 && pg >= 235 && pb >= 235) || (pLum >= 224 && Math.min(pr, pg, pb) >= 205);
        const sGlare = (sr >= 235 && sg >= 235 && sb >= 235) || (sLum >= 224 && Math.min(sr, sg, sb) >= 205);
        if (pGlare) glareBefore++;
        const specularPatch = (pGlare && !sGlare && sLum < pLum - 10) ||
            (pLum >= 200 && pLum - sLum >= 32 && sLum >= 18 && !sGlare);
        if (specularPatch) {
            out[i] = sr;
            out[i + 1] = sg;
            out[i + 2] = sb;
            out[i + 3] = 255;
            pixelsReplaced++;
            if (sGlare) glareAfter++;
        } else if (pGlare) {
            glareAfter++;
        }
    }
    const minPixels = Math.max(24, Math.floor(total * 0.002));
    const applied = pixelsReplaced >= minPixels && glareAfter <= glareBefore;
    return {
        image: applied ? { width, height, data: out } : primary,
        applied,
        pixelsReplaced: applied ? pixelsReplaced : 0,
        glareFractionBefore: Number((glareBefore / total).toFixed(4)),
        glareFractionAfter: Number(((applied ? glareAfter : glareBefore) / total).toFixed(4))
    };
}

/**
 * Fusiona dos capturas rectificadas de la misma ráfaga para atenuar reflejos de
 * holograma sobre la imagen derivada antes del OCR, liberando canvases en finally.
 */
export async function fuseRectifiedBurstJpegs(primaryImage, alternateImage, {
    createCanvas = typeof document !== "undefined" ? () => document.createElement("canvas") : null,
    decodeImage = decodeJpeg
} = {}) {
    if (!primaryImage?.base64 || !alternateImage?.base64 || primaryImage.base64 === alternateImage.base64 ||
        typeof createCanvas !== "function") {
        return { applied: false, image: primaryImage || null, pixelsReplaced: 0 };
    }
    let decA = null, decB = null;
    const canvases = [];
    try {
        decA = await decodeImage(primaryImage);
        decB = await decodeImage(alternateImage);
        const w = decA?.naturalWidth || decA?.width || 0;
        const h = decA?.naturalHeight || decA?.height || 0;
        const bw = decB?.naturalWidth || decB?.width || 0;
        const bh = decB?.naturalHeight || decB?.height || 0;
        if (!w || !h || !bw || !bh || w < 240 || h < 150) {
            return { applied: false, image: primaryImage, pixelsReplaced: 0 };
        }
        const scale = Math.min(1, Math.sqrt(upscaleMaxPixels / (w * h)));
        const tw = Math.max(240, Math.floor(w * scale));
        const th = Math.max(150, Math.floor(h * scale));
        const cA = createCanvas(), cB = createCanvas();
        canvases.push(cA, cB);
        cA.width = cB.width = tw;
        cA.height = cB.height = th;
        const ctxA = cA.getContext("2d", { willReadFrequently: true });
        const ctxB = cB.getContext("2d", { willReadFrequently: true });
        if (!ctxA?.getImageData || !ctxB?.getImageData || !ctxA.putImageData) {
            return { applied: false, image: primaryImage, pixelsReplaced: 0 };
        }
        ctxA.drawImage(decA, 0, 0, tw, th);
        ctxB.drawImage(decB, 0, 0, tw, th);
        const imgA = ctxA.getImageData(0, 0, tw, th);
        const imgB = ctxB.getImageData(0, 0, tw, th);
        const fused = fuseAntiGlareFrames(imgA, imgB);
        if (!fused.applied) {
            return { applied: false, image: primaryImage, pixelsReplaced: 0 };
        }
        imgA.data.set(fused.image.data);
        ctxA.putImageData(imgA, 0, 0);
        const encoded = encodeJpeg(cA, createCanvas, canvases, 720);
        if (!encoded?.image?.base64) {
            return { applied: false, image: primaryImage, pixelsReplaced: 0 };
        }
        return {
            applied: true,
            image: encoded.image,
            pixelsReplaced: fused.pixelsReplaced,
            glareFractionBefore: fused.glareFractionBefore,
            glareFractionAfter: fused.glareFractionAfter
        };
    } catch {
        return { applied: false, image: primaryImage, pixelsReplaced: 0 };
    } finally {
        if (typeof decA?.close === "function") decA.close();
        if (typeof decB?.close === "function") decB.close();
        for (const c of canvases) { c.width = 0; c.height = 0; }
    }
}

/**
 * Decide si la foto rectificada realmente necesita ampliación selectiva (<= 2x)
 * o corrección clásica de iluminación/contraste, evitando filtros y Mats LAB
 * innecesarios sobre fotos grandes y limpias.
 */
export function shouldEnhanceDocument({ width, height, illumination = null, maxPixels = upscaleMaxPixels } = {}) {
    const scalePlan = computeSelectiveUpscale(width, height, { maxPixels });
    const needsIlluminationFix = Boolean(illumination?.unevenLight || illumination?.lowContrast);
    const pixelBudgetOk = Number.isFinite(width) && Number.isFinite(height) &&
        width >= upscaleMinWidth && height >= 450 && width * height <= maxPixels;
    return {
        needed: scalePlan.applied || (needsIlluminationFix && pixelBudgetOk),
        scalePlan,
        needsIlluminationFix,
        pixelBudgetOk
    };
}

/**
 * Mejora clásica moderada para OCR: ampliación bicúbica selectiva (<= 2x),
 * corrección suave de iluminación/contraste local en luminancia (LAB) y nitidez
 * ligera. Sólo actúa cuando la foto lo necesita; nunca binariza agresivamente,
 * reconstruye trazos ni inventa caracteres.
 */
export function enhanceDocumentCanvas(cv, sourceCanvas, {
    createCanvas = () => document.createElement("canvas"),
    canvases = [],
    illumination = null
} = {}) {
    const { width, height } = dimensions(sourceCanvas);
    if (!cv || !width || !height) {
        return { canvas: sourceCanvas, upscaleFactor: 1, upscaled: false, enhancementApplied: false, filters: [] };
    }
    const profile = illumination || measureDocumentIllumination(pixels(resizedCanvas(sourceCanvas, 240, createCanvas, canvases)));
    const decision = shouldEnhanceDocument({ width, height, illumination: profile });
    if (!decision.needed) {
        return { canvas: sourceCanvas, upscaleFactor: 1, upscaled: false, enhancementApplied: false, filters: [] };
    }
    const { scalePlan, needsIlluminationFix } = decision;
    const mats = [], track = mat => { mats.push(mat); return mat; };
    let clahe = null;
    try {
        const src = track(cv.matFromImageData(pixels(sourceCanvas)));
        let base = src;
        const filters = [];
        if (scalePlan.applied && typeof cv.resize === "function") {
            const resized = track(new cv.Mat());
            cv.resize(src, resized, new cv.Size(scalePlan.width, scalePlan.height), 0, 0, cv.INTER_CUBIC);
            base = resized;
            filters.push("bicubic_upscale");
        }
        let processed = base;
        const hasLab = Number.isInteger(cv.COLOR_RGBA2RGB) && Number.isInteger(cv.COLOR_RGB2Lab) &&
            Number.isInteger(cv.COLOR_Lab2RGB) && Number.isInteger(cv.COLOR_RGB2RGBA) &&
            typeof cv.split === "function" && typeof cv.merge === "function" &&
            typeof cv.GaussianBlur === "function" && typeof cv.addWeighted === "function";
        if (hasLab) {
            const rgb = track(new cv.Mat()), lab = track(new cv.Mat());
            cv.cvtColor(base, rgb, cv.COLOR_RGBA2RGB);
            cv.cvtColor(rgb, lab, cv.COLOR_RGB2Lab);
            const channels = track(new cv.MatVector());
            cv.split(lab, channels);
            const lChannel = track(channels.get(0));
            let workingL = lChannel;
            // Atenuación ligera de ruido antes de realzar trazos cuando se amplía o hay poca luz uniforme.
            if (scalePlan.applied || needsIlluminationFix) {
                const denoisedL = track(new cv.Mat());
                cv.GaussianBlur(lChannel, denoisedL, new cv.Size(3, 3), 0.65, 0.65, cv.BORDER_DEFAULT);
                const blendedDenoise = track(new cv.Mat());
                cv.addWeighted(lChannel, 0.78, denoisedL, 0.22, 0, blendedDenoise);
                workingL = blendedDenoise;
                filters.push("mild_denoise");
            }
            if (typeof cv.CLAHE === "function") {
                clahe = new cv.CLAHE(needsIlluminationFix ? 1.8 : 1.3, new cv.Size(8, 8));
                const claheL = track(new cv.Mat());
                clahe.apply(workingL, claheL);
                const contrastL = track(new cv.Mat());
                const blend = needsIlluminationFix ? 0.52 : 0.22;
                cv.addWeighted(claheL, blend, workingL, 1 - blend, 0, contrastL);
                workingL = contrastL;
                filters.push("lab_local_contrast");
            }
            const blurL = track(new cv.Mat()), sharpL = track(new cv.Mat());
            cv.GaussianBlur(workingL, blurL, new cv.Size(0, 0), 1.05, 1.05, cv.BORDER_DEFAULT);
            const amount = scalePlan.applied ? 0.28 : (needsIlluminationFix ? 0.24 : 0.18);
            cv.addWeighted(workingL, 1 + amount, blurL, -amount, 0, sharpL);
            filters.push("mild_unsharp_mask");
            channels.set(0, sharpL);
            const labOut = track(new cv.Mat()), rgbOut = track(new cv.Mat()), rgbaOut = track(new cv.Mat());
            cv.merge(channels, labOut);
            cv.cvtColor(labOut, rgbOut, cv.COLOR_Lab2RGB);
            cv.cvtColor(rgbOut, rgbaOut, cv.COLOR_RGB2RGBA);
            processed = rgbaOut;
        }
        const outCanvas = createCanvas();
        canvases.push(outCanvas);
        outCanvas.width = processed.cols;
        outCanvas.height = processed.rows;
        const ctx = outCanvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return { canvas: sourceCanvas, upscaleFactor: 1, upscaled: false, enhancementApplied: false, filters: [] };
        const data = ctx.createImageData(outCanvas.width, outCanvas.height);
        data.data.set(processed.data);
        ctx.putImageData(data, 0, 0);
        return {
            canvas: outCanvas,
            upscaleFactor: scalePlan.factor,
            upscaled: scalePlan.applied,
            enhancementApplied: filters.length > 0,
            filters
        };
    } catch {
        return { canvas: sourceCanvas, upscaleFactor: 1, upscaled: false, enhancementApplied: false, filters: [] };
    } finally {
        if (clahe && typeof clahe.delete === "function") clahe.delete();
        mats.reverse().forEach(mat => mat.delete());
    }
}

function encodeJpeg(canvas, createCanvas, canvases, minimumLongEdge = 0) {
    const limits = [Math.max(canvas.width, canvas.height), 2400, 2100, 1800, 1400, 1100, 900];
    for (const [index, limit] of limits.entries()) {
        if (index && (limit >= Math.max(canvas.width, canvas.height) || limit < minimumLongEdge)) continue;
        const candidate = index === 0 ? canvas : resizedCanvas(canvas, limit, createCanvas, canvases);
        for (const quality of [0.96, 0.93, 0.90, 0.86, 0.84]) {
            const dataUrl = candidate.toDataURL("image/jpeg", quality);
            if (!dataUrl.startsWith("data:image/jpeg;base64,")) continue;
            const base64 = dataUrl.slice("data:image/jpeg;base64,".length);
            if (base64 && byteLength(base64) <= maxBytes) return { image: { mimeType: "image/jpeg", base64 },
                width: candidate.width, height: candidate.height };
        }
    }
    return null;
}

/** Rotación pura (90°, 180° o 270°) sin inventar píxeles ni tocar la fotografía original. */
export async function rotateDocumentImage(image, degrees = 180, createCanvas = () => document.createElement("canvas")) {
    const angle = ((Number(degrees) % 360) + 360) % 360;
    if (![90, 180, 270].includes(angle)) return null;
    if (!image?.base64 || !["image/jpeg", "image/png"].includes(image.mimeType)) return null;
    const canvases = [];
    let decoded = null;
    try {
        decoded = await decodeJpeg(image);
        const { width, height } = dimensions(decoded);
        if (Math.max(width, height) < 720 || Math.min(width, height) < 450) return null;
        const canvas = createCanvas();
        canvases.push(canvas);
        const quarterTurn = angle === 90 || angle === 270;
        canvas.width = quarterTurn ? height : width;
        canvas.height = quarterTurn ? width : height;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return null;
        if (angle === 180) {
            ctx.translate(width, height);
            ctx.rotate(Math.PI);
        } else if (angle === 90) {
            ctx.translate(height, 0);
            ctx.rotate(Math.PI / 2);
        } else {
            ctx.translate(0, width);
            ctx.rotate(-Math.PI / 2);
        }
        ctx.drawImage(decoded, 0, 0, width, height);
        return encodeJpeg(canvas, createCanvas, canvases, 720);
    } catch {
        return null;
    } finally {
        if (typeof decoded?.close === "function") decoded.close();
        canvases.forEach(canvas => { canvas.width = 0; canvas.height = 0; });
    }
}

/** Rotación pura de 180° sobre una imagen ya rectificada sin inventar píxeles ni tocar el original. */
export const rotateDocumentImage180 = (image, createCanvas = () => document.createElement("canvas")) =>
    rotateDocumentImage(image, 180, createCanvas);

function bytesToBase64(bytes) {
    let result = "";
    // Conversión por bloques pequeños para evitar superar la pila en móviles.
    for (let i = 0; i < bytes.length; i += 0x4000) result += String.fromCharCode(...bytes.subarray(i, i + 0x4000));
    return btoa(result);
}

async function readOriginalBlob(blob) {
    if (blob && typeof blob.arrayBuffer === "function" && blob.size <= maxBytes && blob.size > 0) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
        const png = [137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value);
        if (jpeg || png) return { mimeType: jpeg ? "image/jpeg" : "image/png", base64: bytesToBase64(bytes) };
    }
    return null;
}

async function originalEvidence(blob, working, createCanvas, canvases) {
    return await readOriginalBlob(blob) ||
        encodeJpeg(resizedCanvas(working, 2560, createCanvas, canvases), createCanvas, canvases)?.image || null;
}

function paddedCorners(corners, width, height) {
    const center = corners.reduce((sum, point) => ({ x: sum.x + point.x / 4, y: sum.y + point.y / 4 }), { x: 0, y: 0 });
    for (const factor of [1.075, 1.05, 1.025, 1]) {
        const padded = corners.map(point => ({ x: center.x + (point.x - center.x) * factor, y: center.y + (point.y - center.y) * factor }));
        if (padded.every(point => point.x >= 1 && point.y >= 1 && point.x < width - 1 && point.y < height - 1)) return padded;
    }
    return null;
}

function rectify(cv, source, quad, createCanvas, canvases) {
    // El encuadre conserva orden en la fotografía. Sólo el corrector rota
    // una credencial vertical para producir un JPEG horizontal. No adivinamos
    // si el texto necesita otro giro: lo comprueba la legibilidad posterior.
    const ordered = quad.orientation === "portrait" ? [quad.corners[3], ...quad.corners.slice(0, 3)] : quad.corners;
    const corners = paddedCorners(ordered, source.width, source.height);
    if (!corners) return null;
    const [tl, tr, br, bl] = corners;
    const cardWidth = Math.min(distance(tl, tr), distance(bl, br));
    const cardHeight = Math.min(distance(tl, bl), distance(tr, br));
    const width = Math.floor(Math.min(2400, cardWidth, cardHeight * ratioINE));
    const height = Math.floor(width / ratioINE);
    if (width < 720 || height < 450) return null;
    const mats = [], track = mat => { mats.push(mat); return mat; };
    try {
        const src = track(cv.matFromImageData(pixels(source)));
        const input = track(cv.matFromArray(4, 1, cv.CV_32FC2, corners.flatMap(point => [point.x, point.y])));
        const output = track(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, width - 1, 0, width - 1, height - 1, 0, height - 1]));
        const transform = track(cv.getPerspectiveTransform(input, output)), result = track(new cv.Mat());
        // Interpolación bicúbica conserva mejor el trazo de letras pequeñas (CURP/MRZ) sin inventar texto.
        cv.warpPerspective(src, result, transform, new cv.Size(width, height), cv.INTER_CUBIC,
            cv.BORDER_CONSTANT, new cv.Scalar(0, 0, 0, 255));
        const canvas = createCanvas();
        canvases.push(canvas);
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        const data = ctx.createImageData(width, height);
        data.data.set(result.data);
        ctx.putImageData(data, 0, 0);
        return { canvas, padding: (distance(tl, tr) / distance(ordered[0], ordered[1]) - 1) / 2 };
    } finally {
        mats.reverse().forEach(mat => mat.delete());
    }
}

async function decodeJpeg(image) {
    const bytes = Uint8Array.from(atob(image.base64), value => value.charCodeAt(0));
    if (typeof createImageBitmap === "function") {
        try { return await createImageBitmap(new Blob([bytes], { type: image.mimeType })); }
        catch { /* Navegadores sin decodificación de JPEG por ImageBitmap. */ }
    }
    if (typeof Image !== "function") throw new Error("IMAGE_DECODE_UNAVAILABLE");
    return new Promise((resolve, reject) => {
        const decoded = new Image();
        decoded.onload = () => resolve(decoded);
        decoded.onerror = () => reject(new Error("IMAGE_DECODE_FAILED"));
        decoded.src = "data:" + image.mimeType + ";base64," + image.base64;
    });
}

function reviewMessage(quality) {
    if (quality.resolution === "check") return "La foto no tiene suficiente resolución. Acerca el INE sin cortar sus esquinas.";
    if (quality.light === "dark") return "Busca más luz y vuelve a tomar la fotografía.";
    if (quality.light === "bright" || quality.glare === "check") return "Evita la luz directa y los reflejos sobre el INE.";
    if (quality.focus === "check") return "Los datos no se aprecian suficientemente nítidos. Espera el enfoque y vuelve a tomar la foto.";
    if (quality.nearEdgeNeedsMargin) return "Aleja un poco el teléfono y deja margen visible alrededor de las cuatro esquinas.";
    if (!quality.detected) return "Coloca el INE completo sobre un fondo liso y contrastante. Deja margen alrededor del documento para que podamos detectar sus cuatro bordes.";
    if (quality.detected && !quality.framed) return "Centra el INE completo y acércalo sin cortar las cuatro esquinas.";
    return "No pudimos comprobar automáticamente el documento completo. Revisa todas las esquinas y que los datos sean legibles.";
}

// La comprobación óptica se hace sobre el JPEG que recibirá el OCR, también
// cuando las esquinas fueron corregidas por el titular y no por el detector.
function checkCorrectedPhoto(decoded, encoded, padding, quality, createCanvas, canvases, side) {
    const bounds = dimensions(decoded);
    if (bounds.width !== encoded.width || bounds.height !== encoded.height) {
        quality.resolution = "check";
        return false;
    }
    quality.imageWidth = bounds.width;
    quality.imageHeight = bounds.height;
    const inset = clamp(padding + 0.016, 0.02, 0.065);
    const region = { x: bounds.width * inset, y: bounds.height * inset,
        width: bounds.width * (1 - 2 * inset), height: bounds.height * (1 - 2 * inset) };
    const sample = resizedCanvas(decoded, 240, createCanvas, canvases, region);
    Object.assign(quality, documentPhotoQuality(pixels(sample)));
    const fine = documentRegionQuality(pixels(resizedCanvas(decoded, 440, createCanvas, canvases, region)));
    quality.fineLegibility = fine.legibility;
    quality.fineSharpRegions = fine.sharpRegions;
    if (fine.legibility !== "good") quality.ready = false;
    if (fine.legibility === "check") quality.focus = "check";
    if (side === "frontImage") {
        // La franja central de datos (x: 28%..74%, y: 15%..89%) excluye el retrato tanto a 0° como a 180°,
        // asegurando que un retrato nítido nunca oculte nombre/CURP desenfocados.
        const crop = {
            x: region.x + region.width * 0.28,
            y: region.y + region.height * 0.15,
            width: region.width * 0.46,
            height: region.height * 0.74
        };
        const sampleData = pixels(resizedCanvas(decoded, 440, createCanvas, canvases, crop, 145000));
        const detail = documentRegionQuality(sampleData);
        const tone = documentTextContrast(sampleData);
        quality.frontLegibility = detail.legibility;
        quality.frontSharpRegions = detail.sharpRegions;
        quality.frontTextContrast = tone.contrast;
        if (detail.legibility === "check") {
            quality.focus = "check";
            quality.ready = false;
        } else if (detail.legibility !== "good" || tone.contrast < 28) {
            quality.ready = false;
        }
    }
    if (side === "backImage") {
        // El reverso concentra caracteres pequeños (MRZ/CIC) en franjas exteriores.
        // Un QR o gráfico nítido en el centro no compensa una franja MRZ borrosa o sin contraste.
        // Analizamos ambos extremos (0° y 180°) para no asumir orientación.
        const bandHeight = region.height * 0.25;
        const inspect = y => {
            const sampleBand = pixels(resizedCanvas(decoded, 680, createCanvas, canvases,
                { x: region.x, y, width: region.width, height: bandHeight }));
            return { detail: documentRegionQuality(sampleBand), tone: documentTextContrast(sampleBand) };
        };
        const upper = inspect(region.y), lower = inspect(region.y + region.height - bandHeight);
        quality.backUpperDetail = upper.detail.sharpRegions;
        quality.backLowerDetail = lower.detail.sharpRegions;
        quality.backTextContrast = Math.max(upper.tone.contrast, lower.tone.contrast);
        quality.backLegibility = upper.detail.legibility === "check" || lower.detail.legibility === "check" ? "check" :
            upper.detail.legibility === "good" && lower.detail.legibility === "good" && quality.backTextContrast >= 26 ? "good" : "unknown";
        if (quality.backLegibility !== "good") quality.ready = false;
    }
    return quality.focus !== "check" && quality.light === "good" && quality.glare === "good";
}

function outlineSupport(frame, quad, requireVisibleExterior = false) {
    const corners = quad.normalized.map(point => ({ x: point.x * frame.width, y: point.y * frame.height }));
    return edgeSupport(frame.data, frame.width, frame.height, corners, 4, requireVisibleExterior);
}

const supportedOutline = support => support.minimum >= .42 && support.mean >= .58;

function readOutlineSample(source, maximum, createCanvas, canvases, maxPixels = Infinity) {
    const sample = resizedCanvas(source, maximum, createCanvas, canvases, null, maxPixels);
    try { return pixels(sample); }
    finally { sample.width = 0; sample.height = 0; }
}

function lineIntersection(a, b, c, d) {
    const rx = b.x - a.x, ry = b.y - a.y, sx = d.x - c.x, sy = d.y - c.y;
    const den = rx * sy - ry * sx;
    if (Math.abs(den) < 1e-5) return null;
    const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den;
    return { x: a.x + t * rx, y: a.y + t * ry };
}

// Ajuste de cada linea a la transicion de color realmente presente a mayor escala.
// Desplazamientos muy pequenos: nunca inventar el cuarto borde ni ajustar a un
// rectangulo de proporcion fija. Se conserva la silueta completa al final.
// Interseccion real de cuadrilateros convexos en coordenadas normalizadas.
// No usamos el rectangulo envolvente, que confundiria tarjetas cruzadas.
function polygonIntersectionArea(first, second) {
    let subject = first.slice();
    for (let i = 0; i < second.length; i++) {
        if (!subject.length) return 0;
        const a = second[i], b = second[(i + 1) % second.length];
        const inside = point => (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x) >= -1e-8;
        const previousSubject = subject;
        subject = [];
        for (let j = 0; j < previousSubject.length; j++) {
            const current = previousSubject[j], previous = previousSubject[(j + previousSubject.length - 1) % previousSubject.length];
            if (inside(current) !== inside(previous)) {
                const intersection = lineIntersection(previous, current, a, b);
                if (intersection) subject.push(intersection);
            }
            if (inside(current)) subject.push(current);
        }
    }
    return subject.length >= 3 ? areaOf(subject) : 0;
}

function geometryAgreement(a, b) {
    const aArea = areaOf(a.normalized), bArea = areaOf(b.normalized);
    const intersection = polygonIntersectionArea(a.normalized, b.normalized);
    const centerOf = candidate => candidate.normalized.reduce((center, point) => ({
        x: center.x + point.x / 4, y: center.y + point.y / 4
    }), { x: 0, y: 0 });
    return {
        smallerCoverage: intersection / Math.min(aArea, bArea),
        largerCoverage: intersection / Math.max(aArea, bArea),
        iou: intersection / Math.max(1e-9, aArea + bArea - intersection),
        centerDistance: distance(centerOf(a), centerOf(b))
    };
}

// Resolver solo contornos de la misma tarjeta o variaciones anidadas que
// preserven toda la evidencia interior. Ambos deben tener cuatro bordes
// medidos con respaldo alto; nunca elegir entre tarjetas no contenidas.
export function chooseRecoveredOutline(candidates, diagnostics = null) {
    if (!Array.isArray(candidates) || !candidates.length) return null;
    const outer = candidates.reduce((best, candidate) => candidate.area > best.area ? candidate : best, candidates[0]);
    const interior = [];
    let usedOuterEnvelope = false;
    for (const candidate of candidates) {
        if (candidate === outer || samePhysicalOutline(outer, candidate)) continue;
        const agreement = geometryAgreement(outer, candidate);
        const sameDocumentVariant = outer.orientation === candidate.orientation &&
            outer.outlineMinimum >= .60 && candidate.outlineMinimum >= .60 &&
            outer.outlineMean >= .75 && candidate.outlineMean >= .75 &&
            agreement.smallerCoverage >= .975 && agreement.largerCoverage >= .78 &&
            agreement.centerDistance <= .065 &&
            Math.abs(outer.proportion - candidate.proportion) / Math.max(outer.proportion, candidate.proportion) <= .16;
        // Una impresion o zona interior de la credencial tambien puede generar
        // cuatro bordes fuertes. No afirmamos que ambas siluetas sean la misma
        // tarjeta: solamente conservamos el perimetro externo MEDIDO cuando
        // contiene practicamente todo el candidato interior. Esa opcion conserva
        // informacion; recortar al rectangulo interior podria eliminar datos.
        const fullyContained = outer.framed && outer.area >= .40 && outer.outlineMinimum >= .85 &&
            outer.outlineMean >= .92 && candidate.outlineMinimum >= .60 && candidate.outlineMean >= .75 &&
            agreement.smallerCoverage >= .99 && agreement.largerCoverage >= .30;
        const compatible = sameDocumentVariant || fullyContained;
        if (diagnostics) (diagnostics.agreements ||= []).push({ ...agreement, compatible,
            variant: sameDocumentVariant, fullyContained, outerArea: outer.area, candidateArea: candidate.area });
        if (!compatible) return null;
        if (!sameDocumentVariant && fullyContained) usedOuterEnvelope = true;
        interior.push(candidate);
    }
    // Un perimetro mayor no autoriza elegir entre dos objetos independientes
    // alojados dentro de el. Todas las alternativas interiores deben ser
    // variaciones proximas o constituir una cadena de contencion.
    for (let i = 0; i < interior.length; i++) for (let j = i + 1; j < interior.length; j++) {
        if (samePhysicalOutline(interior[i], interior[j])) continue;
        if (geometryAgreement(interior[i], interior[j]).smallerCoverage < .99) return null;
    }
    return usedOuterEnvelope ? { ...outer, detector: (outer.detector || "line-evidence") + "-outer-contained" } : outer;
}

function refineDocumentOutline(frame, quad) {
    const points = quad.normalized.map(point => ({ x: point.x * frame.width, y: point.y * frame.height }));
    const search = Math.max(2, Math.min(18, Math.round(Math.min(frame.width, frame.height) * .018)));
    const step = Math.max(1, Math.round(search / 8));
    const lines = [];
    for (let index = 0; index < points.length; index++) {
        const a = points[index], b = points[(index + 1) % 4], length = distance(a, b);
        const nx = -(b.y - a.y) / length, ny = (b.x - a.x) / length;
        let best = null;
        const offsets = new Set([0, -search, search]);
        for (let offset = -search; offset <= search; offset += step) offsets.add(offset);
        for (const shift of offsets) {
            const shifted = points.slice();
            shifted[index] = { x: a.x + nx * shift, y: a.y + ny * shift };
            shifted[(index + 1) % 4] = { x: b.x + nx * shift, y: b.y + ny * shift };
            const edge = edgeSupport(frame.data, frame.width, frame.height, shifted, 4).scores[index];
            // Preferir el borde externo si el respaldo es equivalente, no el texto interior.
            const score = edge - Math.abs(shift) / search * .035 - Math.max(0, shift) / search * .02;
            if (!best || score > best.score) best = { a: shifted[index], b: shifted[(index + 1) % 4], edge, score };
        }
        if (!best || best.edge < .42) return null;
        lines.push(best);
    }
    const corners = lines.map((line, i) => {
        const previous = lines[(i + 3) % 4];
        return lineIntersection(previous.a, previous.b, line.a, line.b);
    });
    if (corners.some(point => !point)) return null;
    const refined = validateDocumentQuad(corners, frame.width, frame.height);
    if (!refined?.framed || !samePhysicalOutline(quad, refined)) return null;
    return supportedOutline(outlineSupport(frame, refined)) ? refined : null;
}

// No relajar el encuadre de las tomas cortadas: una silueta cercana al margen
// solo puede recuperarse si se observa exterior real en los cuatro lados,
// a dos escalas y con contraste sostenido mas exigente que el caso habitual.
function nearVisibleOutline(quad) {
    return Boolean(quad && !quad.clipped && !quad.framed && quad.area >= .16 &&
        quad.normalized.every(point => point.x > .004 && point.x < .996 &&
            point.y > .004 && point.y < .996));
}

function confirmNearEdgeOutline(canvas, quad, createCanvas, canvases) {
    if (!nearVisibleOutline(quad)) return null;
    const supports = [1440, 1060].map(size =>
        outlineSupport(readOutlineSample(canvas, size, createCanvas, canvases), quad, true));
    if (!supports.every(support => support.observedMinimum >= .90 && support.minimum >= .55 && support.mean >= .72)) return null;
    return { ...quad, framed: true, nearEdgeVerified: true,
        confidence: Math.min(...supports.map(support => support.mean)),
        outlineMinimum: Math.min(...supports.map(support => support.minimum)),
        detector: (quad.detector || "outline") + "-visible-margin" };
}

function confirmDocumentOutline(canvas, quad, createCanvas, canvases, allowRefinement = false) {
    const frame = readOutlineSample(canvas, 1440, createCanvas, canvases);
    const support = outlineSupport(frame, quad);
    if (supportedOutline(support)) return { ...quad, confidence: Math.min(quad.confidence || support.mean, support.mean),
        outlineMinimum: support.minimum, outlineMean: support.mean };
    if (!allowRefinement) return null;
    const refined = refineDocumentOutline(frame, quad);
    if (!refined) return null;
    // El ajuste tambien debe observarse en una segunda muestra independiente.
    const independent = readOutlineSample(canvas, 1060, createCanvas, canvases);
    const corroborated = outlineSupport(independent, refined);
    if (!supportedOutline(corroborated)) return null;
    const high = outlineSupport(frame, refined);
    return { ...refined, confidence: Math.min(high.mean, corroborated.mean),
        outlineMinimum: Math.min(high.minimum, corroborated.minimum), outlineMean: Math.min(high.mean, corroborated.mean),
        detector: (quad.detector || "measured-outline") + "-refined" };
}

// Detector alternativo basado en lineas y cuatro transiciones contrastantes.
// Se prueba a dos escalas y con orientacion girada si la tarjeta es vertical.
// No acepta posiciones inferidas de una guia ni un contorno de tres lados.
export function recoverDocumentOutline(canvas, createCanvas, canvases, guide = null, isCurrent = () => true, diagnostics = null) {
    const candidates = [];
    const observe = (stage, size, rotated, details = {}) => {
        if (diagnostics) (diagnostics.decisions ||= []).push({ stage, size, rotated, ...details });
    };
    for (const size of [384, 500]) {
        if (!isCurrent()) return null;
        const preview = resizedCanvas(canvas, size, createCanvas, canvases, null, 145000);
        const variants = [{ image: pixels(preview), rotated: false }];
        const rotated = createCanvas();
        canvases.push(rotated);
        rotated.width = preview.height;
        rotated.height = preview.width;
        const ctx = rotated.getContext("2d", { willReadFrequently: true });
        ctx.translate(rotated.width, 0);
        ctx.rotate(Math.PI / 2);
        ctx.drawImage(preview, 0, 0);
        variants.push({ image: pixels(rotated), rotated: true });
        preview.width = preview.height = rotated.width = rotated.height = 0;
        for (const variant of variants) {
            const found = analyzeDocumentFrame(variant.image);
            if (!found?.detected || !found.corners || found.light === "dark" || found.focus === "check") {
                observe("line-not-confirmed", size, variant.rotated, { detected: found?.detected === true, light: found?.light, focus: found?.focus });
                continue;
            }
            const normalized = found.corners.map(point => variant.rotated
                ? { x: point.y, y: 1 - point.x }
                : point);
            const candidate = validateDocumentQuad(normalized.map(point => ({ x: point.x * canvas.width,
                y: point.y * canvas.height })), canvas.width, canvas.height, guide);
            if (!candidate?.framed || candidate.smallestWidth < 720 || candidate.smallestHeight < 450) {
                observe("geometry-not-confirmed", size, variant.rotated, { validGeometry: Boolean(candidate), framed: candidate?.framed,
                    width: candidate?.smallestWidth, height: candidate?.smallestHeight });
                continue;
            }
            const verified = confirmDocumentOutline(canvas, { ...candidate, detector: "line-evidence" },
                createCanvas, canvases, true);
            if (!verified) {
                observe("high-resolution-not-confirmed", size, variant.rotated, diagnostics ?
                    outlineSupport(readOutlineSample(canvas, 1440, createCanvas, canvases), candidate) : {});
                continue;
            }
            observe("high-resolution-confirmed", size, variant.rotated, { minimum: verified.outlineMinimum,
                mean: verified.outlineMean, area: verified.area, bounds: verified.bounds });
            // analyzeDocumentFrame ya exige cuatro transiciones coherentes en
            // la muestra inicial. Si la comprobacion alta es tambien fuerte,
            // son dos escalas independientes; una tercera reduccion puede
            // perder ancho de borde por cuantizacion. En caso limite, exigirla.
            if (verified.outlineMinimum >= .60 && verified.outlineMean >= .75) {
                candidates.push(verified);
            } else {
                const independent = readOutlineSample(canvas, 1060, createCanvas, canvases);
                const support = outlineSupport(independent, verified);
                if (!supportedOutline(support)) { observe("third-scale-not-confirmed", size, variant.rotated, support); continue; }
                candidates.push({ ...verified, confidence: Math.min(verified.confidence, support.mean) });
            }
        }
    }
    if (!candidates.length || !isCurrent()) return null;
    const selected = chooseRecoveredOutline(candidates, diagnostics);
    if (!selected) observe("ambiguous-recovery", 0, false, { candidateCount: candidates.length });
    return selected;
}

export async function prepareDocumentPhoto(source, options = {}) {
    const createCanvas = options.createCanvas || (() => document.createElement("canvas"));
    const load = options.loadOpenCV || loadDocumentOpenCV;
    const detectQuad = options.detectQuad || detectDocumentQuad;
    const canvases = [];
    const current = () => !options.isCurrent || options.isCurrent();
    let working, fallback, normalizedCorners = null, decoded, enhancedDecoded, nativeOriginal, nativeDimensions;
    const quality = { detected: false, framed: false, light: "unknown", focus: "unknown",
        glare: "unknown", angle: "unknown", resolution: "unknown", ready: false, failure: "unknown" };
    const output = (status, image = null, originalImage = null, corrected = false, message = reviewMessage(quality), fullImage = null) =>
        ({ status, image, fullImage: fullImage || image, originalImage, quality: { ...quality, ready: status === "ready" && quality.ready }, message, corrected, corners: normalizedCorners });
    const unrectified = () => {
        if (nativeOriginal) {
            quality.originalImageExact = true;
            quality.originalImageKind = "exact_native";
            if (nativeDimensions) {
                quality.imageWidth = nativeDimensions.width;
                quality.imageHeight = nativeDimensions.height;
            }
            return nativeOriginal;
        }
        if (!fallback && working) fallback = encodeJpeg(working, createCanvas, canvases);
        if (fallback) {
            quality.originalImageExact = false;
            quality.originalImageKind = "reencoded_unrectified";
            quality.imageWidth = fallback.width;
            quality.imageHeight = fallback.height;
        }
        return fallback?.image || null;
    };
    try {
        const { width, height } = dimensions(source);
        if (!current()) return output("unavailable");
        if (!Number.isFinite(width) || !Number.isFinite(height) || Math.max(width, height) < 720 || Math.min(width, height) < 450 ||
            width > 10000 || height > 10000 || width * height > 50000000) {
            quality.resolution = "check";
            quality.failure = "unreadable";
            return output("review");
        }
        // Aprovecha las fotografías cercanas a 4K sin multiplicar excesivamente
        // memoria en móviles. No aumenta artificialmente los píxeles de origen.
        working = resizedCanvas(source, 4096, createCanvas, canvases, null, 10 * 1024 * 1024);
        // Si existe evidencia nativa dentro del límite, se conserva sin pérdida
        // para que la evidencia conserve los mismos píxeles de la captura.
        nativeOriginal = await readOriginalBlob(options.originalBlob);
        nativeDimensions = nativeOriginal ? { width, height } : null;
        if (!current()) return output("unavailable");
        const detector = resizedCanvas(working, 900, createCanvas, canvases);
        const fallbackAnalysis = () => {
            const preview = resizedCanvas(working, 384, createCanvas, canvases);
            const found = analyzeDocumentFrame(pixels(preview));
            const sourceQuad = found.detected && validateDocumentQuad(found.corners.map(point => ({
                x: point.x * working.width, y: point.y * working.height
            })), working.width, working.height);
            const framed = Boolean(sourceQuad?.framed);
            const tooSmall = Boolean(sourceQuad && (sourceQuad.smallestWidth < 720 || sourceQuad.smallestHeight < 450));
            Object.assign(quality, { detected: found.detected, framed, light: found.light,
                focus: found.focus, glare: found.glare, angle: found.angle, resolution: "unknown" });
            normalizedCorners = found.corners;
            // El detector secundario no autoriza automáticamente. Sólo rechaza una mala
            // calidad observada; una geometría incierta exige revisión visual explícita.
            // Iluminación extrema y desenfoque comprobado son definitivos. Un
            // fondo blanco saturado o un contorno que no se pudo confirmar queda
            // bajo revisión cuando no hay evidencia suficiente para rechazarlo.
            // No implica que una tarjeta fuera de la guía quede cortada. Sólo
            // bloquea un corte físico o una resolución comprobablemente insuficiente.
            const outsidePhoto = found.corners?.some(point => point.x <= .012 || point.x >= .988 || point.y <= .012 || point.y >= .988);
            const unreadable = found.light === "dark" || Boolean(outsidePhoto) || tooSmall ||
                (found.detected && found.focus === "check");
            if (tooSmall) quality.resolution = "check";
            if (nearVisibleOutline(sourceQuad)) quality.nearEdgeNeedsMargin = true;
            quality.failure = unreadable ? "unreadable" : "unknown";
        };
        let cv;
        try { cv = await load(); }
        catch {
            if (!current()) return output("unavailable");
            fallbackAnalysis();
            return output("unavailable", unrectified());
        }
        if (!current()) return output("unavailable");
        let quad, verifiedQuad;
        try {
            const first = {};
            try { quad = detectQuad(cv, pixels(detector), options.guide, current, first); }
            finally { detector.width = 0; detector.height = 0; }
            if (!current()) return output("unavailable");
            if (quad && !quad.clipped) {
                if (quad.framed) verifiedQuad = confirmDocumentOutline(working, quad, createCanvas, canvases, true);
                else if (nearVisibleOutline(quad)) verifiedQuad = confirmNearEdgeOutline(working, quad, createCanvas, canvases);
            }
            // El primer mapa puede perder contornos poco contrastados o no cerrar
            // el perimetro. Buscar mas detalle sin alterar la fotografia nativa.
            if ((!quad || (quad.framed || nearVisibleOutline(quad)) && !verifiedQuad) && !first.ambiguous && current()) {
                const second = {};
                const higher = detectQuad(cv, readOutlineSample(working, 1260, createCanvas, canvases, 1550000),
                    options.guide, current, second);
                if (higher?.clipped) { quad = higher; verifiedQuad = null; }
                else if (second.ambiguous) { quad = null; verifiedQuad = null; }
                else {
                    const confirmed = higher?.framed ? confirmDocumentOutline(working, higher, createCanvas, canvases, true)
                        : confirmNearEdgeOutline(working, higher, createCanvas, canvases);
                    if (confirmed && (!quad || samePhysicalOutline(quad, confirmed))) {
                        quad = { ...confirmed, detector: (confirmed.detector || "outline") + "-high-resolution" };
                        verifiedQuad = quad;
                    } else if ((!quad || !verifiedQuad) && current()) {
                        const recovered = recoverDocumentOutline(working, createCanvas, canvases, options.guide, current);
                        if (recovered && (!quad || samePhysicalOutline(quad, recovered))) {
                            quad = recovered;
                            verifiedQuad = recovered;
                        }
                    }
                }
            }
        } catch {
            fallbackAnalysis();
            return output("unavailable", unrectified());
        }
        if (!current()) return output("unavailable");
        if (!quad) {
            fallbackAnalysis();
            return output("review", unrectified());
        }
        if (verifiedQuad && !quad.clipped) quad = verifiedQuad;
        normalizedCorners = quad.normalized;
        quality.detected = true;
        quality.framed = quad.framed;
        quality.angle = "good";
        quality.confidence = quad.confidence;
        quality.detector = quad.detector || "unknown";
        quality.orientation = quad.orientation;
        if (quad.nearEdgeVerified) quality.nearEdgeVerified = true;
        else if (nearVisibleOutline(quad)) quality.nearEdgeNeedsMargin = true;
        if (quad.clipped) {
            quality.failure = "unreadable";
            return output("review", unrectified(), null, false, "El INE está cortado. Repite la foto dejando las cuatro esquinas visibles.");
        }
        const sourceQuad = validateDocumentQuad(quad.normalized.map(point => ({
            x: point.x * working.width, y: point.y * working.height
        })), working.width, working.height, options.guide);
        if (!sourceQuad || sourceQuad.smallestWidth < 720 || sourceQuad.smallestHeight < 450) {
            quality.resolution = "check";
            quality.failure = "unreadable";
            return output("review", unrectified());
        }
        quality.nativeDocumentWidth = Math.round(sourceQuad.smallestWidth);
        quality.nativeDocumentHeight = Math.round(sourceQuad.smallestHeight);
        quality.resolution = "good";
        if (!quality.framed) {
            quality.failure = "unreadable";
            return output("review", unrectified());
        }
        if (!verifiedQuad && !confirmDocumentOutline(working, quad, createCanvas, canvases)) {
            quality.ready = false;
            quality.framed = false;
            return output("review", unrectified(), null, false,
                "No pudimos confirmar las cuatro esquinas. Repite la foto sobre una superficie lisa y contrastante.");
        }
        let corrected;
        try { corrected = rectify(cv, working, sourceQuad, createCanvas, canvases); }
        catch { return output("unavailable", unrectified()); }
        if (!corrected) {
            quality.failure = "unreadable";
            quality.resolution = "check";
            return output("review", unrectified());
        }
        const fullEncoded = encodeJpeg(corrected.canvas, createCanvas, canvases, 720);
        if (!fullEncoded || fullEncoded.width < 720 || fullEncoded.height < 450) {
            quality.failure = "unreadable";
            quality.resolution = "check";
            return output("review", unrectified());
        }
        if (!current()) return output("unavailable");
        try { decoded = await (options.decodeImage || decodeJpeg)(fullEncoded.image); }
        catch { return output("unavailable", unrectified()); }
        if (!current()) return output("unavailable");
        // Evaluar siempre la calidad óptica sobre la versión completa sin filtros para
        // nunca ocultar desenfoque, oscuridad ni reflejos mediante realce artificial.
        if (!checkCorrectedPhoto(decoded, fullEncoded, corrected.padding, quality, createCanvas, canvases, options.side)) {
            quality.failure = "unreadable";
            return output("review", unrectified());
        }
        quality.fullImageWidth = fullEncoded.width;
        quality.fullImageHeight = fullEncoded.height;
        quality.upscaleFactor = 1;
        quality.enhancementApplied = false;
        quality.enhancementProfile = "none";
        quality.selectedVersion = "full_rectified";
        let selectedEncoded = fullEncoded;
        // Mejora clásica moderada + ampliación selectiva (<= 2x) sólo cuando la foto base no tiene
        // defectos ópticos y realmente requiere mejora (resolución moderada, sombra o bajo contraste).
        const baseQuality = { ...quality };
        const canEnhance = baseQuality.focus !== "check" && baseQuality.frontLegibility !== "check" &&
            baseQuality.backLegibility !== "check" && baseQuality.light === "good" && baseQuality.glare === "good";
        if (canEnhance && current()) {
            try {
                const illumination = measureDocumentIllumination(pixels(resizedCanvas(decoded, 240, createCanvas, canvases)));
                const enhancementPlan = shouldEnhanceDocument({ width: fullEncoded.width, height: fullEncoded.height, illumination });
                const enhanced = enhancementPlan.needed
                    ? enhanceDocumentCanvas(cv, corrected.canvas, { createCanvas, canvases, illumination })
                    : { canvas: corrected.canvas, upscaleFactor: 1, upscaled: false, enhancementApplied: false, filters: [] };
                if (enhanced.enhancementApplied && enhanced.canvas !== corrected.canvas && current()) {
                    const optEncoded = encodeJpeg(enhanced.canvas, createCanvas, canvases, 720);
                    if (optEncoded && optEncoded.width >= fullEncoded.width && optEncoded.height >= fullEncoded.height && current()) {
                        enhancedDecoded = await (options.decodeImage || decodeJpeg)(optEncoded.image);
                        if (current()) {
                            const optQuality = { ...baseQuality };
                            const optOk = checkCorrectedPhoto(enhancedDecoded, optEncoded, corrected.padding, optQuality, createCanvas, canvases, options.side);
                            const preservedFront = baseQuality.frontLegibility !== "good" || optQuality.frontLegibility === "good";
                            const preservedBack = baseQuality.backLegibility !== "good" || optQuality.backLegibility === "good";
                            const preservedReady = !baseQuality.ready || optQuality.ready;
                            if (optOk && preservedFront && preservedBack && preservedReady) {
                                selectedEncoded = optEncoded;
                                Object.assign(quality, optQuality, {
                                    // Un filtro clásico jamás convierte en "ready" una imagen que no lo era ópticamente.
                                    ready: Boolean(baseQuality.ready && optQuality.ready),
                                    frontLegibility: baseQuality.frontLegibility !== "good" ? baseQuality.frontLegibility : optQuality.frontLegibility,
                                    backLegibility: baseQuality.backLegibility !== "good" ? baseQuality.backLegibility : optQuality.backLegibility,
                                    fullImageWidth: fullEncoded.width,
                                    fullImageHeight: fullEncoded.height,
                                    upscaleFactor: enhanced.upscaleFactor,
                                    enhancementApplied: true,
                                    enhancementProfile: "classical_ocr",
                                    selectedVersion: "optimized"
                                });
                            }
                        }
                    }
                }
            } catch { /* Conserva la versión completa rectificada si la mejora clásica no aplica. */ }
        }
        const original = nativeOriginal || await originalEvidence(options.originalBlob, working, createCanvas, canvases);
        if (!current()) return output("unavailable");
        quality.originalImageExact = Boolean(nativeOriginal);
        quality.originalImageKind = nativeOriginal ? "exact_native" : "reencoded_unrectified";
        if (!original || original.base64 === selectedEncoded.image.base64) {
            quality.ready = false;
            quality.failure = "unknown";
            return output("unavailable", unrectified());
        }
        if (!quality.ready) {
            quality.failure = "unknown";
            return output("review", selectedEncoded.image, original, true,
                quality.backLegibility && quality.backLegibility !== "good" ?
                    "Revisa que las letras y números pequeños del reverso se lean completos. Si algún dato está borroso, repite la foto." :
                    "Amplía la fotografía y comprueba que todos los datos se puedan leer. Si no están nítidos, repite la foto.",
                fullEncoded.image);
        }
        quality.failure = null;
        return output("ready", selectedEncoded.image, original, true,
            "Foto lista. Confirma que todos los datos estén completos y legibles.",
            fullEncoded.image);
    } catch {
        quality.ready = false;
        return output("unavailable");
    } finally {
        if (typeof enhancedDecoded?.close === "function") enhancedDecoded.close();
        if (typeof decoded?.close === "function") decoded.close();
        canvases.forEach(canvas => { canvas.width = 0; canvas.height = 0; });
    }
}
