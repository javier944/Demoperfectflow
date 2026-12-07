import { createDocumentOcrWorker } from "./DocumentLocalOcrLoader.js";

const maxImageBytes = 2 * 1024 * 1024;
// Presupuesto de lectura compartido por cada lado, incluido el arranque WASM.
// En celulares lentos las líneas MRZ pueden necesitar varias pasadas.
export const documentOcrBudgetMs = 60000;
const maxWords = 512;
const maxLines = 128;
const highConfidence = 75;

// Sólo referencias genéricas impresas en diferentes versiones del INE. Nunca
// intentamos extraer, reconstruir ni verificar los valores de los campos.
const documentLabels = new Set([
    "INSTITUTO", "NACIONAL", "ELECTORAL", "CREDENCIAL", "VOTAR", "MEXICO",
    "NOMBRE", "DOMICILIO", "CLAVE", "ELECTOR", "CURP", "NACIMIENTO", "FECHA",
    "VIGENCIA", "REGISTRO", "SECCION", "ESTADO", "MUNICIPIO", "FIRMA", "EMISION",
    "SECRETARIO", "IDENTIFICACION", "DOCUMENTO"
]);

const unavailable = reason => ({ status: "unavailable", reason });

function isActive(signal, isCurrent) {
    try { return !signal?.aborted && Boolean(isCurrent()); }
    catch { return false; }
}

function documentImageUrl(image) {
    if (!["image/jpeg", "image/png"].includes(image?.mimeType) || typeof image.base64 !== "string") return null;
    const { base64 } = image;
    if (!base64.length || base64.length % 4 || base64.length > 4 * Math.ceil(maxImageBytes / 3)) return null;
    const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
    if (base64.length * 3 / 4 - padding > maxImageBytes || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null;
    return `data:${image.mimeType};base64,${base64}`;
}

/** Selecciona una muestra acotada de líneas/fragmentos con confianza propia. */
function wordRows(data) {
    const rows = [];
    let count = 0;
    const full = () => count >= maxWords || rows.length >= maxLines;
    const addLine = line => {
        if (!Array.isArray(line?.words) || !line.words.length || full()) return;
        const words = line.words.slice(0, maxWords - count);
        rows.push(words);
        count += words.length;
    };
    const addParagraph = paragraph => {
        if (Array.isArray(paragraph?.lines)) for (const line of paragraph.lines.slice(0, maxLines)) {
            if (full()) break;
            addLine(line);
        }
    };
    if (Array.isArray(data?.blocks)) for (const block of data.blocks.slice(0, maxLines)) {
        if (full()) break;
        if (Array.isArray(block?.paragraphs)) for (const paragraph of block.paragraphs.slice(0, maxLines)) {
            if (full()) break;
            addParagraph(paragraph);
        }
    }
    if (!rows.length && Array.isArray(data?.paragraphs)) for (const paragraph of data.paragraphs.slice(0, maxLines)) addParagraph(paragraph);
    if (!rows.length && Array.isArray(data?.lines)) for (const line of data.lines.slice(0, maxLines)) addLine(line);
    // Formatos antiguos sin líneas: no inventamos distribución de texto.
    if (!rows.length && Array.isArray(data?.words)) addLine({ words: data.words });
    return rows;
}

function fragment(word) {
    if (typeof word?.text !== "string" || word.text.length > 100 || !Number.isFinite(word.confidence) ||
        word.confidence < 0 || word.confidence > 100) return null;
    const raw = word.text.normalize("NFKD").replace(/\p{M}+/gu, "").toUpperCase().trim();
    const value = raw.replace(/[^A-Z0-9]/g, "");
    if (value.length < 3 || value.length > 64 || new Set(value).size < 2) return null;
    const machineText = /^[A-Z0-9<]{12,90}$/.test(raw) && /<{2,}/.test(raw) && value.length >= 12;
    if (!machineText && value.length / raw.length < .78) return null;
    const letterWord = /^[A-Z]{3,24}$/.test(value) && /[AEIOU]/.test(value) && /[B-DF-HJ-NP-TV-Z]/.test(value);
    const numberWord = /^\d{3,24}$/.test(value);
    const mixed = /[A-Z]/.test(value) && /\d/.test(value) && value.length >= 4 && value.length <= 40;
    if (!letterWord && !numberWord && !mixed && !machineText) return null;
    return { value, confidence: word.confidence, letterWord, machineText };
}

// El reverso requiere una señal específica de lectura de los identificadores,
// no sólo un QR o palabras genéricas. No se recuperan caracteres faltantes
// ni se extraen valores hacia fuera; la evidencia temporal sólo existe en memoria
// para comprobar consistencia entre pasadas locales y nunca se devuelve ni registra.
function backReadingAnalysis(rows, { mrzOnly = false } = {}) {
    let machineLineCount = 0, machineConfidenceSum = 0, machineTokenCount = 0;
    let machineReadableLines = 0, mrzReadableCharCount = 0;
    const unique = new Set();
    const mrzLine1Values = new Set();
    const mrzLine2Values = new Set();
    const cicValues = new Set();
    const idValues = new Set();
    for (const row of rows) {
        const pieces = row.filter(word => typeof word?.text === "string" && word.text.length > 0 && word.text.length <= 100 &&
            Number.isFinite(word.confidence) && word.confidence >= 0 && word.confidence <= 100);
        if (!pieces.length || pieces.length !== row.length || pieces.length > 30) continue;
        const line = pieces.map(word => word.text.normalize("NFKD").replace(/\p{M}+/gu, "").toUpperCase().trim()).join(" ");
        const compact = line.replace(/\s+/g, "");
        if (!compact || compact.length > 85 || unique.has(compact)) continue;
        unique.add(compact);
        const confident = pieces.every(word => word.confidence >= 78);
        // Se permite que Tesseract separe por espacios fragmentos impresos en
        // una misma línea, pero nunca unir renglones o sustituir símbolos/dígitos.
        const machine = /^[A-Z0-9<]+$/.test(compact) && compact.length >= 12 &&
            (/^IDMEX/.test(compact) || /<{2,}/.test(compact) && /\d/.test(compact));
        if (machine) {
            machineLineCount++;
            machineConfidenceSum += pieces.reduce((sum, word) => sum + word.confidence, 0);
            machineTokenCount += pieces.length;
            if (confident && compact.length >= 22) {
                machineReadableLines++;
                mrzReadableCharCount = Math.min(120, mrzReadableCharCount + compact.length);
            }
            if (confident && /^IDMEX\d{10}<<\d{13}$/.test(compact)) mrzLine1Values.add(compact);
            else if (confident && /^\d{6,7}[HMX<]\d{6,7}MEX[A-Z0-9<]{8,}$/.test(compact)) mrzLine2Values.add(compact);
        }
        const cicMatch = confident && !mrzOnly ? /^CIC\s*:?\s*(\d{8,9})$/.exec(line) : null;
        if (cicMatch) cicValues.add(cicMatch[1]);
        const idMatch = confident && !mrzOnly ? /^(?:ID\s*CIUDADANO|IDENTIFICADOR)\s*:?\s*(\d{8,9})$/.exec(line) : null;
        if (idMatch) idValues.add(idMatch[1]);
    }
    const completeLineCount = mrzLine1Values.size;
    const mrzSecondLineCount = mrzLine2Values.size === 1 ? 1 : 0;
    const cicLabels = cicValues.size;
    const idLabels = idValues.size;
    const backConfidence = machineTokenCount ? Math.round(machineConfidenceSum / machineTokenCount) : 0;
    const mrzLinesConfirmedCount = (completeLineCount === 1 ? 1 : 0) + (mrzSecondLineCount === 1 ? 1 : 0);
    return {
        metrics: {
            machineLineCount, machineReadableLines, completeLineCount,
            mrzSecondLineCount, mrzLinesConfirmedCount, mrzReadableCharCount,
            cicLabels, idLabels, backConfidence
        },
        evidence: { mrzLine1Values, mrzLine2Values, cicValues, idValues }
    };
}

function backRegion(data, width, height, { focusLine2 = false } = {}) {
    if (![width, height].every(value => Number.isInteger(value) && value >= 450 && value <= 4096)) return null;
    // Si se observó texto de máquina arriba, concentrar la lectura allí. Si no,
    // probar la banda inferior amplia. Si falta confirmar la línea 2 MRZ y se conoce
    // la posición vertical de la línea 1 (IDMEX), enfocar la banda MRZ dirigida a línea 2.
    let upper = 0, lower = 0;
    let idmexTop = Infinity, idmexBottom = -Infinity;
    for (const row of wordRows(data)) for (const word of row) {
        if (typeof word?.text !== "string" || !(/IDMEX/i.test(word.text) || /<{2}/.test(word.text))) continue;
        const y0 = word.bbox?.y0, y1 = word.bbox?.y1;
        const center = (y0 + y1) / 2;
        if (!Number.isFinite(center) || center < 0 || center > height) continue;
        if (center < height / 2) upper++; else lower++;
        if (focusLine2 && /IDMEX/i.test(word.text) && Number.isFinite(y0) && Number.isFinite(y1) && y1 > y0) {
            if (y0 < idmexTop) idmexTop = y0;
            if (y1 > idmexBottom) idmexBottom = y1;
        }
    }
    if (focusLine2 && Number.isFinite(idmexTop) && Number.isFinite(idmexBottom) && idmexBottom > idmexTop) {
        const lineH = Math.max(16, idmexBottom - idmexTop);
        const top = Math.max(0, Math.floor(idmexTop - lineH * 0.6));
        const bandHeight = Math.min(height - top, Math.max(Math.floor(height * 0.36), Math.floor(lineH * 6.5)));
        if (bandHeight >= 48) return { left: 0, top, width, height: bandHeight };
    }
    const band = Math.floor(height * .58);
    return { left: 0, top: upper > lower ? 0 : height - band, width, height: band };
}

function frontRegion(data, width, height) {
    if (![width, height].every(value => Number.isInteger(value) && value >= 450 && value <= 4096)) return null;
    // Zona principal de datos (nombre/CURP/fechas) sin alterar ni recortar la foto enviada.
    let leftHits = 0, rightHits = 0;
    for (const row of wordRows(data)) for (const word of row) {
        if (typeof word?.text !== "string") continue;
        const normalized = word.text.normalize("NFKD").replace(/\p{M}+/gu, "").toUpperCase().replace(/[^A-Z]/g, "");
        if (!documentLabels.has(normalized)) continue;
        const cx = (word.bbox?.x0 + word.bbox?.x1) / 2;
        if (!Number.isFinite(cx) || cx < 0 || cx > width) continue;
        if (cx < width * 0.45) leftHits++; else rightHits++;
    }
    const regionWidth = Math.floor(width * 0.74);
    const regionHeight = Math.floor(height * 0.80);
    const left = leftHits > rightHits + 1 ? Math.floor(width * 0.02) : Math.floor(width * 0.24);
    const top = Math.floor(height * 0.12);
    return { left, top, width: Math.min(regionWidth, width - left), height: Math.min(regionHeight, height - top) };
}
/** Devuelve exclusivamente señales agregadas de legibilidad. El texto de OCR
 * existe sólo transitoriamente en memoria y no sale de esta evaluación. */
const normalizedWordText = word => typeof word?.text === "string"
    ? word.text.normalize("NFKD").replace(/\p{M}+/gu, "").toUpperCase().trim() : "";

/** Señal orientativa: comprueba etiqueta impresa y año legible; evidencia temporal sólo en memoria. */
function vigenciaAnalysis(rows) {
    const reliable = word => Number.isFinite(word?.confidence) && word.confidence >= highConfidence;
    const label = word => reliable(word) && /^V[I1L]GENC[I1L]A:?$/.test(normalizedWordText(word));
    const singleYear = word => reliable(word) && /^20\d{2}$/.test(normalizedWordText(word));
    const yearToken = word => reliable(word) &&
        /^(?:20\d{2}(?:[-–]20\d{2})?|(?:0?[1-9]|[12]\d|3[01])[/.\-](?:0?[1-9]|1[0-2])[/.\-]20\d{2})$/.test(normalizedWordText(word));
    const otherFieldLabel = word => /^(?:EMISION|EXPEDICION|REGISTRO|NACIMIENTO|CURP|CLAVE|ELECTOR|SECCION|DOMICILIO):?$/.test(normalizedWordText(word));
    const extractYearKey = (row, start) => {
        const a = row[start], b = row[start + 1], c = row[start + 2];
        if (!a || otherFieldLabel(a)) return null;
        if (singleYear(a) && b && /^[-–]$/.test(normalizedWordText(b)) && singleYear(c)) {
            return normalizedWordText(a) + "-" + normalizedWordText(c);
        }
        if (yearToken(a)) {
            // Rechaza dos años independientes distintos contiguos sin separador de rango.
            if (b && singleYear(b) && normalizedWordText(b) !== normalizedWordText(a)) return "AMBIGUOUS";
            return normalizedWordText(a);
        }
        if (normalizedWordText(a) === ":" && b) return extractYearKey(row, start + 1);
        return null;
    };
    const foundKeys = new Set();
    let ambiguous = false;
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const index = row.findIndex(label);
        if (index < 0) continue;
        const inline = extractYearKey(row, index + 1);
        if (inline === "AMBIGUOUS") { ambiguous = true; continue; }
        if (inline) { foundKeys.add(inline); continue; }
        // También acepta la etiqueta sola seguida inmediatamente por un año o rango,
        // sin mezclar fechas de nacimiento, emisión, registro ni otros campos.
        const next = rows[i + 1];
        if (index === row.length - 1 && Array.isArray(next) && next.length >= 1 && next.length <= 3 &&
            !next.some(otherFieldLabel)) {
            const below = extractYearKey(next, 0);
            if (below === "AMBIGUOUS") { ambiguous = true; continue; }
            if (below) foundKeys.add(below);
        }
    }
    if (foundKeys.size > 1) ambiguous = true;
    return { count: !ambiguous && foundKeys.size === 1 ? 1 : 0, values: foundKeys, ambiguous };
}

