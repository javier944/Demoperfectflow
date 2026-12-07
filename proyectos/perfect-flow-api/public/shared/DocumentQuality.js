/**
 * Guía local de captura. Los bordes y la calidad son señales aproximadas:
 * no identifican ni autentican el documento, y no sustituyen el OCR del servidor.
 */
const cardRatio = 85.6 / 54;
const minimumConfidence = 0.60;
const stabilityFrames = 3;
const stabilityMs = 850;
const stabilityGapMs = 2000;
const stabilityMotion = 0.025;
const unknown = {
    detected: false, framed: false, light: "unknown", focus: "unknown", glare: "unknown",
    angle: "unknown", ready: false, corners: null, bounds: null,
    message: "No pudimos comprobar el encuadre automáticamente. Revisa la fotografía."
};

function framePixels(image) {
    const { data, width, height } = image || {};
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 48 || height < 36 ||
        width > 512 || height > 512 || width * height > 150000 || !data || data.length !== width * height * 4) return null;
    const values = new Float32Array(width * height);
    const white = new Uint8Array(values.length);
    let total = 0, dark = 0, bright = 0;
    for (let index = 0; index < values.length; index++) {
        const offset = index * 4;
        const value = data[offset] * 0.299 + data[offset + 1] * 0.587 + data[offset + 2] * 0.114;
        values[index] = value;
        white[index] = data[offset] >= 248 && data[offset + 1] >= 248 && data[offset + 2] >= 248 ? 1 : 0;
        total += value;
        if (value < 35) dark++;
        if (value >= 248) bright++;
    }
    return { values, white, width, height, light: illumination(total, dark, bright, values.length) };
}

function illumination(total, dark, bright, count) {
    if (!count) return "unknown";
    const mean = total / count;
    if (mean < 48 || dark / count > 0.62) return "dark";
    if (mean > 237 || bright / count > 0.68) return "bright";
    return "good";
}

/** Busca líneas de borde próximas al eje, sin suponer que el orden del video es el del documento. */
function edgeCandidates(frame, horizontal) {
    const { values, width, height } = frame;
    const longSize = horizontal ? width : height;
    const shortSize = horizontal ? height : width;
    const center = (longSize - 1) / 2;
    const slopes = [];
    for (let index = -7; index <= 7; index++) slopes.push(index * 0.0475);
    const votes = slopes.map(() => new Float32Array(shortSize));
    for (let y = 2; y < height - 2; y++) {
        for (let x = 2; x < width - 2; x++) {
            const index = y * width + x;
            const gx = values[index + 1] - values[index - 1];
            const gy = values[index + width] - values[index - width];
            const normal = Math.abs(horizontal ? gy : gx);
            const tangent = Math.abs(horizontal ? gx : gy);
            if (normal < 11 || normal < tangent * 1.15) continue;
            const along = horizontal ? x : y;
            const across = horizontal ? y : x;
            const weight = 0.6 + Math.min(40, normal) / 40;
            for (let slopeIndex = 0; slopeIndex < slopes.length; slopeIndex++) {
                const offset = Math.round(across - slopes[slopeIndex] * (along - center));
                if (offset >= 2 && offset < shortSize - 2) {
                    votes[slopeIndex][offset] += weight;
                }
            }
        }
    }
    const candidates = [[], []];
    for (let slopeIndex = 0; slopeIndex < slopes.length; slopeIndex++) {
        const slope = slopes[slopeIndex];
        const bins = votes[slopeIndex];
        for (let offset = 2; offset < shortSize - 2; offset++) {
            const ratio = offset / shortSize;
            // Se espera el documento centrado y de tamaño suficiente, no un pequeño objeto de fondo.
            if (ratio > 0.46 && ratio < 0.54) continue;
            if (ratio < 0.02 || ratio > 0.98) continue;
            const point = bins[offset];
            if (point < bins[offset - 1] || point < bins[offset + 1]) continue;
            const score = point + (bins[offset - 1] + bins[offset + 1]) * 0.24;
            if (score < longSize * 0.20) continue;
            candidates[ratio < 0.5 ? 0 : 1].push({ slope, offset, score });
        }
    }
    return candidates.map(items => {
        const selected = [];
        for (const candidate of items.sort((a, b) => b.score - a.score)) {
            // Evita evaluar varias veces el mismo borde por el ancho de su gradiente.
            if (selected.some(item => Math.abs(item.offset - candidate.offset) <= 3 &&
                Math.abs(item.slope - candidate.slope) <= 0.095)) continue;
            selected.push(candidate);
            if (selected.length >= 5) break;
        }
        return selected;
    });
}

