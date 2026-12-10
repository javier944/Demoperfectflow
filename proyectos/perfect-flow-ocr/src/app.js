/**
 * Servicio HTTP interno independiente de OCR para INE mexicano (Perfect Flow OCR).
 * Sin dependencias externas (usa node:http nativo), expone:
 *   - GET  /health
 *   - POST /internal/ocr/ine/front
 *   - POST /internal/ocr/ine/back
 * Aplica extraccion por zonas ROI sobre imagenes rectificadas, soporta motor ONNX
 * (PaddleOCR PP-OCRv6 via OCR_ONNX_ENGINE_URL) o ejecucion local inyectada en Node.js,
 * y valida matematicamente CURP RENAPO + digitos ICAO-9303 MRZ antes de responder.
 */
import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import { extractIneRoiRects } from "../../perfect-flow-api/src/utils/ineRoiLayout.js";
import {
    validateIneMrzCheckDigits,
    crossValidateIneSides,
    buildStructuredOcrPayload
} from "../../perfect-flow-api/src/utils/ineOcrValidation.js";
import {
    parseIneFrontLines,
    parseIneBackLinesDetailed,
    isValidCurpCheckDigit,
    birthDateFromCurp,
    parseIneExpiryValue
} from "../../perfect-flow-api/src/services/awsIdentity.service.js";

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_JSON_BYTES = 6 * 1024 * 1024;

function constantEqual(a, b) {
    if (typeof a !== "string" || typeof b !== "string" || !a.length || a.length !== b.length) return false;
    return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function decodeImageInput(image) {
    if (!image || !["image/jpeg", "image/png"].includes(image.mimeType) || typeof image.base64 !== "string") {
        throw Object.assign(new Error("Adjunta una imagen JPEG o PNG valida de hasta 2 MB."), { status: 400, code: "INVALID_OCR_IMAGE" });
    }
    const bytes = Buffer.from(image.base64, "base64");
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) {
        throw Object.assign(new Error("La imagen excede el tamano permitido de 2 MB."), { status: 400, code: "INVALID_OCR_IMAGE" });
    }
    const isJpg = image.mimeType === "image/jpeg" && bytes[0] === 0xff && bytes[1] === 0xd8;
    const isPng = image.mimeType === "image/png" && bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
    if (!isJpg && !isPng) {
        throw Object.assign(new Error("Los bytes no corresponden a una imagen JPEG o PNG."), { status: 400, code: "INVALID_OCR_IMAGE" });
    }
    return { mimeType: image.mimeType, base64: image.base64, bytes };
}

/** Lee ancho y alto nativos desde encabezados PNG o JPEG sin dependencias externas. */
export function probeImageDimensions(bytes) {
    if (!Buffer.isBuffer(bytes) || bytes.length < 24) return { width: 1400, height: 882 };
    if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") {
        const width = bytes.readUInt32BE(16);
        const height = bytes.readUInt32BE(20);
        if (width >= 64 && height >= 48) return { width, height };
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
        let i = 2;
        while (i + 9 < bytes.length) {
            if (bytes[i] !== 0xff) { i++; continue; }
            const marker = bytes[i + 1];
            if (marker === 0xc0 || marker === 0xc2) {
                const height = bytes.readUInt16BE(i + 5);
                const width = bytes.readUInt16BE(i + 7);
                if (width >= 64 && height >= 48) return { width, height };
                break;
            }
            const len = bytes.readUInt16BE(i + 2);
            if (!len || len < 2) break;
            i += 2 + len;
        }
    }
    return { width: 1400, height: 882 };
}

/** Invoca el motor Python/ONNX (PaddleOCR PP-OCRv6) cuando OCR_ONNX_ENGINE_URL esta configurado. */
async function recognizeViaOnnxHttp({ side, image, rois, env, fetchImpl }) {
    const baseUrl = String(env.OCR_ONNX_ENGINE_URL || "").trim().replace(/\/+$/, "");
    if (!baseUrl) return null;
    const timeoutMs = Math.max(1500, Math.min(25000, Number(env.OCR_ONNX_TIMEOUT_MS) || 15000));
    const response = await fetchImpl(`${baseUrl}/recognize`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            ...(env.OCR_ONNX_ENGINE_SECRET ? { "X-Internal-OCR-Secret": env.OCR_ONNX_ENGINE_SECRET } : {})
        },
        body: JSON.stringify({ side, mimeType: image.mimeType, base64: image.base64, rois }),
        signal: AbortSignal.timeout(timeoutMs)
    });
    if (!response.ok) {
        throw Object.assign(new Error("Motor ONNX interno no disponible."), { status: 503, code: "INTERNAL_ONNX_UNAVAILABLE" });
    }
    const data = await response.json();
    const lines = Array.isArray(data?.lines) ? data.lines : [];
    const roiLines = data?.roiLines && typeof data.roiLines === "object" ? data.roiLines : {};
    return { engine: data?.engine || "paddleocr_onnx", lines, roiLines };
}