const mexicanCurpStates = new Set([
    "AS", "BC", "BS", "CC", "CL", "CM", "CS", "CH", "DF", "DG", "GT", "GR", "HG", "JC", "MC", "MN",
    "MS", "NT", "NL", "OC", "PL", "QT", "QR", "SP", "SL", "SR", "TC", "TS", "TL", "VZ", "YN", "ZS", "NE"
]);

const nonNameFrontTokens = new Set([
    "INSTITUTO", "NACIONAL", "ELECTORAL", "FEDERAL", "CREDENCIAL", "PARA", "VOTAR", "MEXICO",
    "ESTADOS", "UNIDOS", "MEXICANOS", "NOMBRE", "NOMBFE", "NOMBRES", "APELLIDO", "APELLIDOS",
    "DOMICILIO", "CURP", "CLAVE", "ELECTOR", "VIGENCIA", "FECHA", "NACIMIENTO", "SEXO",
    "ESTADO", "MUNICIPIO", "SECCION", "EMISION", "EXPEDICION", "REGISTRO", "LOCALIDAD",
    "FIRMA", "SECRETARIO", "EJECUTIVO", "IDENTIFICACION", "DOCUMENTO", "ANO", "ANIO", "EDAD",
    "FOLIO", "CIC", "ID", "CIUDADANO", "CALLE", "COLONIA", "COL", "AVENIDA", "AV", "BLVD",
    "BOULEVARD", "FRACC", "FRACCIONAMIENTO", "PRIVADA", "PRIV", "ANDADOR", "CIRCUITO",
    "CALZADA", "CARRETERA", "PROLONGACION", "NUMERO", "NUM", "NO", "EXT", "INT", "DEPTO",
    "EDIF", "EDIFICIO", "MANZANA", "MZ", "LOTE", "LT", "CP", "CODIGO", "POSTAL", "BARRIO",
    "CENTRO", "PUEBLO", "EJIDO", "RANCHERIA", "RESIDENCIAL", "UNIDAD", "HABITACIONAL",
    "CERRADA", "RETORNO", "PASEO", "PERIFERICO", "ZONA", "DELEGACION", "ALCALDIA", "CIUDAD", "CDMX"
]);