function intersection(horizontal, vertical, width, height) {
    const a = horizontal.slope, b = vertical.slope;
    const denominator = 1 - a * b;
    if (Math.abs(denominator) < 0.1) return null;
    const cx = (width - 1) / 2, cy = (height - 1) / 2;
    const x = (vertical.offset + b * (horizontal.offset - a * cx - cy)) / denominator;
    return { x, y: horizontal.offset + a * (x - cx) };
}

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const proportion = (a, b) => Math.min(a, b) / Math.max(a, b);
const centerOf = corners => ({
    x: corners.reduce((sum, point) => sum + point.x, 0) / 4,
    y: corners.reduce((sum, point) => sum + point.y, 0) / 4
});

function geometry(corners, width, height) {
    if (corners.some(point => !point || point.x < 3 || point.y < 3 || point.x > width - 4 || point.y > height - 4)) return null;
    const [tl, tr, br, bl] = corners;
    if (tr.x <= tl.x || br.x <= bl.x || bl.y <= tl.y || br.y <= tr.y) return null;
    const top = distance(tl, tr), bottom = distance(bl, br);
    const left = distance(tl, bl), right = distance(tr, br);
    const cardWidth = (top + bottom) / 2, cardHeight = (left + right) / 2;
    if (cardWidth < width * 0.5 || cardHeight < height * 0.3 || cardWidth / cardHeight < 1.24 ||
        cardWidth / cardHeight > 1.98 || cardWidth * cardHeight < width * height * 0.20 ||
        proportion(top, bottom) < 0.65 || proportion(left, right) < 0.65) return null;
    const center = centerOf(corners);
    if (Math.abs(center.x / width - 0.5) > 0.22 || Math.abs(center.y / height - 0.5) > 0.22) return null;
    return { cardWidth, cardHeight, ratio: cardWidth / cardHeight, top, bottom, left, right, center };
}

function pixel(frame, x, y) {
    const { width, height, values } = frame;
    if (x < 0 || y < 0 || x >= width - 1 || y >= height - 1) return null;
    const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
    const offset = iy * width + ix;
    return (1 - fy) * ((1 - fx) * values[offset] + fx * values[offset + 1]) +
        fy * ((1 - fx) * values[offset + width] + fx * values[offset + width + 1]);
}

function edgeSupport(frame, start, end, center) {
    const length = distance(start, end);
    let nx = -(end.y - start.y) / length, ny = (end.x - start.x) / length;
    if ((center.x - start.x) * nx + (center.y - start.y) * ny < 0) { nx = -nx; ny = -ny; }
    let positive = 0, negative = 0, samples = 0, strength = 0;
    // Ignorar esquinas redondeadas; el borde completo debe conservar contraste con el exterior.
    const count = Math.max(12, Math.floor(length / 2.5));
    for (let step = 0; step < count; step++) {
        const fraction = 0.08 + step / Math.max(1, count - 1) * 0.84;
        const x = start.x + (end.x - start.x) * fraction;
        const y = start.y + (end.y - start.y) * fraction;
        const insideNear = pixel(frame, x + nx * 1.65, y + ny * 1.65);
        const insideFar = pixel(frame, x + nx * 2.8, y + ny * 2.8);
        const outsideNear = pixel(frame, x - nx * 1.65, y - ny * 1.65);
        const outsideFar = pixel(frame, x - nx * 2.8, y - ny * 2.8);
        if ([insideNear, insideFar, outsideNear, outsideFar].some(value => value === null)) continue;
        const contrast = (insideNear + insideFar - outsideNear - outsideFar) / 2;
        samples++;
        if (contrast >= 12) { positive++; strength += Math.min(70, contrast); }
        if (contrast <= -12) { negative++; strength += Math.min(70, -contrast); }
    }
    if (samples < count * 0.8) return null;
    const useful = positive + negative;
    const coverage = useful / samples;
    const consistency = useful ? Math.max(positive, negative) / useful : 0;
    if (coverage < minimumConfidence || consistency < 0.78) return null;
    return coverage + consistency * 0.15 + strength / samples / 100;
}