function normalizeConfidenceByField(side, fields, lines) {
    const confs = (lines || [])
        .map(line => (typeof line === "object" && Number.isFinite(line.Confidence) ? line.Confidence : null))
        .filter(v => v !== null);
    const avg = confs.length ? Number((confs.reduce((a, b) => a + b, 0) / confs.length / 100).toFixed(4)) : null;
    const keys = side === "back"
        ? ["cic", "idCiudadano", "mrz"]
        : ["nombres", "primerApellido", "segundoApellido", "curp", "fechaNacimiento", "vigencia", "domicilio"];
    const out = {};
    for (const key of keys) {
        const present = key === "mrz"
            ? Boolean(fields.mrzDetected)
            : Boolean(fields[key] || fields[key.replace(/[A-Z]/g, ch => "_" + ch.toLowerCase())]);
        if (present && avg !== null) out[key] = avg;
    }
    return out;
}

/**
 * Procesa frente o reverso del INE mediante ROI + motor interno (ONNX o inyectado)
 * y aplica validadores matematicos estrictos antes de devolver el contrato de datos.
 */
export async function processInternalIneOcr({ side, image, env = process.env, recognize = null, fetchImpl = globalThis.fetch } = {}) {
    const decoded = decodeImageInput(image);
    const dims = probeImageDimensions(decoded.bytes);
    const rois = extractIneRoiRects(side, dims.width, dims.height);

    let recognized = null;
    if (typeof recognize === "function") {
        recognized = await recognize({ side, image: decoded, dimensions: dims, rois });
    } else if (env.OCR_ONNX_ENGINE_URL) {
        recognized = await recognizeViaOnnxHttp({ side, image: decoded, rois, env, fetchImpl });
    }
    if (!recognized || !Array.isArray(recognized.lines)) {
        throw Object.assign(new Error("Motor OCR interno sin motor de reconocimiento configurado."), {
            status: 503,
            code: "INTERNAL_OCR_ENGINE_UNAVAILABLE"
        });
    }

    const fullLines = [...recognized.lines];
    const roiMap = recognized.roiLines && typeof recognized.roiLines === "object" ? recognized.roiLines : {};
    const textOfLine = line => (typeof line === "string" ? line : line?.Text || "").trim();

    if (side === "front") {
        // Parsear primero la imagen completa sin duplicar anclas de ROI (evita anchors.length > 1 en NOMBRE).
        const fields = parseIneFrontLines(fullLines);
        const usedLines = [...fullLines];

        // Rescatar campos faltantes o invalidos evaluando cada zona ROI por separado.
        const curpRoi = Array.isArray(roiMap.CURP) ? roiMap.CURP : [];
        if ((!fields.curp || !isValidCurpCheckDigit(fields.curp)) && curpRoi.length) {
            const roiParsed = parseIneFrontLines(curpRoi);
            let rescuedCurp = roiParsed.curp && isValidCurpCheckDigit(roiParsed.curp) ? roiParsed.curp : "";
            if (!rescuedCurp) {
                for (const line of curpRoi) {
                    const txt = textOfLine(line).toUpperCase().replace(/[^A-Z0-9]/g, "");
                    const m = /([A-Z]{4}\d{6}[HMX][A-Z]{5}[A-Z0-9]\d)/.exec(txt);
                    if (m && isValidCurpCheckDigit(m[1])) {
                        rescuedCurp = m[1];
                        break;
                    }
                }
            }
            if (rescuedCurp) {
                fields.curp = rescuedCurp;
                usedLines.push(...curpRoi);
            }
        }

        const nombreRoi = Array.isArray(roiMap.NOMBRE) ? roiMap.NOMBRE : [];
        if ((!fields.nombres || !fields.primer_apellido) && nombreRoi.length) {
            const roiName = parseIneFrontLines(nombreRoi);
            if (roiName.nombres && roiName.primer_apellido) {
                fields.nombres = roiName.nombres;
                fields.primer_apellido = roiName.primer_apellido;
                fields.segundo_apellido = roiName.segundo_apellido || fields.segundo_apellido || "";
                usedLines.push(...nombreRoi);
            }
        }

        const fechaRoi = Array.isArray(roiMap.FECHA_NACIMIENTO) ? roiMap.FECHA_NACIMIENTO : [];
        if (!fields.fecha_nacimiento && fechaRoi.length) {
            const roiBirth = parseIneFrontLines(fechaRoi);
            if (roiBirth.fecha_nacimiento) {
                fields.fecha_nacimiento = roiBirth.fecha_nacimiento;
                usedLines.push(...fechaRoi);
            }
        }
        if (!fields.fecha_nacimiento && fields.curp && isValidCurpCheckDigit(fields.curp)) {
            fields.fecha_nacimiento = birthDateFromCurp(fields.curp) || "";
        }

        const vigenciaRoi = Array.isArray(roiMap.VIGENCIA) ? roiMap.VIGENCIA : [];
        if (!fields.vigencia && vigenciaRoi.length) {
            const roiExpiry = parseIneFrontLines(vigenciaRoi);
            let rescuedYear = roiExpiry.vigencia || "";
            if (!rescuedYear) {
                for (const line of vigenciaRoi) {
                    const parsed = parseIneExpiryValue(textOfLine(line));
                    if (parsed && Number(parsed) >= 2000 && Number(parsed) <= 2099) {
                        rescuedYear = parsed;
                        break;
                    }
                }
            }
            if (rescuedYear) {
                fields.vigencia = rescuedYear;
                usedLines.push(...vigenciaRoi);
            }
        }

        const domicilioRoi = Array.isArray(roiMap.DOMICILIO) ? roiMap.DOMICILIO : [];
        if (!fields.domicilio && domicilioRoi.length) {
            const roiAddr = parseIneFrontLines(domicilioRoi);
            if (roiAddr.domicilio) {
                fields.domicilio = roiAddr.domicilio;
                usedLines.push(...domicilioRoi);
            }
        }

        const curpValid = fields.curp ? isValidCurpCheckDigit(fields.curp) : false;
        const validations = crossValidateIneSides({ front: fields });
        const confidenceByField = recognized.confidenceByField || normalizeConfidenceByField("front", fields, usedLines);
        const ocrData = buildStructuredOcrPayload({ side: "front", fields, confidenceByField, validations });
        const complete = Boolean(
            fields.nombres &&
            fields.primer_apellido &&
            fields.curp && curpValid &&
            fields.fecha_nacimiento &&
            validations.curpFrontBirthMatch !== false &&
            Number.isInteger(Number(fields.vigencia))
        );
        return {
            success: true,
            side: "front",
            engine: recognized.engine || "perfect_flow_ocr",
            roiZones: Object.keys(rois),
            linesDetected: fullLines.length,
            complete,
            fields,
            confidenceByField,
            validations,
            ocrData
        };
    }

    // Reverso: evaluar primero imagen completa y rescatar de ROI MRZ_BAND por separado sin duplicar lineas.
    let backParsed = parseIneBackLinesDetailed(fullLines);
    let rawMrzLines = fullLines.map(textOfLine).filter(Boolean);
    let mrzValidation = validateIneMrzCheckDigits(rawMrzLines);
    const mrzRoi = Array.isArray(roiMap.MRZ_BAND) ? roiMap.MRZ_BAND : [];
    const needsBackRescue = !/^\d{8,9}$/.test(backParsed.fields.cic || mrzValidation.cic || "") ||
        !/^\d{8,9}$/.test(backParsed.fields.id_ciudadano || mrzValidation.idCiudadano || "") ||
        !mrzValidation.line2Present ||
        (mrzValidation.detected && mrzValidation.mrzCheckDigitsValid !== true);
    if (needsBackRescue && mrzRoi.length) {
        const roiBackParsed = parseIneBackLinesDetailed(mrzRoi);
        const roiRawLines = mrzRoi.map(textOfLine).filter(Boolean);
        const roiMrzValidation = validateIneMrzCheckDigits(roiRawLines);
        const combinedRawLines = [...rawMrzLines, ...roiRawLines];
        const combinedMrzValidation = validateIneMrzCheckDigits(combinedRawLines);
        const rank = v => (v?.mrzCheckDigitsValid === true ? 4 : 0) +
            (v?.line1Present ? 1 : 0) + (v?.line2Present ? 1 : 0) + (v?.line3Present ? 1 : 0);
        if (rank(roiMrzValidation) > rank(mrzValidation)) {
            mrzValidation = roiMrzValidation;
            rawMrzLines = roiRawLines;
        }
        if (rank(combinedMrzValidation) > rank(mrzValidation)) {
            mrzValidation = combinedMrzValidation;
            rawMrzLines = combinedRawLines;
        }
        backParsed = {
            fields: {
                cic: backParsed.fields.cic || roiBackParsed.fields.cic || null,
                id_ciudadano: backParsed.fields.id_ciudadano || roiBackParsed.fields.id_ciudadano || null,
                documentNumber: backParsed.fields.documentNumber || roiBackParsed.fields.documentNumber || null,
                mrzDetected: Boolean(backParsed.fields.mrzDetected || roiBackParsed.fields.mrzDetected)
            },
            consistency: backParsed.consistency?.birthDateYYMMDD ? backParsed.consistency : roiBackParsed.consistency
        };
    }
    const fields = {
        ...backParsed.fields,
        ...(mrzValidation.cic && !backParsed.fields.cic ? { cic: mrzValidation.cic } : {}),
        ...(mrzValidation.idCiudadano && !backParsed.fields.id_ciudadano ? { id_ciudadano: mrzValidation.idCiudadano } : {}),
        mrzDetected: Boolean(backParsed.fields.mrzDetected || mrzValidation.detected)
    };
    const documentConsistency = {
        birthDateYYMMDD: backParsed.consistency?.birthDateYYMMDD || mrzValidation.mrzBirthYYMMDD || null,
        mrzExpiryYear: mrzValidation.mrzExpiryYear || null
    };
    const validations = {
        curpCheckDigit: null,
        mrzCheckDigits: mrzValidation.detected ? mrzValidation.mrzCheckDigitsValid : null,
        cruceFrenteReverso: null
    };
    const confidenceByField = recognized.confidenceByField || normalizeConfidenceByField("back", fields, mrzRoi.length ? [...fullLines, ...mrzRoi] : fullLines);
    const ocrData = buildStructuredOcrPayload({ side: "back", fields, confidenceByField, validations, mrzLines: rawMrzLines });
    const complete = Boolean(
        /^\d{8,9}$/.test(fields.cic || "") &&
        /^\d{8,9}$/.test(fields.id_ciudadano || "") &&
        (!mrzValidation.detected || mrzValidation.mrzCheckDigitsValid === true)
    );
    return {
        success: true,
        side: "back",
        engine: recognized.engine || "perfect_flow_ocr",
        roiZones: Object.keys(rois),
        linesDetected: fullLines.length,
        complete,
        fields,
        documentConsistency,
        mrzValidation,
        confidenceByField,
        validations,
        ocrData
    };
}