const nameBoundaryTokens = new Set([
    "DOMICILIO", "CALLE", "COLONIA", "COL", "AVENIDA", "AV", "BLVD", "BOULEVARD", "FRACC",
    "FRACCIONAMIENTO", "PRIVADA", "CURP", "CLAVE", "ELECTOR", "VIGENCIA", "FECHA", "NACIMIENTO",
    "REGISTRO", "EMISION", "EXPEDICION", "SECCION", "ESTADO", "MUNICIPIO", "LOCALIDAD",
    "CP", "CODIGO", "POSTAL", "SEXO", "FIRMA"
]);

const nameConnectorParticles = new Set(["DE", "DEL", "LA", "LAS", "LOS", "Y"]);

function isGeometricallyNear(anchor, token, maxLinesBelow = 2) {
    const a = anchor?.bbox, b = token?.bbox;
    if (!a || !b || ![a.x0, a.y0, a.x1, a.y1, b.x0, b.y0, b.x1, b.y1].every(Number.isFinite)) return true;
    const lineH = Math.max(12, a.y1 - a.y0);
    return b.y0 >= a.y0 - lineH * 0.7 && b.y1 <= a.y1 + lineH * (maxLinesBelow + 1.6);
}

function plausibleBirthDateKey(raw) {
    const match = /^(0?[1-9]|[12]\d|3[01])[/.\-](0?[1-9]|1[0-2])[/.\-](19\d{2}|20[0-2]\d)$/.exec(raw);
    if (!match) return null;
    const day = Number(match[1]), month = Number(match[2]), year = Number(match[3]);
    const maxBirthYear = new Date().getUTCFullYear() - 14;
    if (year < 1900 || year > maxBirthYear) return null;
    const check = new Date(Date.UTC(year, month - 1, day));
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function normalizedCurpCandidate(clean, allowOcrConfusions) {
    if (clean.length !== 18) return null;
    const fixDigit = ch => allowOcrConfusions ? (ch === "O" ? "0" : ch === "I" || ch === "L" ? "1" : ch) : ch;
    const prefix = clean.slice(0, 4);
    const digits6 = [...clean.slice(4, 10)].map(fixDigit).join("");
    const sex = clean[10];
    const state = clean.slice(11, 13);
    const consonants = clean.slice(13, 16);
    const homo0 = clean[16];
    const homo1 = fixDigit(clean[17]);
    if (!/^[A-Z]{4}$/.test(prefix) || !/^\d{6}$/.test(digits6) || !/^[HMX]$/.test(sex)) return null;
    if (!mexicanCurpStates.has(state) || !/^[B-DF-HJ-NP-TV-Z]{3}$/.test(consonants)) return null;
    if (!/^[A-Z0-9]$/.test(homo0) || !/^\d$/.test(homo1)) return null;
    const mm = Number(digits6.slice(2, 4)), dd = Number(digits6.slice(4, 6));
    if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
    return prefix + digits6 + sex + state + consonants + homo0 + homo1;
}

/**
 * Señales estrictamente numéricas (0 o 1) sobre campos críticos del frente:
 * nombre, CURP, fecha de nacimiento y vigencia. Asocia valores a etiquetas
 * claras, rechaza rótulos de otros campos y ambigüedades; la evidencia
 * comparativa entre pasadas existe sólo en memoria temporal y nunca sale.
 */
function frontCriticalFieldAnalysis(rows) {
    const reliable = word => Number.isFinite(word?.confidence) && word.confidence >= highConfidence;
    const codeReliable = word => Number.isFinite(word?.confidence) && word.confidence >= 60;
    const otherBirthBlockers = new Set(["EMISION", "EXPEDICION", "REGISTRO", "VIGENCIA"]);
    const otherRowBlockers = new Set(["EMISION", "EXPEDICION", "REGISTRO", "VIGENCIA", "CURP", "DOMICILIO", "SECCION", "CLAVE", "ELECTOR"]);
    const curpKeys = new Set();
    const birthDateKeys = new Set();
    let nameTokens = new Set();
    let nameAmbiguous = false;

    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const rowCleanSet = new Set(row.map(token => normalizedWordText(token).replace(/[^A-Z]/g, "")));
        const isElectorKeyRow = rowCleanSet.has("CLAVE") && rowCleanSet.has("ELECTOR");

        for (let j = 0; j < row.length; j++) {
            const word = row[j];
            if (!codeReliable(word)) continue;
            const raw = normalizedWordText(word);
            const clean = raw.replace(/[^A-Z0-9]/g, "");

            // 1. CURP: exige estructura CURP real (4 letras + fecha + sexo + entidad mexicana + 3 consonantes + homoclave)
            //    y nunca confunde CLAVE DE ELECTOR ni acepta dos CURPs contradictorias.
            if (!isElectorKeyRow) {
                if (word.confidence >= 68) {
                    const standalone = normalizedCurpCandidate(clean, true);
                    if (standalone) curpKeys.add(standalone);
                }
                if (reliable(word) && /^C[U0]R[PF]:?$/.test(raw)) {
                    const sameRowTail = row.slice(j + 1, j + 4).filter(token => codeReliable(token) && isGeometricallyNear(word, token, 0));
                    const nextRowHead = j === row.length - 1 ? (rows[i + 1] || []).slice(0, 3).filter(token => codeReliable(token) && isGeometricallyNear(word, token, 1)) : [];
                    const tail = sameRowTail.length ? sameRowTail : nextRowHead;
                    const first = tail[0] ? normalizedWordText(tail[0]).replace(/[^A-Z0-9]/g, "") : "";
                    const joinedTwo = tail.slice(0, 2).map(token => normalizedWordText(token).replace(/[^A-Z0-9]/g, "")).join("");
                    const candidate = normalizedCurpCandidate(first, true) || normalizedCurpCandidate(joinedTwo, true);
                    if (candidate) curpKeys.add(candidate);
                }
            }

            if (!reliable(word)) continue;

            // 2. Fecha de nacimiento: SIEMPRE asociada explícitamente a rótulo NACIMIENTO (jamás a FECHA EMISIÓN / VIGENCIA).
            const isBirthLabel = /^NAC[I1L]M[I1L]ENT[O0]:?$/.test(raw) ||
                (raw === "NAC." && j > 0 && /^FECHA$/.test(normalizedWordText(row[j - 1])));
            if (isBirthLabel && !row.slice(0, j + 1).some(token => otherBirthBlockers.has(normalizedWordText(token).replace(/[^A-Z]/g, "")))) {
                let foundInline = false;
                for (let k = j + 1; k < Math.min(row.length, j + 5); k++) {
                    const token = row[k];
                    const tokenAlpha = normalizedWordText(token).replace(/[^A-Z]/g, "");
                    if (otherRowBlockers.has(tokenAlpha) || tokenAlpha === "SEXO") break;
                    if (!reliable(token) || !isGeometricallyNear(word, token, 0)) continue;
                    const parsed = plausibleBirthDateKey(normalizedWordText(token));
                    if (parsed) { birthDateKeys.add(parsed); foundInline = true; }
                }
                if (!foundInline && rows[i + 1]) {
                    const nextRow = rows[i + 1];
                    const nextBlocked = nextRow.some(token => otherRowBlockers.has(normalizedWordText(token).replace(/[^A-Z]/g, "")));
                    if (!nextBlocked) {
                        for (const token of nextRow.slice(0, 4)) {
                            if (!reliable(token) || !isGeometricallyNear(word, token, 1)) continue;
                            const parsed = plausibleBirthDateKey(normalizedWordText(token));
                            if (parsed) birthDateKeys.add(parsed);
                        }
                    }
                }
            }

            // 3. Nombre: exige rótulo NOMBRE y al menos 2 palabras reales de nombre (nunca rótulos de domicilio/calle/colonia ni números).
            if (/^(?:NOMBRE|NOMBFE|NOM8RE|N0MBRE|NOMBRES):?$/.test(raw)) {
                const coreWords = new Set();
                const scanNameTokens = (tokens, anchorWord, maxLines) => {
                    for (const token of tokens) {
                        if (!reliable(token) || !isGeometricallyNear(anchorWord, token, maxLines)) continue;
                        const rawToken = normalizedWordText(token);
                        if (/\d/.test(rawToken)) return false;
                        const alpha = rawToken.replace(/[^A-Z]/g, "");
                        if (!alpha) continue;
                        if (nameBoundaryTokens.has(alpha)) return false;
                        if (nameConnectorParticles.has(alpha)) continue;
                        if (nonNameFrontTokens.has(alpha)) continue;
                        if (alpha.length >= 2 && alpha.length <= 24 && /[AEIOU]/.test(alpha) && /[B-DF-HJ-NP-TV-Z]/.test(alpha)) {
                            coreWords.add(alpha);
                        }
                    }
                    return true;
                };
                const keepScanning = scanNameTokens(row.slice(j + 1), word, 0);
                if (keepScanning) {
                    for (let r = i + 1; r <= Math.min(rows.length - 1, i + 3); r++) {
                        const lineTokens = rows[r];
                        const hasBlocker = lineTokens.some(token => {
                            const t = normalizedWordText(token);
                            const alpha = t.replace(/[^A-Z]/g, "");
                            return /\d/.test(t) || nameBoundaryTokens.has(alpha);
                        });
                        if (hasBlocker) break;
                        if (!scanNameTokens(lineTokens, word, 3)) break;
                    }
                }
                if (coreWords.size >= 2) {
                    if (!nameTokens.size) {
                        nameTokens = coreWords;
                    } else {
                        const shared = [...coreWords].filter(token => nameTokens.has(token)).length;
                        if (shared < Math.min(coreWords.size, nameTokens.size)) nameAmbiguous = true;
                    }
                }
            }
        }
    }

    const nombreSignalCount = !nameAmbiguous && nameTokens.size >= 2 ? 1 : 0;
    const curpSignalCount = curpKeys.size === 1 ? 1 : 0;
    const nacimientoSignalCount = birthDateKeys.size === 1 ? 1 : 0;
    const vigencia = vigenciaAnalysis(rows);
    return {
        metrics: {
            vigenciaLabelYearCount: vigencia.count,
            nombreSignalCount,
            curpSignalCount,
            nacimientoSignalCount,
            criticalFrontFieldCount: nombreSignalCount + curpSignalCount + nacimientoSignalCount + vigencia.count
        },
        evidence: {
            curpValues: curpKeys,
            birthValues: birthDateKeys,
            vigenciaValues: vigencia.values,
            vigenciaAmbiguous: vigencia.ambiguous,
            nameTokens,
            nameAmbiguous
        }
    };
}