function locateCard(frame) {
    const { width, height } = frame;
    const [tops, bottoms] = edgeCandidates(frame, true);
    const [lefts, rights] = edgeCandidates(frame, false);
    let best = null;
    for (const top of tops) for (const bottom of bottoms) for (const left of lefts) for (const right of rights) {
        const corners = [
            intersection(top, left, width, height), intersection(top, right, width, height),
            intersection(bottom, right, width, height), intersection(bottom, left, width, height)
        ];
        const dimensions = geometry(corners, width, height);
        if (!dimensions) continue;
        const supports = [];
        for (let index = 0; index < 4; index++) {
            const support = edgeSupport(frame, corners[index], corners[(index + 1) % 4], dimensions.center);
            if (support === null) break;
            supports.push(support);
        }
        if (supports.length !== 4) continue;
        const score = supports.reduce((total, value) => total + value, 0) / 4 -
            Math.abs(dimensions.ratio - cardRatio) * 0.25 + dimensions.cardWidth / width * 0.16;
        if (!best || score > best.score) best = { corners, dimensions, score };
    }
    return best;
}

function cardPoint(corners, u, v) {
    const [tl, tr, br, bl] = corners;
    return {
        x: (1 - v) * (tl.x + (tr.x - tl.x) * u) + v * (bl.x + (br.x - bl.x) * u),
        y: (1 - v) * (tl.y + (tr.y - tl.y) * u) + v * (bl.y + (br.y - bl.y) * u)
    };
}

