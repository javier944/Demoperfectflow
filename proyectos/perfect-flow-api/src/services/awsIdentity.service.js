import { TextractClient, DetectDocumentTextCommand } from "@aws-sdk/client-textract";
import { STSClient, AssumeRoleCommand } from "@aws-sdk/client-sts";
import {
    RekognitionClient,
    CreateFaceLivenessSessionCommand,
    GetFaceLivenessSessionResultsCommand,
    CompareFacesCommand
} from "@aws-sdk/client-rekognition";
import {
    AWS_FACE_LIVENESS_REGIONS,
    getIdentityProviderConfiguration
} from "../utils/identityProviderConfiguration.js";
import { confirmedConnectionNotSent } from "../utils/bankProviderPolicy.js";

const DEFAULT_LIVENESS_CONFIDENCE = 80;
const DEFAULT_FACE_SIMILARITY = 90;

const awsError = (status, code, message, extra = {}) =>
    Object.assign(new Error(message), { status, code, ...extra });

/** Comprueba configuración local antes de instanciar clientes AWS; no realiza llamadas remotas. */
export const assertAwsIdentityConfigured = (env = process.env) => {
    const config = getIdentityProviderConfiguration(env);
    if (!config.awsEnabled) {
        throw awsError(503, "AWS_IDENTITY_DISABLED", "Amazon AWS está deshabilitado en el entorno.", { requestNotSentConfirmed: true });
    }
    if (!config.awsLivenessRegionSupported) {
        throw awsError(
            503,
            "AWS_LIVENESS_REGION_UNSUPPORTED",
            `Amazon Rekognition Face Liveness no está disponible en ${config.awsLivenessRegion || config.awsRegion}. La región de captura debe estar disponible y autorizada.`,
            { requestNotSentConfirmed: true }
        );
    }
    if (!config.awsCredentialsConfigured) {
        throw awsError(503, "AWS_NOT_CONFIGURED", "Faltan credenciales de Amazon AWS en el entorno.", { requestNotSentConfirmed: true });
    }
    if (!config.awsStreamRoleConfigured) {
        throw awsError(503, "AWS_STREAM_ROLE_NOT_CONFIGURED", "Falta AWS_LIVENESS_STREAM_ROLE_ARN en el entorno.", { requestNotSentConfirmed: true });
    }
    return config;
};

const backendCredentials = env => env.AWS_ACCESS_KEY_ID?.trim() && env.AWS_SECRET_ACCESS_KEY?.trim()
        ? {
            accessKeyId: env.AWS_ACCESS_KEY_ID.trim(),
            secretAccessKey: env.AWS_SECRET_ACCESS_KEY.trim(),
            ...(env.AWS_SESSION_TOKEN?.trim() ? { sessionToken: env.AWS_SESSION_TOKEN.trim() } : {})
        }
        : undefined;

const createClients = (env = process.env, livenessRegion) => {
    const config = assertAwsIdentityConfigured(env);
    const credentials = backendCredentials(env);
    const baseOptions = { ...(credentials ? { credentials } : {}), maxAttempts: 1 };
    return {
        config,
        textractClient: new TextractClient({ region: config.awsRegion, ...baseOptions }),
        rekognitionClient: new RekognitionClient({ region: config.awsRegion, ...baseOptions }),
        livenessClient: new RekognitionClient({ region: livenessRegion || config.awsLivenessRegion, ...baseOptions })
    };
};

/** Conserva la geometría devuelta por Textract para ordenar la sección de nombre. */
export const textractLineBlocks = response =>
    (response?.Blocks || []).filter(block => block?.BlockType === "LINE" &&
        typeof block.Text === "string" && block.Text.trim())
        .map(block => ({ Text: block.Text.trim(), Geometry: block.Geometry, Confidence: block.Confidence }));

const cleanUpper = value =>
    typeof value === "string" ? value.trim().replace(/\s+/g, " ").normalize("NFC").toLocaleUpperCase("es-MX") : "";

const CURP_ALPHABET = "0123456789ABCDEFGHIJKLMNÑOPQRSTUVWXYZ";
const CURP_STATES = new Set(
    "AS BC BS CC CL CM CS CH DF DG GT GR HG JC MC MN MS NT NL OC PL QT QR SP SL SR TC TS TL VZ YN ZS NE".split(" ")
);
const CURP_PARTICLES = new Set([
    "DA", "DAS", "DE", "DEL", "DER", "DI", "DIE", "DD",
    "EL", "LA", "LOS", "LAS", "LE", "LES", "MAC", "MC", "VAN", "VON", "Y"
]);
const CURP_COMMON_NAMES = new Set(["MARIA", "MA", "JOSE", "J"]);

const stripAccentsUpper = value =>
    cleanUpper(value)
        .replace(/Ñ/g, "\u0000")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/\u0000/g, "Ñ");

/** Verifica estructura oficial RENAPO, entidad federativa, fecha calendario y dígito verificador módulo 10. */
export const isValidCurpCheckDigit = raw => {
    const clave = stripAccentsUpper(raw).replace(/\s+/g, "");
    if (!/^[A-Z][AEIOUX][A-Z]{2}\d{6}[HMX][A-Z]{2}[B-DF-HJ-NP-TV-Z]{3}[A-Z0-9]\d$/.test(clave)) return false;
    if (!CURP_STATES.has(clave.slice(11, 13))) return false;
    const century = /\d/.test(clave[16]) ? 1900 : 2000;
    const year = century + Number(clave.slice(4, 6));
    const month = Number(clave.slice(6, 8));
    const day = Number(clave.slice(8, 10));
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getTime() > Date.now() || date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) {
        return false;
    }
    let sum = 0;
    for (let i = 0; i < 17; i++) {
        const idx = CURP_ALPHABET.indexOf(clave[i]);
        if (idx < 0) return false;
        sum += idx * (18 - i);
    }
    return (10 - (sum % 10)) % 10 === Number(clave[17]);
};