function reconcileExactField(set1, set2, amb1 = false, amb2 = false) {
    if (amb1 || amb2 || set1.size > 1 || set2.size > 1) return { count: 0, conflict: true };
    const v1 = set1.size === 1 ? [...set1][0] : null;
    const v2 = set2.size === 1 ? [...set2][0] : null;
    if (v1 && v2) return v1 === v2 ? { count: 1, conflict: false } : { count: 0, conflict: true };
    if (v1 || v2) return { count: 1, conflict: false };
    return { count: 0, conflict: false };
}

function reconcileNameField(tokens1, tokens2, amb1 = false, amb2 = false) {
    if (amb1 || amb2) return { count: 0, conflict: true };
    const has1 = tokens1.size >= 2;
    const has2 = tokens2.size >= 2;
    if (has1 && has2) {
        const shared = [...tokens1].filter(token => tokens2.has(token)).length;
        const minSize = Math.min(tokens1.size, tokens2.size);
        const compatible = shared >= minSize;
        return compatible ? { count: 1, conflict: false } : { count: 0, conflict: true };
    }
    if (has1 || has2) return { count: 1, conflict: false };
    return { count: 0, conflict: false };
}

function mergeFrontPassResults(whole, directed, ev1, ev2, secondPassMeta) {
    const nombre = reconcileNameField(ev1.nameTokens, ev2.nameTokens, ev1.nameAmbiguous, ev2.nameAmbiguous);
    const curp = reconcileExactField(ev1.curpValues, ev2.curpValues);
    const nacimiento = reconcileExactField(ev1.birthValues, ev2.birthValues);
    const vigencia = reconcileExactField(ev1.vigenciaValues, ev2.vigenciaValues, ev1.vigenciaAmbiguous, ev2.vigenciaAmbiguous);
    const conflictingFieldCount = Number(nombre.conflict) + Number(curp.conflict) + Number(nacimiento.conflict) + Number(vigencia.conflict);
    const criticalFrontFieldCount = nombre.count + curp.count + nacimiento.count + vigencia.count;
    const base = whole.status === "readable" ? whole
        : directed.status === "readable" ? directed
            : directed.legibilityScore > whole.legibilityScore ? directed : whole;
    if (conflictingFieldCount > 0) {
        return {
            ...base,
            status: "review",
            reason: "conflicting_local_passes",
            nombreSignalCount: nombre.count,
            curpSignalCount: curp.count,
            nacimientoSignalCount: nacimiento.count,
            vigenciaLabelYearCount: vigencia.count,
            criticalFrontFieldCount,
            conflictingFieldCount,
            ...secondPassMeta
        };
    }
    return {
        ...base,
        nombreSignalCount: nombre.count,
        curpSignalCount: curp.count,
        nacimientoSignalCount: nacimiento.count,
        vigenciaLabelYearCount: vigencia.count,
        criticalFrontFieldCount,
        conflictingFieldCount: 0,
        legibilityScore: Math.max(whole.legibilityScore || 0, directed.legibilityScore || 0),
        ...secondPassMeta
    };
}

function mergeBackPassResults(whole, directed, ev1, ev2, secondPassMeta) {
    const mrzLine1 = reconcileExactField(ev1.mrzLine1Values, ev2.mrzLine1Values);
    const mrzLine2 = reconcileExactField(ev1.mrzLine2Values, ev2.mrzLine2Values);
    const cic = reconcileExactField(ev1.cicValues, ev2.cicValues);
    const id = reconcileExactField(ev1.idValues, ev2.idValues);
    const conflictingFieldCount = Number(mrzLine1.conflict) + Number(mrzLine2.conflict) + Number(cic.conflict) + Number(id.conflict);
    const completeLineCount = mrzLine1.count;
    const mrzSecondLineCount = mrzLine2.count;
    const mrzLinesConfirmedCount = completeLineCount + mrzSecondLineCount;
    const cicLabels = cic.count;
    const idLabels = id.count;
    const machineReadableLines = Math.max(whole.machineReadableLines || 0, directed.machineReadableLines || 0, mrzLinesConfirmedCount);
    const mrzReadableCharCount = Math.max(whole.mrzReadableCharCount || 0, directed.mrzReadableCharCount || 0);
    const mergedCounters = {
        completeLineCount, mrzSecondLineCount, mrzLinesConfirmedCount,
        cicLabels, idLabels, machineReadableLines, mrzReadableCharCount,
        conflictingFieldCount
    };
    if (conflictingFieldCount > 0) {
        const base = directed.legibilityScore > whole.legibilityScore ? directed : whole;
        return {
            ...base,
            ...mergedCounters,
            status: "review",
            reason: "conflicting_local_passes",
            ...secondPassMeta
        };
    }
    const identifiers = (completeLineCount === 1 && machineReadableLines >= 1) || (cicLabels === 1 && idLabels === 1);
    if (identifiers) {
        const base = whole.status === "readable" ? whole : directed.status === "readable" ? directed : whole;
        const reason = completeLineCount === 1 && mrzSecondLineCount === 0 && !(cicLabels === 1 && idLabels === 1)
            ? "partial_mrz" : "legible";
        return {
            ...base,
            ...mergedCounters,
            status: "readable",
            reason,
            legibilityScore: Math.max(whole.legibilityScore || 0, directed.legibilityScore || 0),
            ...secondPassMeta
        };
    }
    // Si la segunda lectura es incierta, nunca convertir una señal contradictoria en un bloqueo definitivo.
    const chosen = whole.reason === "back_low_legibility" ? directed
        : directed.reason === "back_low_legibility" ? whole
            : directed.machineReadableLines > whole.machineReadableLines ? directed : whole;
    return { ...chosen, ...mergedCounters, ...secondPassMeta };
}