function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on("data", chunk => {
            size += chunk.length;
            if (size > MAX_JSON_BYTES) {
                reject(Object.assign(new Error("La solicitud excede 6 MB."), { status: 413, code: "REQUEST_TOO_LARGE" }));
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
                reject(Object.assign(new Error("Cuerpo JSON invalido."), { status: 400, code: "INVALID_JSON" }));
            }
        });
        req.on("error", err => reject(err));
    });
}

function sendJson(res, status, body) {
    const raw = JSON.stringify(body);
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
    });
    res.end(raw);
}

/** Crea un servidor HTTP nativo (sin dependencias npm) para el servicio interno perfect-flow-ocr. */
export function createInternalOcrApp({ env = process.env, recognize = null, fetchImpl = globalThis.fetch } = {}) {
    return http.createServer(async (req, res) => {
        const url = new URL(req.url || "/", "http://127.0.0.1");
        if (req.method === "GET" && url.pathname === "/health") {
            return sendJson(res, 200, {
                ok: true,
                service: "perfect-flow-ocr",
                engine: env.OCR_ONNX_ENGINE_URL ? "paddleocr_onnx" : "node_roi"
            });
        }
        if (req.method === "POST" && (url.pathname === "/internal/ocr/ine/front" || url.pathname === "/internal/ocr/ine/back")) {
            const expected = String(env.PERFECT_FLOW_OCR_SECRET || "").trim();
            if (!expected) {
                return sendJson(res, 503, { success: false, code: "INTERNAL_OCR_SECRET_REQUIRED", message: "Servicio OCR interno sin secreto configurado." });
            }
            const provided = String(req.headers["x-internal-ocr-secret"] || "").trim();
            if (!constantEqual(provided, expected)) {
                return sendJson(res, 401, { success: false, code: "INTERNAL_OCR_UNAUTHORIZED", message: "No autorizado." });
            }
            try {
                const body = await readJsonBody(req);
                const side = url.pathname.endsWith("/back") ? "back" : "front";
                const result = await processInternalIneOcr({ side, image: body?.image, env, recognize, fetchImpl });
                return sendJson(res, 200, result);
            } catch (error) {
                const status = Number.isInteger(error?.status) ? error.status : 503;
                return sendJson(res, status, {
                    success: false,
                    code: error?.code || "INTERNAL_OCR_ERROR",
                    message: error?.message || "No fue posible procesar el documento en el OCR interno."
                });
            }
        }
        return sendJson(res, 404, { success: false, code: "NOT_FOUND", message: "Ruta no encontrada." });
    });
}