/** Detecta parches blancos saturados conectados: un brillo medio no revela reflejos locales. */
function largestBrightRegion(highlights, cols, rows) {
    const visited = new Uint8Array(highlights.length);
    const queue = new Int32Array(highlights.length);
    let largest = 0;
    for (let start = 0; start < highlights.length; start++) {
        if (!highlights[start] || visited[start]) continue;
        let head = 0, tail = 1;
        queue[0] = start;
        visited[start] = 1;
        while (head < tail) {
            const index = queue[head++];
            const x = index % cols, y = Math.floor(index / cols);
            const neighbours = [];
            if (x > 0) neighbours.push(index - 1);
            if (x < cols - 1) neighbours.push(index + 1);
            if (y > 0) neighbours.push(index - cols);
            if (y < rows - 1) neighbours.push(index + cols);
            for (const neighbour of neighbours) {
                if (!highlights[neighbour] || visited[neighbour]) continue;
                visited[neighbour] = 1;
                queue[tail++] = neighbour;
            }
        }
        largest = Math.max(largest, tail);
    }
    return largest / highlights.length;
}
/** Analiza el interior del documento (no los bordes de la mesa). */
function cardQuality(frame, corners) {
    const { width, height, white } = frame;
    // Usamos una muestra interior de tamaño estable, suficiente para texto y reflejos localizados.
    const cols = 72, rows = 44;
    const values = new Float32Array(cols * rows);
    const highlights = new Uint8Array(values.length);
    let total = 0, dark = 0, bright = 0;
    for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
            const point = cardPoint(corners, 0.04 + x / (cols - 1) * 0.92, 0.06 + y / (rows - 1) * 0.88);
            const value = pixel(frame, point.x, point.y);
            if (value === null) return { light: "unknown", focus: "unknown", glare: "unknown" };
            const index = y * cols + x;
            values[index] = value;
            const ix = Math.max(0, Math.min(width - 1, Math.round(point.x)));
            const iy = Math.max(0, Math.min(height - 1, Math.round(point.y)));
            highlights[index] = white[iy * width + ix];
            total += value;
            if (value < 35) dark++;
            if (value >= 248) bright++;
        }
    }
    const light = illumination(total, dark, bright, values.length);
    // Medir contraste local distribuido en 24 celdas, no sólo el fuerte borde de la tarjeta.
    const cellCols = 6, cellRows = 4;
    const cells = Array.from({ length: cellCols * cellRows }, () => ({ sum: 0, count: 0, bright: 0, sharp: 0, samples: 0 }));
    let energy = 0, samples = 0;
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
        const index = y * cols + x;
        const cell = cells[Math.min(cellRows - 1, Math.floor(y * cellRows / rows)) * cellCols +
            Math.min(cellCols - 1, Math.floor(x * cellCols / cols))];
        cell.sum += values[index];
        cell.bright += highlights[index];
        cell.count++;
        if (x === 0 || y === 0 || x === cols - 1 || y === rows - 1) continue;
        const laplacian = 4 * values[index] - values[index - 1] - values[index + 1] -
            values[index - cols] - values[index + cols];
        energy += laplacian * laplacian;
        samples++;
        cell.samples++;
        if (Math.abs(laplacian) >= 16) cell.sharp++;
    }
    const detailCells = cells.filter(cell => cell.samples && cell.sharp / cell.samples >= 0.045).length;
    const focus = light !== "good" ? "unknown" :
        samples && energy / samples >= 450 && detailCells >= 5 ? "good" : "check";
    // Una zona saturada extensa sin textura puede ocultar datos aun con luz media adecuada.
    const glareCells = cells.filter(cell => cell.bright / cell.count >= 0.36 &&
        cell.sum / cell.count >= 205 && cell.sharp / Math.max(1, cell.samples) < 0.12).length;
    const whiteFraction = highlights.reduce((total, value) => total + value, 0) / highlights.length;
    const glare = glareCells >= 2 || whiteFraction > 0.32 || largestBrightRegion(highlights, cols, rows) >= 0.075 ||
        light === "bright" ? "check" : "good";
    return { light, focus, glare };
}

function normalizedCorners(corners, width, height) {
    return corners.map(point => ({ x: point.x / width, y: point.y / height }));
}

function boundsOf(corners) {
    return {
        left: Math.min(...corners.map(point => point.x)), top: Math.min(...corners.map(point => point.y)),
        right: Math.max(...corners.map(point => point.x)), bottom: Math.max(...corners.map(point => point.y))
    };
}

function isValidGuide(guide) {
    return guide && [guide.left, guide.top, guide.right, guide.bottom].every(Number.isFinite) &&
        guide.left >= 0 && guide.top >= 0 && guide.right <= 1 && guide.bottom <= 1 &&
        guide.right - guide.left > 0.3 && guide.bottom - guide.top > 0.25;
}

function insideGuide(corners, bounds, guide) {
    if (guide != null && !isValidGuide(guide)) return false;
    const frame = isValidGuide(guide) ? guide : { left: 0.03, top: 0.03, right: 0.97, bottom: 0.97 };
    const width = frame.right - frame.left, height = frame.bottom - frame.top;
    const marginX = width * 0.012, marginY = height * 0.012;
    return bounds.right - bounds.left >= width * 0.68 && bounds.bottom - bounds.top >= height * 0.50 &&
        corners.every(point => point.x > frame.left + marginX && point.x < frame.right - marginX &&
            point.y > frame.top + marginY && point.y < frame.bottom - marginY);
}