/**
 * Recorta y ajusta selectivamente (<= 2x, nunca excediendo maxSide ni maxPixels)
 * una región de texto para la segunda lectura OCR local en memoria, aplicando
 * ajuste suave de contraste clásico. Libera los recursos temporales en finally;
 * nunca modifica ni sustituye la foto original.
 */
export async function prepareZoomedOcrRegion(dataUrl, region, {
    maxScale = 2, maxSide = 2000, maxPixels = 2400000,
    createCanvas = typeof document !== "undefined" ? () => document.createElement("canvas") : null,
    decodeImage = null
} = {}) {
    if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/") || !region || typeof createCanvas !== "function") return null;
    const { left, top, width, height } = region;
    if (![left, top, width, height].every(Number.isFinite) || width < 64 || height < 48) return null;
    let decoded = null, canvas = null;
    try {
        if (typeof decodeImage === "function") {
            decoded = await decodeImage(dataUrl);
        } else if (typeof createImageBitmap === "function" && typeof atob === "function") {
            const comma = dataUrl.indexOf(",");
            if (comma < 0) return null;
            const mime = dataUrl.slice(5, dataUrl.indexOf(";")) || "image/jpeg";
            const bytes = Uint8Array.from(atob(dataUrl.slice(comma + 1)), c => c.charCodeAt(0));
            decoded = await createImageBitmap(new Blob([bytes], { type: mime }));
        } else {
            return null;
        }
        const srcW = decoded?.naturalWidth || decoded?.width || 0;
        const srcH = decoded?.naturalHeight || decoded?.height || 0;
        if (srcW < left + width || srcH < top + height) return null;
        const clampedMax = Math.max(1, Math.min(2, Number(maxScale) || 2));
        const maxSideLimit = Number.isFinite(maxSide) && maxSide >= 64 ? Math.floor(maxSide) : 2000;
        const maxPixelLimit = Number.isFinite(maxPixels) && maxPixels >= 4096 ? Math.floor(maxPixels) : 2400000;
        // Respetar estrictamente maxSide y maxPixels incluso si la región de origen ya los excede.
        const rawScale = Math.min(
            clampedMax,
            maxSideLimit / Math.max(width, height),
            Math.sqrt(maxPixelLimit / (width * height))
        );
        if (!(rawScale > 0)) return null;
        let targetW = Math.min(maxSideLimit, Math.max(1, Math.floor(width * rawScale)));
        let targetH = Math.min(maxSideLimit, Math.max(1, Math.floor(height * rawScale)));
        if (targetW * targetH > maxPixelLimit) {
            const shrink = Math.sqrt(maxPixelLimit / (targetW * targetH));
            targetW = Math.max(1, Math.floor(targetW * shrink));
            targetH = Math.max(1, Math.floor(targetH * shrink));
        }
        if (targetW < 64 || targetH < 48) return null;
        const scale = Number(Math.min(clampedMax, targetW / width).toFixed(2));
        canvas = createCanvas();
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return null;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(decoded, left, top, width, height, 0, 0, targetW, targetH);
        // Normalización lineal moderada de luminancia si la región tiene contraste bajo.
        if (typeof ctx.getImageData === "function" && typeof ctx.putImageData === "function") {
            const img = ctx.getImageData(0, 0, targetW, targetH);
            const pixels = img.data;
            const hist = new Uint32Array(256);
            const total = targetW * targetH;
            for (let i = 0; i < pixels.length; i += 4) {
                const lum = Math.round(pixels[i] * 0.299 + pixels[i + 1] * 0.587 + pixels[i + 2] * 0.114);
                hist[lum < 0 ? 0 : lum > 255 ? 255 : lum]++;
            }
            const pct = fraction => {
                const target = Math.floor(total * fraction);
                let acc = 0;
                for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= target) return v; }
                return 255;
            };
            const lo = pct(0.02), hi = pct(0.98), span = hi - lo;
            if (span >= 18 && span < 175) {
                const factor = 255 / span;
                const blend = 0.42;
                for (let i = 0; i < pixels.length; i += 4) {
                    for (let c = 0; c < 3; c++) {
                        const stretched = Math.max(0, Math.min(255, (pixels[i + c] - lo) * factor));
                        pixels[i + c] = Math.round(pixels[i + c] * (1 - blend) + stretched * blend);
                    }
                }
                ctx.putImageData(img, 0, 0);
            }
        }
        for (const quality of [0.92, 0.85]) {
            const outUrl = canvas.toDataURL("image/jpeg", quality);
            if (!outUrl || !outUrl.startsWith("data:image/jpeg;base64,")) continue;
            const base64 = outUrl.slice("data:image/jpeg;base64,".length);
            const bytes = Math.floor(base64.length * 3 / 4) - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);
            if (bytes > 0 && bytes <= maxImageBytes) {
                return { dataUrl: outUrl, scale, width: targetW, height: targetH };
            }
        }
        return null;
    } catch {
        return null;
    } finally {
        if (typeof decoded?.close === "function") decoded.close();
        if (canvas) { canvas.width = 0; canvas.height = 0; }
    }
}

const nativeRoiMaxPixels = 2400000;
const nativeRoiMaxSide = 2000;

function validDimensions(width, height) {
    return [width, height].every(value => Number.isInteger(value) && value >= 450 && value <= 4096);
}

// En fotos sin rectificar no siempre se conocen las dimensiones de la imagen
// enviada. Se leen solamente dentro del navegador, sin alterar sus píxeles.
async function readImageDimensions(dataUrl, decodeImage) {
    let decoded = null;
    try {
        if (typeof decodeImage === "function") decoded = await decodeImage(dataUrl);
        else if (typeof createImageBitmap === "function" && typeof atob === "function") {
            const comma = dataUrl.indexOf(",");
            const mime = dataUrl.slice(5, dataUrl.indexOf(";"));
            const bytes = Uint8Array.from(atob(dataUrl.slice(comma + 1)), c => c.charCodeAt(0));
            decoded = await createImageBitmap(new Blob([bytes], { type: mime }));
        } else if (typeof Image === "function") {
            decoded = new Image();
            decoded.src = dataUrl;
            if (typeof decoded.decode !== "function") return null;
            await decoded.decode();
        }
        const width = decoded?.naturalWidth || decoded?.width;
        const height = decoded?.naturalHeight || decoded?.height;
        return validDimensions(width, height) ? { width, height } : null;
    } catch {
        return null;
    } finally {
        if (typeof decoded?.close === "function") decoded.close();
        else if (typeof Image === "function" && decoded instanceof Image) decoded.src = "";
    }
}

function localWordBounds(word, width, height) {
    const box = word?.bbox;
    if (!box || ![box.x0, box.y0, box.x1, box.y1].every(Number.isFinite) ||
        box.x0 < 0 || box.y0 < 0 || box.x1 > width || box.y1 > height ||
        box.x1 - box.x0 < 5 || box.y1 - box.y0 < 5 ||
        box.y1 - box.y0 > height * .18) return null;
    return box;
}

function boundsUnion(bounds) {
    if (!bounds.length) return null;
    return {
        x0: Math.min(...bounds.map(b => b.x0)), y0: Math.min(...bounds.map(b => b.y0)),
        x1: Math.max(...bounds.map(b => b.x1)), y1: Math.max(...bounds.map(b => b.y1))
    };
}