const curpInitialOf = (text, { isGivenName = false } = {}) => {
    const words = stripAccentsUpper(text).replace(/[^A-ZÑ\s]/g, " ").trim().split(/\s+/).filter(Boolean);
    if (!words.length) return "";
    let list = words;
    if (isGivenName && list.length > 1 && CURP_COMMON_NAMES.has(list[0])) list = list.slice(1);
    const significant = list.find(word => !CURP_PARTICLES.has(word)) || list[0];
    return significant ? (significant[0] === "Ñ" ? "X" : significant[0]) : "";
};

const endsWithParticle = text => {
    const words = stripAccentsUpper(text).replace(/[^A-ZÑ\s]/g, " ").trim().split(/\s+/).filter(Boolean);
    return words.length > 0 && CURP_PARTICLES.has(words[words.length - 1]);
};

const scoreNameSplitWithCurp = ({ primer_apellido, segundo_apellido, nombres }, curp) => {
    const clave = stripAccentsUpper(curp).replace(/\s+/g, "");
    let points = 0;
    if (endsWithParticle(primer_apellido)) points -= 4;
    if (endsWithParticle(segundo_apellido)) points -= 4;
    if (clave.length !== 18) return points;
    if (primer_apellido && curpInitialOf(primer_apellido) === clave[0]) points += 3;
    if (segundo_apellido) {
        if (curpInitialOf(segundo_apellido) === clave[2]) points += 3;
    } else if (clave[2] === "X") {
        points += 2;
    }
    if (nombres && curpInitialOf(nombres, { isGivenName: true }) === clave[3]) points += 3;
    return points;
};