function alignment(corners, dimensions) {
    const [tl, tr, br, bl] = corners;
    const angles = [
        Math.atan2(tr.y - tl.y, tr.x - tl.x), Math.atan2(br.y - bl.y, br.x - bl.x),
        Math.atan2(bl.x - tl.x, bl.y - tl.y), Math.atan2(br.x - tr.x, br.y - tr.y)
    ];
    const straight = angles.every(value => Math.abs(value) <= 10 * Math.PI / 180) &&
        proportion(dimensions.top, dimensions.bottom) >= 0.84 && proportion(dimensions.left, dimensions.right) >= 0.84 &&
        dimensions.ratio >= 1.39 && dimensions.ratio <= 1.79;
    return straight ? "good" : "check";
}

function qualityMessage(quality) {
    if (quality.light === "dark") return "Busca más luz antes de capturar.";
    if (quality.light === "bright") return "Reduce la luz directa y evita los reflejos.";
    if (!quality.detected) return "Coloca el INE completo sobre una superficie contrastante; alinea las cuatro esquinas.";
    if (!quality.framed) return "Acerca o centra el INE sin cortar ninguna esquina.";
    if (quality.angle !== "good") return "Coloca el documento de frente, sin inclinar la cámara.";
    if (quality.glare !== "good") return "Mueve la iluminación o cambia el ángulo para eliminar reflejos.";
    if (quality.focus !== "good") return "Espera el enfoque y confirma que los datos se vean nítidos.";
    return "Encuadre adecuado. Mantén el documento estable.";
}

/**
 * Muestra en vivo: coordenadas normalizadas en orden TL, TR, BR y BL.
 * El marco debe incluir zonas del exterior para que los cuatro bordes sean visibles.
 */
export function analyzeDocumentFrame(image, guide = image?.guide) {
    const frame = framePixels(image);
    if (!frame) return { ...unknown };
    const found = locateCard(frame);
    if (!found) {
        const quality = { ...unknown, light: frame.light };
        return { ...quality, message: qualityMessage(quality) };
    }
    const corners = normalizedCorners(found.corners, frame.width, frame.height);
    const bounds = boundsOf(corners);
    const measured = cardQuality(frame, found.corners);
    const quality = {
        detected: true, framed: insideGuide(corners, bounds, guide), ...measured,
        angle: alignment(found.corners, found.dimensions), corners, bounds, ready: false
    };
    quality.ready = quality.framed && quality.light === "good" && quality.focus === "good" &&
        quality.glare === "good" && quality.angle === "good";
    return { ...quality, message: qualityMessage(quality) };
}

function similarCorners(first, second) {
    return Array.isArray(first) && Array.isArray(second) && first.length === 4 && second.length === 4 &&
        first.every((point, index) => Number.isFinite(point.x) && Number.isFinite(point.y) &&
            Number.isFinite(second[index]?.x) && Number.isFinite(second[index]?.y) &&
            point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1 &&
            second[index].x >= 0 && second[index].x <= 1 && second[index].y >= 0 && second[index].y <= 1 &&
            distance(point, second[index]) <= stabilityMotion);
}

/** La captura automática requiere varias lecturas igualmente buenas, no un único fotograma. */
export function updateDocumentStability(previous, quality, now = Date.now()) {
    if (!quality?.ready || !similarCorners(quality.corners, quality.corners) || !Number.isFinite(now)) {
        return { since: null, lastAt: null, frames: 0, corners: null, ready: false };
    }
    const corners = quality.corners.map(point => ({ ...point }));
    const continues = previous?.frames > 0 && Number.isFinite(previous.since) && Number.isFinite(previous.lastAt) &&
        now > previous.lastAt && now - previous.lastAt <= stabilityGapMs &&
        similarCorners(previous.corners, corners) && similarCorners(previous.anchorCorners || previous.corners, corners);
    const since = continues ? previous.since : now;
    const frames = continues ? previous.frames + 1 : 1;
    const anchorCorners = continues ? previous.anchorCorners || previous.corners : corners;
    return {
        since, lastAt: now, frames, corners, anchorCorners,
        ready: frames >= stabilityFrames && now - since >= stabilityMs
    };
}