// Las coordenadas son candidatas para una segunda lectura, no constituyen
// coincidencia de identidad. El contenido nunca sale del worker local.
function geometricTextRows(data, width, height) {
    const lines = [];
    for (const row of wordRows(data)) {
        const words = row.filter(word => typeof word?.text === "string" &&
            word.text.length >= 2 && word.text.length <= 100 &&
            Number.isFinite(word.confidence) && word.confidence >= 0 &&
            localWordBounds(word, width, height));
        if (!words.length) continue;
        const box = boundsUnion(words.map(word => word.bbox));
        const characters = words.reduce((total, word) => total + word.text.replace(/\s/g, "").length, 0);

        const labels = words.filter(word => word.confidence >= 50).map(word => normalizedWordText(word).replace(/[^A-Z0-9]/g, ""));
        const anchor = labels.some(label => documentLabels.has(label) ||
            /^(?:NOMBFE|N0MBRE|NOMBRES|V[I1L]GENC[I1L]A|NAC[I1L]M[I1L]ENT[O0]|C[U0]R[PF])$/.test(label));
        const fields = [
            labels.some(label => /^(?:NOMBRE|NOMBFE|N0MBRE|NOMBRES)$/.test(label)) ? "name" : null,
            labels.some(label => /^C[U0]R[PF]$/.test(label)) ? "curp" : null,
            labels.some(label => /^NAC[I1L]M[I1L]ENT[O0]$/.test(label)) ? "birth" : null,
            labels.some(label => /^V[I1L]GENC[I1L]A$/.test(label)) ? "validity" : null
        ].filter(Boolean);
        const critical = fields.length > 0;
        if (characters < 6 && !anchor) continue;
        const machine = words.some(word => /IDMEX|<{2}/i.test(word.text));
        lines.push({ ...box, characters, anchor, critical, fields, machine,
            lineHeight: Math.max(8, box.y1 - box.y0) });
    }
    return lines;
}

function expandRegion(bounds, width, height, padX, padY) {
    const left = Math.max(0, Math.floor(bounds.x0 - padX));
    const top = Math.max(0, Math.floor(bounds.y0 - padY));
    const right = Math.min(width, Math.ceil(bounds.x1 + padX));
    const bottom = Math.min(height, Math.ceil(bounds.y1 + padY));
    return right - left >= 64 && bottom - top >= 48
        ? { left, top, width: right - left, height: bottom - top } : null;
}

function overlapRatio(a, b) {
    const w = Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left));
    const h = Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));
    return w * h / Math.max(a.width * a.height, b.width * b.height);
}

// Divide bandas grandes en dos ventanas solapadas en su eje largo. En el
// reverso siempre conservamos el ancho del renglón para no partir MRZ.
function nativeRegionWindows(region, side) {
    if (!region) return [];
    const area = region.width * region.height;
    if (area <= nativeRoiMaxPixels &&
        (side === "backImage" || Math.max(region.width, region.height) <= nativeRoiMaxSide)) return [region];
    const vertical = side === "backImage" || region.height >= region.width;
    const length = vertical ? region.height : region.width;
    const cross = vertical ? region.width : region.height;
    const windowLength = Math.min(length, nativeRoiMaxSide, Math.floor(nativeRoiMaxPixels / cross));
    if (windowLength < 64) return [];
    if (windowLength === length) return [region];
    const first = { ...region, ...(vertical ? { height: windowLength } : { width: windowLength }) };
    const last = { ...first, ...(vertical
        ? { top: region.top + length - windowLength }
        : { left: region.left + length - windowLength }) };
    return side === "backImage" ? [last, first] : [first, last];
}

// En una tarjeta grande ya enderezada conservamos el ancho real de la banda
// de máquina. Un reverso puede llegar invertido; después de rotarlo 180° la
// banda superior original queda abajo. Esto orienta píxeles, no corrige texto.
function selectRectifiedMrzRegions(width, height) {
    if (!validDimensions(width, height) || width <= nativeRoiMaxSide ||
        width > 2600 || width / height < 1.45 || width / height > 1.8) return [];
    const bandHeight = Math.min(Math.floor(height * .58), Math.floor(nativeRoiMaxPixels / width));
    const region = { left: 0, top: height - bandHeight, width, height: bandHeight };
    return [
        { region, mrzOnly: true, rotateRadians: 0 },
        { region, mrzOnly: true, rotateRadians: Math.PI }
    ];
}
/** Recupera datos con regiones observadas cuando la foto completa es grande.
 * La región nunca se considera una credencial; únicamente dirige la lectura. */
export function selectDirectedOcrRegions(data, width, height, side, { focusLine2 = false, missingFields = [] } = {}) {
    if (!validDimensions(width, height)) return [];
    const fallback = side === "backImage" ? backRegion(data, width, height, { focusLine2 })
        : side === "frontImage" ? frontRegion(data, width, height) : null;
    if (!fallback) return [];
    // Las imágenes ya recortadas y pequeñas conservan el comportamiento de
    // una sola pasada adicional; evitamos trabajo y memoria extra en móvil.
    if (fallback.width <= nativeRoiMaxSide && fallback.height <= nativeRoiMaxSide &&
        fallback.width * fallback.height <= nativeRoiMaxPixels) return [fallback];

    const candidates = [];
    const lines = geometricTextRows(data, width, height);
    if (side === "frontImage") {
        const anchors = lines.filter(line => line.anchor);
        const critical = lines.filter(line => line.critical);
        const glyph = Math.min(100, Math.max(18, ...(anchors.length ? anchors : lines).map(l => l.lineHeight)));
        // Un campo aún ilegible puede necesitar una ventana propia. El
        // rótulo observado ubica la lectura, no aporta su valor ni permite
        // completar caracteres. Conservamos el renglón y su posible valor
        // debajo, y recuperamos los píxeles nativos a mayor escala.
        const missingAnchors = critical.filter(line => line.fields.some(field => missingFields.includes(field)));
        if (missingAnchors.length > 2) {
            const nearby = lines.filter(line => missingAnchors.some(label =>
                line.y0 <= label.y1 + glyph * 2.8 && line.y1 >= label.y0 - glyph * 1.5));
            const bounds = boundsUnion([...missingAnchors, ...nearby]);
            candidates.push(expandRegion(bounds, width, height, Math.max(width * .06, glyph * 4), glyph * 2));
        }
        if (missingAnchors.length && missingAnchors.length <= 2) {
            for (const label of missingAnchors) {
                const localGlyph = Math.min(85, Math.max(20, label.lineHeight));
                const nameField = label.fields.includes("name");
                const nearby = lines.filter(line =>
                    line.y0 <= label.y1 + localGlyph * (nameField ? 4.5 : 2.2) &&
                    line.y1 >= label.y0 - localGlyph * .8 &&
                    line.x1 >= label.x0 - localGlyph * 4 &&
                    line.x0 <= label.x1 + localGlyph * 12);
                const bounds = boundsUnion([label, ...nearby]);
                candidates.push(expandRegion(bounds, width, height,
                    Math.max(width * .045, localGlyph * 8), localGlyph * 1.6));
            }
        }
        // Anclas de campos de la identidad y los renglones cercanos. No
        // suponemos la posición del documento en la fotografía vertical.
        if (critical.length) {
            const near = lines.filter(line => critical.some(anchor =>
                line.y0 <= anchor.y1 + glyph * 3 && line.y1 >= anchor.y0 - glyph * 2));
            const bounds = boundsUnion([...critical, ...near]);
            candidates.push(expandRegion(bounds, width, height, Math.max(width * .065, glyph * 4), glyph * 2.2));
        }
        if (anchors.length >= 2) {
            const near = lines.filter(line => anchors.some(anchor =>
                line.y0 <= anchor.y1 + glyph * 3 && line.y1 >= anchor.y0 - glyph * 3));
            const bounds = boundsUnion(near.length ? near : anchors);
            candidates.push(expandRegion(bounds, width, height, Math.max(width * .045, glyph * 2.5), glyph * 2.5));
        }
    } else {
        const machineLines = lines.filter(line => line.machine);
        // Si no se reconoció ningún carácter MRZ, todavía pueden existir
        // cajas geométricas de texto largo. Se usan sólo para ubicar la banda.
        const wideLines = lines.filter(line => line.characters >= 12 &&
            line.x1 - line.x0 >= Math.max(220, width * .12) &&
            (line.x1 - line.x0) / line.lineHeight >= 4);
        const seeds = machineLines.length ? machineLines : wideLines
            .sort((a, b) => (b.x1 - b.x0) / b.lineHeight - (a.x1 - a.x0) / a.lineHeight);
        for (const seed of seeds.slice(0, machineLines.length ? 2 : 1)) {
            const glyph = Math.min(95, Math.max(18, seed.lineHeight));
            const nearby = lines.filter(line => line.y0 <= seed.y1 + Math.max(glyph * 7, height * .10) &&
                line.y1 >= seed.y0 - Math.max(glyph * 4, height * .04) &&
                Math.min(line.x1, seed.x1) - Math.max(line.x0, seed.x0) > 0);
            const bounds = boundsUnion([seed, ...nearby]);
            candidates.push(expandRegion(bounds, width, height, Math.max(width * .07, glyph * 3), glyph * 2.5));
        }
    }
    candidates.push(fallback);
    const selected = [];
    for (const candidate of candidates) {
        for (const window of nativeRegionWindows(candidate, side)) {
            if (!selected.some(previous => overlapRatio(previous, window) > .94)) selected.push(window);
            if (selected.length >= 2) return selected;
        }
    }
    return selected;
}