const nameLabel = /^(?:N[O0]MB[RF][EF3](?:S|\s*\(S\))?)(?:\s+(?:COMPLETO(?:S)?|DEL TITULAR))?(?:\s*[:.\-–]\s*|\s+|$)(.*)$/u;
const nameBoundary = /^(?:INSTITUTO NACIONAL|CREDENCIAL PARA VOTAR|M[EÉ]XICO|DOMICILIO|CLAVE|CURP|A[ÑN]O|FECHA|SEXO|VIGENCIA|SECCI[OÓ]N|ESTADO|MUNICIPIO|LOCALIDAD|EMISI[OÓ]N|FIRMA|NACIONALIDAD)\b/u;
const stripInlineSexo = value => typeof value === "string" ? value.replace(/\s+\bSEX[O0]\b(?:\s*[:.\-]?\s*[HMX])?.*$/u, "").trim() : "";
export const isValidIneNameValue = value => /^[A-ZÁÉÍÓÚÜÑ]{2,}(?:[ '\u2019-][A-ZÁÉÍÓÚÜÑ]+)*$/u.test(value) &&
    !nameBoundary.test(value) && !nameLabel.test(value) &&
    !/(?:^|\s)(?:DOMICILIO|CURP|SEXO|VIGENCIA|FECHA DE NACIMIENTO|CLAVE DE ELECTOR)(?:\s|$)/u.test(value);
const nameValue = isValidIneNameValue;

const boxOf = raw => {
    const box = raw?.Geometry?.BoundingBox;
    if (!box || ![box.Left, box.Top, box.Width, box.Height].every(Number.isFinite) ||
        box.Left < 0 || box.Top < 0 || box.Width <= 0 || box.Height <= 0 ||
        box.Left + box.Width > 1.01 || box.Top + box.Height > 1.01) return null;
    return box;
};
const confidenceOf = raw => {
    const value = raw?.Confidence;
    if (value === undefined || value === null) return null;
    return Number.isFinite(value) && value >= 0 && value <= 100 ? value : 0;
};
const enoughNameConfidence = row => row.confidence === null || row.confidence >= 80;
const lineRows = rawLines => (Array.isArray(rawLines) ? rawLines : []).map(raw => ({
    text: cleanUpper(typeof raw === "string" ? raw : raw?.Text),
    box: typeof raw === "object" ? boxOf(raw) : null,
    confidence: confidenceOf(raw), geometryProvided: Boolean(raw?.Geometry?.BoundingBox), textOnly: typeof raw === "string"
})).filter(row => row.text);

const emptyName = () => ({ nombres: "", primer_apellido: "", segundo_apellido: "" });

/** No se adivinan apellidos por tokens ni se usan datos del perfil para reconstruir el OCR. */
function readIneName(rows, curp = "") {
    const anchors = rows.filter(row => nameLabel.test(row.text));
    if (anchors.length !== 1) return emptyName();
    const anchor = anchors[0];
    const inline = stripInlineSexo(nameLabel.exec(anchor.text)[1].trim());
    if (!enoughNameConfidence(anchor) || inline && !nameValue(inline)) return emptyName();

    let section;
    if (rows.some(row => row.box || row.geometryProvided)) {
        // Con geometría, sólo el bloque vertical y alineado con NOMBRE. Una lectura parcial
        // no permite incorporar texto de la otra columna o anticipar un nombre por tokens.
        if (!anchor.box || rows.some(row => !row.box && (row.geometryProvided || nameValue(stripInlineSexo(row.text))))) return emptyName();
        const top = anchor.box.Top;
        const height = anchor.box.Height;
        const aligned = row => Math.abs(row.box.Left - anchor.box.Left) <= Math.max(0.03, height * 1.6);
        const limit = Math.min(1, top + Math.max(0.14, Math.min(0.28, height * 9)));
        const column = rows.filter(row => row !== anchor && row.box && aligned(row) &&
            row.box.Top > top + height * 0.5 && row.box.Top < limit)
            .sort((a, b) => a.box.Top - b.box.Top);
        section = [];
        let previous = anchor;
        for (const row of column) {
            if (nameBoundary.test(row.text)) break;
            const gap = row.box.Top - previous.box.Top - previous.box.Height;
            // Líneas superpuestas o demasiado alejadas no identifican inequívocamente el nombre.
            if (row.box.Top < previous.box.Top + previous.box.Height * 0.5 ||
                gap > Math.max(0.035, previous.box.Height * 2, row.box.Height * 2) || !enoughNameConfidence(row)) return emptyName();
            section.push(stripInlineSexo(row.text));
            previous = row;
        }
    } else {
        // Fixtures o proveedores sin coordenadas: limitarse al orden explícito del documento.
        section = [];
        for (const row of rows.slice(rows.indexOf(anchor) + 1)) {
            if (nameBoundary.test(row.text)) break;
            if (!enoughNameConfidence(row)) return emptyName();
            section.push(stripInlineSexo(row.text));
            if (section.length > 5) return emptyName();
        }
    }
    const names = [...(inline ? [inline] : []), ...section];
    // Dos líneas soportan una credencial con un apellido. Una sola línea de nombre
    // completo es ambigua y no se reparte en apellidos inferidos.
    if (names.length < 2 || names.length > 5 || names.some(value => !nameValue(value))) return emptyName();
    if (names.length === 2) {
        return { nombres: names[1], primer_apellido: names[0], segundo_apellido: "" };
    }
    if (names.length === 3) {
        return { nombres: names[2], primer_apellido: names[0], segundo_apellido: names[1] };
    }
    // Cuatro o cinco líneas: apellidos compuestos (ej. DE LA CRUZ) o nombres multilínea.
    // Desempatar únicamente entre particiones de líneas observadas mediante iniciales RENAPO de la CURP.
    const candidates = [
        { primer_apellido: names[0], segundo_apellido: names[1], nombres: names.slice(2).join(" ") },
        { primer_apellido: `${names[0]} ${names[1]}`, segundo_apellido: names[2], nombres: names.slice(3).join(" ") },
        { primer_apellido: names[0], segundo_apellido: `${names[1]} ${names[2]}`, nombres: names.slice(3).join(" ") }
    ];
    let best = candidates[0];
    let bestScore = scoreNameSplitWithCurp(best, curp);
    for (const candidate of candidates.slice(1)) {
        const score = scoreNameSplitWithCurp(candidate, curp);
        if (score > bestScore) {
            best = candidate;
            bestScore = score;
        }
    }
    return best;
}

const isoDate = (year, month, day) => {
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return "";
    return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
};

export const birthDateFromCurp = curp => {
    if (!/^[A-Z]{4}(\d{2})(\d{2})(\d{2})[HMX][A-Z]{5}[A-Z0-9]\d$/.test(curp || "")) return "";
    const yy = Number(curp.slice(4, 6));
    const mm = Number(curp.slice(6, 8));
    const dd = Number(curp.slice(8, 10));
    const century = /[A-Z]/.test(curp[16]) ? 2000 : 1900;
    return isoDate(century + yy, mm, dd);
};

/** Extrae únicamente un año, una fecha completa válida o el final de un rango explícito. */
export const parseIneExpiryValue = value => {
    const text = String(value ?? "").normalize("NFKC").toUpperCase()
        .replace(/[\u2010-\u2015\u2212]/g, "-").replace(/\s+/g, " ").trim();
    if (/^(?:19|20)\d{2}$/.test(text)) return text;
    const range = /^((?:19|20)\d{2})\s*(?:-|\/|A|AL)\s*((?:19|20)\d{2})$/u.exec(text);
    if (range) {
        const from = Number(range[1]), to = Number(range[2]);
        return to > from && to - from <= 20 ? range[2] : "";
    }
    const dmy = /^(\d{1,2})\s*[./-]\s*(\d{1,2})\s*[./-]\s*((?:19|20)\d{2})$/.exec(text);
    if (dmy) return isoDate(Number(dmy[3]), Number(dmy[2]), Number(dmy[1])) ? dmy[3] : "";
    const ymd = /^((?:19|20)\d{2})\s*[./-]\s*(\d{1,2})\s*[./-]\s*(\d{1,2})$/.exec(text);
    if (ymd) return isoDate(Number(ymd[1]), Number(ymd[2]), Number(ymd[3])) ? ymd[1] : "";
    return "";
};

// Sólo confusiones tipográficas del rótulo; nunca se sustituyen caracteres de los años observados.
const ineExpiryLabel = /\bV\s*[I1LÍ]\s*G\s*[E3]\s*N\s*C\s*[I1LÍ]\s*[A4]\b/u;
const expiryValueText = text => text.replace(/^[\s:.,-]+/, "").trim();
const fieldAnchor = row => ineExpiryLabel.test(row.text) || nameBoundary.test(row.text) ||
    /\b(?:EXPEDICI[OÓ]N|REGISTRO|EMISI[OÓ]N|NACIMIENTO)\b/u.test(row.text);
const isExpiryNumericText = text => /^[\d\s./\-\u2010-\u2015\u2212]+$/u.test(text);
const valueDistance = (label, value) => {
    const a = label.box, b = value.box;
    if (!a || !b) return Infinity;
    const scale = Math.max(a.Height, b.Height);
    const verticalOverlap = Math.abs((a.Top + a.Height / 2) - (b.Top + b.Height / 2)) <= scale * 0.8;
    const rightGap = b.Left - (a.Left + a.Width);
    if (verticalOverlap && rightGap >= -scale * 0.35 && rightGap <= Math.max(0.06, scale * 4)) {
        return Math.max(0, rightGap) + Math.abs(a.Top - b.Top);
    }
    const belowGap = b.Top - (a.Top + a.Height);
    if (belowGap >= -scale * 0.2 && belowGap <= Math.max(0.035, scale * 2.6) &&
        Math.abs(a.Left - b.Left) <= Math.max(0.028, scale * 1.6)) {
        return Math.max(0, belowGap) + Math.abs(a.Left - b.Left);
    }
    return Infinity;
};

const readIneExpiry = rows => {
    const anchors = rows.filter(row => ineExpiryLabel.test(row.text));
    const candidates = new Set();
    let ambiguous = false;
    for (const anchor of anchors) {
        if (!enoughNameConfidence(anchor)) continue;
        const label = ineExpiryLabel.exec(anchor.text);
        const suffix = expiryValueText(anchor.text.slice(label.index + label[0].length));
        if (suffix) {
            const value = parseIneExpiryValue(suffix);
            if (value) candidates.add(value);
            else if (/[0-9]/.test(suffix)) ambiguous = true;
            continue;
        }
        if (anchor.box) {
            // Asociar un valor numérico cercano sólo si no pertenece a otro rótulo.
            const nearby = rows.filter(row => row !== anchor && row.box && isExpiryNumericText(row.text))
                .map(row => ({ row, distance: valueDistance(anchor, row), value: parseIneExpiryValue(row.text) }))
                .filter(({ row, distance, value }) => value && Number.isFinite(distance) &&
                    !rows.some(other => other !== anchor && other !== row && other.box && fieldAnchor(other) &&
                        !ineExpiryLabel.test(other.text) && valueDistance(other, row) <= distance));
            const distinct = new Set(nearby.filter(({ row }) => enoughNameConfidence(row)).map(({ value }) => value));
            if (distinct.size > 1) ambiguous = true;
            else if (distinct.size === 1) candidates.add([...distinct][0]);
        } else if (!anchor.geometryProvided) {
            // Sin geometría, sólo las líneas numéricas inmediatamente contiguas al rótulo.
            const index = rows.indexOf(anchor);
            const following = [];
            for (const row of rows.slice(index + 1, index + 4)) {
                if (fieldAnchor(row) || !isExpiryNumericText(row.text) || !enoughNameConfidence(row)) break;
                following.push(row.text);
            }
            if (following.length) {
                const joined = parseIneExpiryValue(following.join(" "));
                if (joined) candidates.add(joined);
                else if (following.length === 1) {
                    const value = parseIneExpiryValue(following[0]);
                    if (value) candidates.add(value);
                } else ambiguous = true;
            }
        }
    }
    if (ambiguous || candidates.size > 1) return { vigencia: "", vigencia_ambigua: true };
    return { vigencia: candidates.size === 1 ? [...candidates][0] : "" };
};
/** Interpreta líneas OCR del frente de una credencial INE mexicana. */
export const parseIneFrontLines = rawLines => {
    const rows = lineRows(rawLines);
    const currentYear = new Date().getUTCFullYear();

    // CURP: exigir confianza suficiente cuando el proveedor la informa y rechazar duplicados contradictorios.
    const curpFound = new Set();
    let curpUntrusted = false;
    for (const row of rows) {
        const matches = [...row.text.matchAll(/\b([A-Z]{4}\d{6}[HMX][A-Z]{5}[A-Z0-9]\d)\b/g)];
        if (!matches.length) continue;
        if (!enoughNameConfidence(row)) {
            curpUntrusted = true;
            continue;
        }
        for (const match of matches) curpFound.add(match[1]);
    }
    const rawCandidateCurp = !curpUntrusted && curpFound.size === 1 ? [...curpFound][0] : "";
    const curp = rawCandidateCurp && isValidCurpCheckDigit(rawCandidateCurp) ? rawCandidateCurp : "";

    // Fecha de nacimiento: priorizar ancla explícita e ignorar fechas de vigencia/emisión o años futuros.
    const expiryOrIssueLine = text => ineExpiryLabel.test(text) || /\b(?:EXPEDICI[OÓ]N|EMISI[OÓ]N|REGISTRO)\b/u.test(text);
    const birthLabelLine = text => /\b(?:FECHA\s+DE\s+NACIMIENTO|NACIMIENTO)\b/u.test(text);
    const parseBirthCandidate = text => {
        const match = /\b(\d{2})\s*[/.\-]\s*(\d{2})\s*[/.\-]\s*(\d{4})\b/.exec(text);
        if (!match) return { found: false, iso: "" };
        const year = Number(match[3]);
        if (year < 1900 || year > currentYear) return { found: true, iso: "", outOfRange: true };
        return { found: true, iso: isoDate(year, Number(match[2]), Number(match[1])) };
    };
    let fechaNacimiento = "";
    let explicitBirthObserved = false;
    const birthLabelIdx = rows.findIndex(row => birthLabelLine(row.text));
    if (birthLabelIdx >= 0) {
        for (let i = birthLabelIdx; i < Math.min(rows.length, birthLabelIdx + 3); i++) {
            if (i > birthLabelIdx && expiryOrIssueLine(rows[i].text)) break;
            const candidate = parseBirthCandidate(rows[i].text);
            if (!candidate.found) continue;
            explicitBirthObserved = true;
            if (enoughNameConfidence(rows[i]) && candidate.iso) fechaNacimiento = candidate.iso;
            break;
        }
    }
    if (!explicitBirthObserved) {
        for (const row of rows) {
            if (expiryOrIssueLine(row.text)) continue;
            const candidate = parseBirthCandidate(row.text);
            if (!candidate.found) continue;
            // Si la fecha es claramente futura (> año actual) sin etiqueta de nacimiento, corresponde a vigencia.
            if (candidate.outOfRange) continue;
            explicitBirthObserved = true;
            if (enoughNameConfidence(row) && candidate.iso) fechaNacimiento = candidate.iso;
            break;
        }
    }
    if (!explicitBirthObserved && curp) {
        fechaNacimiento = birthDateFromCurp(curp);
    }

    const expiry = readIneExpiry(rows);

    const name = readIneName(rows, curp);

    let domicilio = "";
    const addressIdx = rows.findIndex(row => /^DOMICILIO\b/.test(row.text));
    if (addressIdx >= 0 && enoughNameConfidence(rows[addressIdx])) {
        const addressParts = [];
        for (let i = addressIdx + 1; i < Math.min(rows.length, addressIdx + 5); i++) {
            if (/^(CLAVE|CURP|AÑO|FECHA|SECCI|VIGENCIA)/.test(rows[i].text)) break;
            if (!enoughNameConfidence(rows[i])) continue;
            addressParts.push(rows[i].text);
        }
        domicilio = addressParts.join(" ").slice(0, 500);
    }

    return {
        ...name,
        fecha_nacimiento: fechaNacimiento,
        curp,
        ...expiry,
        domicilio: domicilio || null
    };
};

const backLineText = row => row.text.replace(/\s+/g, "");
const trustedBackLine = row => (row.textOnly || row.confidence !== null) && enoughNameConfidence(row) &&
    (!row.geometryProvided || Boolean(row.box));
const mrzAnchor = text => text.startsWith("IDMEX") || /^(?:ID|IDM|IDME)$/.test(text);

// La lectura mecánica del INE separa el CIC y su carácter de control del OCR.
// El OCR de 13 dígitos incluye la sección; el identificador ciudadano son sus
// nueve dígitos finales, no los iniciales. No se convierte a Number ni se
// rellenan caracteres ausentes: los ceros iniciales son significativos.
const ineCitizenIdFromOcr = ocr => /^\d{13}$/.test(ocr || "") ? ocr.slice(-9) : null;
export const ineCitizenIdFromOptional = value => {
    const text = cleanUpper(value).replace(/\s+/g, "");
    const full = /^<<(\d{13})$/.exec(text);
    if (full) return ineCitizenIdFromOcr(full[1]);
    // Algunos resultados ya contienen únicamente el identificador y relleno.
    return /^<<(\d{9})<{0,4}$/.exec(text)?.[1] || null;
};

// Comprobación de consistencia del carácter impreso según Doc 9303 (ICAO).
// No acredita la autenticidad de la credencial ni una consulta oficial.
const mrzControlMatches = (value, character) =>
    /^[A-Z0-9<]+$/.test(value) && /^\d$/.test(character) &&
    [...value].reduce((sum, digit, i) => sum + (digit === "<" ? 0 :
        /^[A-Z]$/.test(digit) ? digit.charCodeAt(0) - 55 : Number(digit)) * [7, 3, 1][i % 3], 0) % 10 === Number(character);

/** Sólo une fragmentos de una misma línea física que Textract pudo separar. */
function adjacentBackFragment(row, other) {
    if (!row.box || !other.box) return false;
    const a = row.box;
    const b = other.box;
    const verticalOverlap = Math.min(a.Top + a.Height, b.Top + b.Height) - Math.max(a.Top, b.Top);
    const aPitch = a.Width / backLineText(row).length;
    const bPitch = b.Width / backLineText(other).length;
    const pitch = Math.max(aPitch, bPitch);
    const gap = b.Left - a.Left - a.Width;
    return b.Left > a.Left && verticalOverlap >= Math.max(a.Height, b.Height) * 0.65 &&
        Math.max(a.Height, b.Height) <= Math.min(a.Height, b.Height) * 1.5 &&
        pitch <= Math.min(aPitch, bPitch) * 1.6 &&
        gap >= -pitch * 0.25 && gap <= pitch * 1.5;
}

function completeBackLine(anchor, rows) {
    let text = backLineText(anchor);
    let last = anchor;
    const trusted = trustedBackLine(anchor);
    const used = new Set([anchor]);
    // Una línea MRZ TD1 tiene 30 caracteres. La geometría y confianza son
    // necesarias para unir bloques; el orden de respuesta del SDK no basta.
    while (text.length < 30 && last.box && used.size < 4) {
        const adjacent = rows.filter(row => !used.has(row) && adjacentBackFragment(last, row));
        if (!adjacent.length) break;
        if (adjacent.length !== 1) return { text, anchor, trusted: false };
        const next = adjacent[0];
        const addition = backLineText(next);
        if (!/^[A-Z0-9<]+$/.test(addition) || text.length + addition.length > 30 ||
            !trustedBackLine(next) || next.confidence === null || last.confidence === null) {
            return { text, anchor, trusted: false };
        }
        used.add(next);
        last = next;
        text += addition;
    }
    return { text, anchor, trusted };
}

const backLabel = /^(CIC|ID\s*CIUDADANO|IDENTIFICADOR(?:\s+(?:DEL\s+)?CIUDADANO)?)[\s:]*(\d{9})$/;
const backField = label => label === "CIC" ? "cic" : "id_ciudadano";

const backConsistency = (reason, birthDateYYMMDD = null) => ({ birthDateYYMMDD, reason });
function readIneBackBirth(rows, firstLines) {
    if (!firstLines.length) return backConsistency("MRZ_FIRST_LINE_UNAVAILABLE");
    if (new Set(firstLines.map(row => row.text)).size !== 1) return backConsistency("MRZ_AMBIGUOUS");
    const first = firstLines[0];
    const anchor = first.anchor;
    const secondLine = /^((?:\d{2}){3})(\d)[MF<]((?:\d{2}){3})(\d)MEX([A-Z0-9<]{11})(\d)$/;
    const nearby = row => {
        if (!anchor.box) return !row.box; // Lectura completa sin geometría, nunca se reconstruye por orden.
        if (!row.box) return false;
        const a = anchor.box, b = row.box;
        const gap = b.Top - (a.Top + a.Height);
        return Math.abs(a.Left - b.Left) <= Math.max(0.012, a.Width / backLineText(anchor).length * 1.5) &&
            gap >= -a.Height * 0.25 && gap <= a.Height * 1.5 &&
            Math.max(a.Height, b.Height) <= Math.min(a.Height, b.Height) * 1.5;
    };
    const second = rows.filter(row => /^\d/.test(backLineText(row)) && nearby(row))
        .map(row => completeBackLine(row, rows))
        .filter(row => secondLine.test(row.text));
    if (!second.length) return backConsistency("MRZ_SECOND_LINE_UNAVAILABLE");
    if (second.some(row => !row.trusted) || new Set(second.map(row => row.text)).size !== 1) {
        return backConsistency("MRZ_SECOND_LINE_UNTRUSTED");
    }
    const text = second[0].text;
    const match = secondLine.exec(text);
    const [, birth, birthControl, expiry, expiryControl, , composite] = match;
    const validCalendar = date => Boolean(isoDate(2000 + Number(date.slice(0, 2)), Number(date.slice(2, 4)), Number(date.slice(4, 6))));
    const compositeValue = first.text.slice(5) + text.slice(0, 7) + text.slice(8, 15) + text.slice(18, 29);
    if (!validCalendar(birth) || !validCalendar(expiry) || !mrzControlMatches(birth, birthControl) ||
        !mrzControlMatches(expiry, expiryControl) || !mrzControlMatches(compositeValue, composite)) {
        return backConsistency("MRZ_SECOND_LINE_INCONSISTENT");
    }
    // Se conserva sólo el segmento observado (YYMMDD), sin inferir el siglo.
    return backConsistency("MRZ_SECOND_LINE_OBSERVED", birth);
}

/** Interpreta el reverso (lectura, no autenticidad). No inventa dígitos ni mezcla líneas. */
export const parseIneBackLinesDetailed = rawLines => {
    const rows = lineRows(rawLines);
    const candidates = rows.filter(row => mrzAnchor(backLineText(row))).map(row => completeBackLine(row, rows));
    const mrzDetected = candidates.some(row => row.text.startsWith("IDMEX"));
    const empty = { fields: { cic: null, id_ciudadano: null, mrzDetected }, consistency: backConsistency("MRZ_FIRST_LINE_UNTRUSTED") };
    const found = { cic: new Set(), id_ciudadano: new Set() };
    const remember = (field, value) => { if (value) found[field].add(value); };
    const complete = [];

    for (const row of candidates.filter(row => row.text.startsWith("IDMEX"))) {
        if (!row.trusted) return empty;
        const mrz = /^IDMEX(\d{9})(\d)<<(\d{13})$/.exec(row.text);
        if (mrz) {
            if (!mrzControlMatches(mrz[1], mrz[2])) return empty;
            const id = ineCitizenIdFromOcr(mrz[3]);
            complete.push(row);
            remember("cic", mrz[1]);
            remember("id_ciudadano", id);
            continue;
        }
        // Un fragmento cortado puede registrar un CIC inequívoco, pero no
        // suministra el ID ciudadano completo. Nunca se interpreta un OCR
        // truncado como si los últimos dígitos presentes fueran el ID.
        const partial = /^IDMEX(\d{9})(\d)(?:<<\d{0,12})?$/.exec(row.text);
        if (!partial || !mrzControlMatches(partial[1], partial[2])) return empty;
        remember("cic", partial[1]);
    }

    // Alternativa conservadora para identificadores explícitamente rotulados.
    // No concatena texto de líneas distintas ni toma un número cualquiera.
    for (const row of rows) {
        const labeled = backLabel.exec(row.text);
        if (!labeled) continue;
        if (!trustedBackLine(row)) return empty;
        remember(backField(labeled[1]), labeled[2]);
    }
    if (found.cic.size > 1 || found.id_ciudadano.size > 1 || new Set(complete.map(row => row.text)).size > 1) return empty;
    const fields = {
        cic: [...found.cic][0] || null,
        // Una MRZ incompleta nunca se convierte en una lectura completa por
        // un número ubicado en otro campo. El flujo continuará en revisión.
        id_ciudadano: mrzDetected && !complete.length ? null : [...found.id_ciudadano][0] || null,
        mrzDetected
    };
    return { fields, consistency: readIneBackBirth(rows, complete) };
};
export const parseIneBackLines = rawLines => parseIneBackLinesDetailed(rawLines).fields;

const executeAwsCall = async (operation, timeoutSeconds, label) => {
    try {
        return await operation(AbortSignal.timeout(Math.max(500, Math.round((timeoutSeconds || 20) * 1000))));
    } catch (cause) {
        // Sin reintentos automáticos del SDK que puedan ocultar un envío anterior incierto.
        const notSent = confirmedConnectionNotSent(cause) || ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED"].includes(cause?.code);
        const timeout = ["TimeoutError", "AbortError"].includes(cause?.name);
        throw awsError(
            503,
            notSent ? "AWS_CONNECTION_NOT_SENT" : timeout ? "AWS_TIMEOUT" : "AWS_PROVIDER_UNAVAILABLE",
            `No fue posible completar ${label} con Amazon AWS.`,
            {
                cause,
                requestNotSentConfirmed: notSent,
                timeout
            }
        );
    }
};

/** Sólo el rol de captura temporal puede llegar al navegador; nunca se entregan las credenciales del servidor. */
export const requestAwsLivenessCredentials = async ({ sessionId, region, timeoutSeconds = 20 }, deps = {}) => {
    const env = deps.env || process.env;
    const config = assertAwsIdentityConfigured(env);
    if (!/^[a-f0-9-]{36}$/i.test(sessionId || "") || region !== config.awsLivenessRegion) {
        throw awsError(400, "AWS_LIVENESS_SESSION_REQUIRED", "Falta una sesión válida de prueba de vida.", { requestNotSentConfirmed: true });
    }
    const credentials = backendCredentials(env);
    const sts = deps.stsClient || new STSClient({ region, maxAttempts: 1, ...(credentials ? { credentials } : {}) });
    try {
        const response = await executeAwsCall(
            abortSignal => sts.send(new AssumeRoleCommand({
                RoleArn: env.AWS_LIVENESS_STREAM_ROLE_ARN.trim(),
                RoleSessionName: "pf-liveness-" + sessionId,
                DurationSeconds: 900,
                Policy: JSON.stringify({
                    Version: "2012-10-17",
                    Statement: [{
                        Effect: "Allow",
                        Action: "rekognition:StartFaceLivenessSession",
                        Resource: "*",
                        Condition: { StringEquals: { "aws:RequestedRegion": region } }
                    }]
                })
            }), { abortSignal }),
            timeoutSeconds,
            "autorización temporal de captura"
        );
        const issued = response?.Credentials;
        const expiration = new Date(issued?.Expiration);
        if (![issued?.AccessKeyId, issued?.SecretAccessKey, issued?.SessionToken].every(value => typeof value === "string" && value) ||
            !Number.isFinite(expiration.getTime()) || expiration.getTime() <= Date.now() + 180000) {
            throw awsError(503, "AWS_STREAM_CREDENTIALS_INVALID", "Amazon AWS no devolvió una autorización temporal válida.");
        }
        return { accessKeyId: issued.AccessKeyId, secretAccessKey: issued.SecretAccessKey, sessionToken: issued.SessionToken, expiration: expiration.toISOString() };
    } finally {
        if (!deps.stsClient) sts.destroy();
    }
};

/** Ejecuta OCR con Amazon Textract DetectDocumentText sobre frente y reverso del INE. */
export const extractIneWithTextract = async ({ frontBytes, backBytes, timeoutSeconds = 20, deadlineMs = null, onStep }, deps = {}) => {
    if (!Buffer.isBuffer(frontBytes) || !frontBytes.length || !Buffer.isBuffer(backBytes) || !backBytes.length) {
        throw awsError(400, "INE_IMAGES_REQUIRED", "Adjunta imágenes válidas del frente y reverso del INE.", { requestNotSentConfirmed: true });
    }
    const { textractClient } = deps.textractClient ? deps : createClients();
    const effectiveDeadline = Number.isFinite(deadlineMs) ? deadlineMs : Date.now() + (timeoutSeconds || 20) * 1000;
    const stepMeta = { engine: "textract", attemptRole: "primary" };

    const readPage = async (bytes, service, description) => {
        const remainingMs = effectiveDeadline - Date.now();
        if (remainingMs < 500) {
            const timeoutErr = awsError(503, "AWS_TIMEOUT", `Tiempo de espera agotado antes de ${description}.`, {
                timeout: true,
                requestNotSentConfirmed: true
            });
            if (onStep) await onStep(service, "not_sent", stepMeta);
            throw timeoutErr;
        }
        const callTimeoutSeconds = Math.max(0.5, Math.min(timeoutSeconds || 20, remainingMs / 1000));
        let response;
        try {
            response = await executeAwsCall(
                abortSignal => textractClient.send(new DetectDocumentTextCommand({ Document: { Bytes: bytes } }), { abortSignal }),
                callTimeoutSeconds,
                description
            );
        } catch (error) {
            if (onStep) await onStep(service, error.requestNotSentConfirmed === true ? "not_sent" : "uncertain", stepMeta);
            throw error;
        }
        if (onStep) await onStep(service, "accepted", stepMeta);
        return response;
    };
    const frontResponse = await readPage(frontBytes, "ine_ocr_front", "OCR frontal del INE");
    const backResponse = await readPage(backBytes, "ine_ocr_back", "OCR reverso del INE");

    const frontLines = textractLineBlocks(frontResponse);
    const backLines = textractLineBlocks(backResponse);
    const back = parseIneBackLinesDetailed(backLines);
    return {
        ocrFront: parseIneFrontLines(frontLines),
        ocrBack: back.fields,
        backConsistency: back.consistency,
        frontLineCount: frontLines.length,
        backLineCount: backLines.length
    };
};

/** Crea una sesión de prueba de vida en Amazon Rekognition Face Liveness (región compatible). */
export const createAwsFaceLivenessSession = async ({ clientRequestToken, timeoutSeconds = 20, auditImagesLimit = 4 }, deps = {}) => {
    const resolved = deps.livenessClient ? { livenessClient: deps.livenessClient, config: getIdentityProviderConfiguration() } : createClients();
    if (!deps.livenessClient && !AWS_FACE_LIVENESS_REGIONS.includes(resolved.config.awsLivenessRegion)) {
        throw awsError(503, "AWS_LIVENESS_REGION_UNSUPPORTED", "La región configurada no soporta Face Liveness.", { requestNotSentConfirmed: true });
    }
    const response = await executeAwsCall(
        abortSignal => resolved.livenessClient.send(new CreateFaceLivenessSessionCommand({
            ClientRequestToken: clientRequestToken,
            Settings: { AuditImagesLimit: Math.max(0, Math.min(4, auditImagesLimit)) }
        }), { abortSignal }),
        timeoutSeconds,
        "creación de sesión Face Liveness"
    );
    if (typeof response?.SessionId !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(response.SessionId)) {
        throw awsError(503, "AWS_LIVENESS_INVALID_RESPONSE", "Amazon Rekognition no devolvió un identificador de sesión válido.");
    }
    return {
        livenessSessionId: response.SessionId,
        region: resolved.config.awsLivenessRegion || "us-east-1"
    };
};

/** Recupera resultados de Face Liveness (Confidence, ReferenceImage y AuditImages en bytes, sin video). */
export const getAwsFaceLivenessResults = async ({ livenessSessionId, region, timeoutSeconds = 20 }, deps = {}) => {
    if (typeof livenessSessionId !== "string" || !livenessSessionId.trim()) {
        throw awsError(400, "AWS_LIVENESS_SESSION_REQUIRED", "Falta la sesión de prueba de vida.");
    }
    if (region && !AWS_FACE_LIVENESS_REGIONS.includes(region)) {
        throw awsError(503, "AWS_LIVENESS_REGION_UNSUPPORTED", "La región de esta sesión no admite Face Liveness.");
    }
    const { livenessClient } = deps.livenessClient ? deps : createClients(process.env, region);
    const response = await executeAwsCall(
        abortSignal => livenessClient.send(new GetFaceLivenessSessionResultsCommand({ SessionId: livenessSessionId }), { abortSignal }),
        timeoutSeconds,
        "consulta de resultados Face Liveness"
    );
    const status = String(response?.Status || "").toUpperCase();
    const confidence = typeof response?.Confidence === "number" ? Number(response.Confidence.toFixed(2)) : null;
    const toBuffer = bytes => bytes ? Buffer.from(bytes) : null;
    const referenceImageBytes = toBuffer(response?.ReferenceImage?.Bytes);
    const auditImages = (Array.isArray(response?.AuditImages) ? response.AuditImages : [])
        .map(image => toBuffer(image?.Bytes))
        .filter(Boolean)
        .slice(0, 4);

    return {
        status,
        confidence,
        passed: status === "SUCCEEDED" && confidence !== null && confidence >= DEFAULT_LIVENESS_CONFIDENCE && confidence <= 100,
        referenceImageBytes,
        auditImages
    };
};

/** Compara el rostro del INE frontal contra ReferenceImage obtenida en Face Liveness. */
export const compareFacesWithRekognition = async ({ sourceBytes, targetBytes, timeoutSeconds = 20 }, deps = {}) => {
    if (!Buffer.isBuffer(sourceBytes) || !sourceBytes.length || !Buffer.isBuffer(targetBytes) || !targetBytes.length) {
        throw awsError(400, "FACE_IMAGES_REQUIRED", "Se requieren ambas imágenes faciales para comparar.");
    }
    const { rekognitionClient } = deps.rekognitionClient ? deps : createClients();
    const response = await executeAwsCall(
        abortSignal => rekognitionClient.send(new CompareFacesCommand({
            SourceImage: { Bytes: sourceBytes },
            TargetImage: { Bytes: targetBytes },
            SimilarityThreshold: 0
        }), { abortSignal }),
        timeoutSeconds,
        "comparación facial CompareFaces"
    );
    const matches = Array.isArray(response?.FaceMatches) ? response.FaceMatches : [];
    const best = matches.reduce((max, item) => {
        const score = typeof item?.Similarity === "number" ? item.Similarity : 0;
        return score > max ? score : max;
    }, 0);
    const similarity = matches.length ? Number(best.toFixed(2)) : 0;
    return {
        similarity,
        passed: similarity >= DEFAULT_FACE_SIMILARITY && similarity <= 100,
        matchCount: matches.length
    };
};