function mergePassEvidence(side, first, second) {
    if (!first || !second) return first || second;
    const union = (a, b) => new Set([...a, ...b]);
    if (side === "frontImage") {
        const names = reconcileNameField(first.nameTokens, second.nameTokens, first.nameAmbiguous, second.nameAmbiguous);
        return {
            curpValues: union(first.curpValues, second.curpValues),
            birthValues: union(first.birthValues, second.birthValues),
            vigenciaValues: union(first.vigenciaValues, second.vigenciaValues),
            vigenciaAmbiguous: first.vigenciaAmbiguous || second.vigenciaAmbiguous,
            nameTokens: first.nameTokens.size >= second.nameTokens.size ? first.nameTokens : second.nameTokens,
            nameAmbiguous: names.conflict || first.nameAmbiguous || second.nameAmbiguous
        };
    }
    return {
        mrzLine1Values: union(first.mrzLine1Values, second.mrzLine1Values),
        mrzLine2Values: union(first.mrzLine2Values, second.mrzLine2Values),
        cicValues: union(first.cicValues, second.cicValues),
        idValues: union(first.idValues, second.idValues)
    };
}

function evaluateDocumentLegibilityDetailed(data, side, { mrzOnly = false } = {}) {
    if (!data || typeof data !== "object") return { outcome: unavailable("engine_unavailable"), evidence: null };
    const rows = wordRows(data);
    const distinct = new Set(), letters = new Set(), labels = new Set(), machineWords = new Set();
    let wordCount = 0, readableWordCount = 0, readableLineCount = 0, readableCharacters = 0;
    let nonLabelWords = 0, confidenceSum = 0, denseLines = 0;

    for (const row of rows) {
        const distinctLineWords = new Set();
        let lineCharacters = 0;
        for (const word of row) {
            const item = fragment(word);
            if (!item) continue;
            wordCount++;
            confidenceSum += item.confidence;
            if (item.confidence < highConfidence) continue;
            readableWordCount++;
            lineCharacters += Math.min(item.value.length, 30);
            if (item.letterWord) distinctLineWords.add(item.value);
            if (distinct.has(item.value)) continue;
            distinct.add(item.value);
            readableCharacters += Math.min(item.value.length, 30);
            if (item.letterWord) letters.add(item.value);
            if (documentLabels.has(item.value)) labels.add(item.value);
            else nonLabelWords++;
            if (item.machineText && item.confidence >= 80) {
                machineWords.add(item.value);
            }
        }
        if (lineCharacters >= 6) readableLineCount++;
        if (distinctLineWords.size >= 3 && lineCharacters >= 15) denseLines++;
    }

    const confidence = wordCount ? Math.round(confidenceSum / wordCount) : 0;
    const readableRatio = wordCount ? Math.round(100 * readableWordCount / wordCount) : 0;
    const legibilityScore = Math.round(
        confidence * 0.55 + Math.min(25, readableWordCount * 1.5) + Math.min(20, readableLineCount * 4)
    );
    const frontAnalysis = side === "frontImage" ? frontCriticalFieldAnalysis(rows) : null;
    const metrics = { confidence, wordCount, readableWordCount, readableLineCount,
        uniqueReadableWords: distinct.size, readableCharacters, readableRatio,
        charactersPerLine: Math.round(readableCharacters / Math.max(1, readableLineCount)),
        wordLikeFragments: letters.size, labelCount: labels.size, machineFragmentCount: machineWords.size, denseLines, legibilityScore,
        ...(frontAnalysis ? frontAnalysis.metrics : {}) };

    // Repetir un logotipo, una etiqueta o ruido con puntuación alta no constituye
    // texto distribuido. Si faltan etiquetas, requerimos más palabras legibles.
    const enoughWithLabels = labels.size >= 2 && distinct.size >= 9 && nonLabelWords >= 4 &&
        letters.size >= 6 && readableCharacters >= 44 && readableLineCount >= 3 && confidence >= 72 && readableRatio >= 60;
    const enoughWithoutLabels = letters.size >= 12 && nonLabelWords >= 8 && readableCharacters >= 64 &&
        readableLineCount >= 3 && confidence >= 84 && readableRatio >= 78;
    const enoughDenseLines = letters.size >= 6 && nonLabelWords >= 4 && readableCharacters >= 36 &&
        denseLines >= 4 && confidence >= 88 && readableRatio >= 80;
    // El reverso puede tener pocas palabras: varias líneas de texto alfanumérico
    // impreso pueden ofrecer señal de legibilidad, no validación de su contenido.
    if (side === "backImage") {
        const backAnalysis = backReadingAnalysis(rows, { mrzOnly });
        const back = backAnalysis.metrics;
        Object.assign(metrics, back);
        metrics.legibilityScore = Math.round(
            back.backConfidence * 0.5 + back.completeLineCount * 35 + back.machineReadableLines * 15 +
            (back.cicLabels && back.idLabels ? 30 : 0)
        );
        const identifiers = back.completeLineCount === 1 && back.machineReadableLines >= 1 ||
            back.cicLabels === 1 && back.idLabels === 1;
        if (identifiers) {
            const reason = back.completeLineCount === 1 && back.mrzSecondLineCount === 0 &&
                !(back.cicLabels === 1 && back.idLabels === 1) ? "partial_mrz" : "legible";
            return { outcome: { status: "readable", reason, ...metrics }, evidence: backAnalysis.evidence };
        }
        // Una banda de máquina observada en varios renglones a muy baja
        // confianza es evidencia local de lectura deficiente. La falta de
        // señal no es un rechazo de identidad: exige revisión explícita.
        if (back.machineLineCount >= 2 && back.backConfidence < 55) {
            return { outcome: { status: "review", reason: "back_low_legibility", ...metrics }, evidence: backAnalysis.evidence };
        }
        if (wordCount) return { outcome: { status: "review", reason: "insufficient_back_text", ...metrics }, evidence: backAnalysis.evidence };
        return {
            outcome: { status: "review", reason: !rows.length && typeof data.text === "string" && data.text.trim() ? "no_confidence" : "no_text", ...metrics },
            evidence: backAnalysis.evidence
        };
    }
    const evidence = frontAnalysis ? frontAnalysis.evidence : null;
    if (enoughWithLabels || enoughWithoutLabels || enoughDenseLines) {
        return { outcome: { status: "readable", reason: "legible", ...metrics }, evidence };
    }
    if (!wordCount) return { outcome: { status: "review", reason: !rows.length && typeof data.text === "string" && data.text.trim()
        ? "no_confidence" : "no_text", ...metrics }, evidence };
    if (wordCount >= 5 && (confidence < 58 || readableRatio < 38)) {
        return { outcome: { status: "review", reason: "low_legibility", ...metrics }, evidence };
    }
    return { outcome: { status: "review", reason: "insufficient_text", ...metrics }, evidence };
}

export function evaluateDocumentLegibility(data, side) {
    return evaluateDocumentLegibilityDetailed(data, side).outcome;
}

/** OCR preliminar después del encuadre en un worker local. La cancelación y el
 * tiempo máximo abarcan también la descarga/inicialización y la terminación es
 * independiente de la resolución de recognize(). No devuelve texto ni errores
 * originales del motor, ni modifica la fotografía. */
export async function assessDocumentLegibility(image, {
    side, signal, isCurrent = () => true, createWorker = createDocumentOcrWorker, timeoutMs = documentOcrBudgetMs, width, height,
    prepareRegion = prepareZoomedOcrRegion, createCanvas, decodeImage
} = {}) {
    if (!isActive(signal, isCurrent)) return unavailable("cancelled");
    let dataUrl = documentImageUrl(image);
    image = null;
    if (!dataUrl) return unavailable("invalid_image");
    const controller = new AbortController(), terminated = new WeakSet();
    let worker = null, finished = false, stopReason = "cancelled", resolveStop;
    const stopped = new Promise(resolve => { resolveStop = resolve; });
    const terminate = target => {
        if (!target || typeof target !== "object" || terminated.has(target)) return;
        terminated.add(target);
        try { Promise.resolve(target.terminate?.()).catch(() => {}); } catch {}
    };
    const interrupt = reason => {
        if (finished || controller.signal.aborted) return;
        stopReason = reason;
        dataUrl = null;
        controller.abort();
        terminate(worker);
        resolveStop(unavailable(reason));
    };
    const onAbort = () => interrupt("cancelled");
    const budget = Number.isFinite(timeoutMs) ? Math.min(documentOcrBudgetMs, Math.max(1, timeoutMs)) : documentOcrBudgetMs;
    signal?.addEventListener("abort", onAbort, { once: true });
    const started = performance.now();
    const deadline = setTimeout(() => interrupt("timeout"), budget);
    const watch = setInterval(() => { if (!isActive(signal, isCurrent)) onAbort(); }, 100);

    try {
        const process = (async () => {
            if (!isActive(signal, isCurrent)) return unavailable("cancelled");
            const opened = await createWorker({ signal: controller.signal });
            if (finished || controller.signal.aborted || !isActive(signal, isCurrent)) {
                terminate(opened);
                return unavailable(controller.signal.aborted ? stopReason : "cancelled");
            }
            worker = opened;
            if (typeof worker?.recognize !== "function") return unavailable("engine_unavailable");
            const result = await worker.recognize(dataUrl, {}, { text: true, blocks: true });
            if (controller.signal.aborted || !isActive(signal, isCurrent)) return unavailable(controller.signal.aborted ? stopReason : "cancelled");
            let wholeEval = evaluateDocumentLegibilityDetailed(result?.data, side);
            let current = wholeEval.outcome;
            const remainingTime = () => budget - (performance.now() - started);
            const missingFront = value => side === "frontImage" &&
                value.labelCount >= 2 && value.criticalFrontFieldCount < 4;
            const partialBack = value => side === "backImage" &&
                value.completeLineCount === 1 && value.mrzSecondLineCount === 0 &&
                !(value.cicLabels === 1 && value.idLabels === 1);
            const needsMore = value => value.reason !== "conflicting_local_passes" &&
                (value.status !== "readable" || missingFront(value) || partialBack(value));
            if (!needsMore(current) || remainingTime() <= 1300) return current;
            if (!validDimensions(width, height) && remainingTime() > 1600) {
                const dimensions = await readImageDimensions(dataUrl, decodeImage);
                if (dimensions) ({ width, height } = dimensions);
            }
            if (controller.signal.aborted || !isActive(signal, isCurrent)) return unavailable(controller.signal.aborted ? stopReason : "cancelled");
            const missingFields = side === "frontImage" ? [
                current.nombreSignalCount === 0 ? "name" : null,
                current.curpSignalCount === 0 ? "curp" : null,
                current.nacimientoSignalCount === 0 ? "birth" : null,
                current.vigenciaLabelYearCount === 0 ? "validity" : null
            ].filter(Boolean) : [];
            const mrzPlans = side === "backImage" && current.completeLineCount === 0
                ? selectRectifiedMrzRegions(width, height) : [];
            const plans = mrzPlans.length ? mrzPlans :
                selectDirectedOcrRegions(result?.data, width, height, side, {
                    focusLine2: partialBack(current), missingFields
                }).map(region => ({ region }));
            let evidence = wholeEval.evidence;
            let attempts = 0;
            let largestScale = 0;
            try {
                for (const { region, mrzOnly, rotateRadians } of plans) {
                    // Como máximo dos rescates sobre fotos grandes, con el
                    // mismo motor y el mismo plazo. Nunca repetir por red.
                    if (remainingTime() <= (attempts ? 2000 : 1300) || !needsMore(current)) break;
                    let preparedRegion = null;
                    try {
                        // Una banda MRZ nativa puede ocupar >2000px de ancho
                        // sin superar 2.4MP. Leerla directamente evita reducir
                        // o cortar sus caracteres y evita otro canvas grande.
                        const nativeWide = Math.max(region.width, region.height) > nativeRoiMaxSide &&
                            region.width * region.height <= nativeRoiMaxPixels;
                        if (!nativeWide && typeof prepareRegion === "function") {
                            preparedRegion = await prepareRegion(dataUrl, region, {
                                ...(createCanvas ? { createCanvas } : {}),
                                ...(decodeImage ? { decodeImage } : {})
                            });
                        }
                        if (controller.signal.aborted || !isActive(signal, isCurrent)) return unavailable(controller.signal.aborted ? stopReason : "cancelled");
                        const useZoomed = Boolean(preparedRegion?.dataUrl);
                        const directedOptions = useZoomed ? {} : { rectangle: region };
                        if (mrzOnly) {
                            // PSM 6 conserva los renglones de una sola banda;
                            // el motor limita su búsqueda al alfabeto impreso.
                            // No se sustituyen letras ni se generan dígitos.
                            // Si la primera banda ya confirmó IDMEX, conserva
                            // su orientación e intenta otra segmentación para
                            // recuperar la segunda línea, no la banda opuesta.
                            const continueOrientation = rotateRadians && current.completeLineCount === 1;
                            directedOptions.tessedit_pageseg_mode = continueOrientation ? "4" : "6";
                            directedOptions.tessedit_char_whitelist = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<";
                            if (rotateRadians && !continueOrientation) directedOptions.rotateRadians = rotateRadians;
                        }
                        // PSM de renglón único sólo para una región frontal
                        // horizontal estrecha. Una banda con varias líneas
                        // conserva la segmentación automática del motor.
                        if (side === "frontImage" && Math.max(width, height) > 2400 &&
                            region.width / region.height > 5 && region.height < height * .045) {
                            directedOptions.tessedit_pageseg_mode = "7";
                        }
                        const part = await worker.recognize(
                            useZoomed ? preparedRegion.dataUrl : dataUrl,
                            directedOptions,
                            { text: true, blocks: true }
                        );
                        if (controller.signal.aborted || !isActive(signal, isCurrent)) return unavailable(controller.signal.aborted ? stopReason : "cancelled");
                        attempts++;
                        largestScale = Math.max(largestScale, useZoomed ? preparedRegion.scale : 1);
                        const directedEval = evaluateDocumentLegibilityDetailed(part?.data, side, { mrzOnly });
                        const directed = directedEval.outcome;
                        const meta = { secondPassUsed: 1, secondPassScale: largestScale,
                            ...(attempts > 1 ? { directedPassCount: attempts } : {}) };
                        if (side === "frontImage" && evidence && directedEval.evidence) {
                            current = mergeFrontPassResults(current, directed, evidence, directedEval.evidence, meta);
                        } else if (side === "backImage" && evidence && directedEval.evidence) {
                            current = mergeBackPassResults(current, directed, evidence, directedEval.evidence, meta);
                        } else {
                            const best = current.status === "readable" ? current : directed.status === "readable" ? directed :
                                directed.legibilityScore > current.legibilityScore ? directed : current;
                            current = { ...best, ...meta };
                        }
                        evidence = mergePassEvidence(side, evidence, directedEval.evidence);
                        directedEval.evidence = null;
                    } catch {
                        if (controller.signal.aborted) return unavailable(stopReason);
                        // La primera evaluación válida permanece disponible.
                        break;
                    } finally {
                        if (preparedRegion) preparedRegion.dataUrl = null;
                    }
                }
                return current;
            } finally {
                evidence = null;
                wholeEval = null;
            }
        })().catch(() => unavailable(controller.signal.aborted ? stopReason : "engine_unavailable"));
        return await Promise.race([process, stopped]);
    } finally {
        finished = true;
        dataUrl = null;
        clearTimeout(deadline);
        clearInterval(watch);
        signal?.removeEventListener("abort", onAbort);
        // No esperar indefinidamente una promesa de terminación de un worker
        // defectuoso; la señal interna también cancela aperturas pendientes.
        controller.abort();
        terminate(worker);
        worker = null;
    }
}
