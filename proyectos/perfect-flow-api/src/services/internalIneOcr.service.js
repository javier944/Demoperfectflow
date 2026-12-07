/**
 * Cliente HTTP interno hacia el servicio independiente perfect-flow-ocr.
 * Valida matematicamente la respuesta (CURP RENAPO + digitos ICAO MRZ) y, si el motor
 * interno falla o entrega datos incompletos/invalidos, marca allowAwsFallback=true
 * para escalar de forma transparente a Amazon AWS con trazabilidad separada en Facturacion.
 */
import { isValidCurpCheckDigit } from "./awsIdentity.service.js";
import { validateIneMrzCheckDigits, crossValidateIneSides, buildStructuredOcrPayload } from "../utils/ineOcrValidation.js";
import { confirmedConnectionNotSent } from "../utils/bankProviderPolicy.js";

const ocrError = (status, code, message, extra = {}) =>
    Object.assign(new Error(message), { status, code, ...extra });

export const isInternalIneOcrConfigured = (env = process.env) =>
    typeof env?.PERFECT_FLOW_OCR_URL === "string" && /^https?:\/\/[^/\s]+/i.test(env.PERFECT_FLOW_OCR_URL.trim());

/** Comprueba si el OCR interno devolvio campos completos y matematicamente consistentes. */
export function isInternalOcrComplete(side, fields = {}, mrzValidation = null, validations = null) {
    if (side === "front") {
        const curp = typeof fields.curp === "string" ? fields.curp.trim().toUpperCase() : "";
        const birth = typeof fields.fecha_nacimiento === "string" ? fields.fecha_nacimiento.trim() : "";
        const vigencia = Number(fields.vigencia);
        return Boolean(
            typeof fields.nombres === "string" && fields.nombres.trim() &&
            typeof fields.primer_apellido === "string" && fields.primer_apellido.trim() &&
            curp && isValidCurpCheckDigit(curp) &&
            /^\d{4}-\d{2}-\d{2}$/.test(birth) &&
            validations?.curpFrontBirthMatch !== false &&
            Number.isInteger(vigencia) && vigencia >= 2000 && vigencia <= 2099
        );
    }
    const cicOk = /^\d{8,9}$/.test(String(fields.cic || "").trim());
    const idOk = /^\d{8,9}$/.test(String(fields.id_ciudadano || "").trim());
    const mrzOk = !mrzValidation?.detected || mrzValidation.mrzCheckDigitsValid === true;
    return Boolean(cicOk && idOk && mrzOk);
}

/**
 * Ejecuta una lectura contra el microservicio independiente perfect-flow-ocr.
 * Nunca expone detalles internos al cliente final.
 */
export async function executeInternalIneOcr({ side, image, timeoutSeconds = 12 }, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
    if (!isInternalIneOcrConfigured(env)) {
        throw ocrError(503, "INTERNAL_OCR_NOT_CONFIGURED", "El servicio interno de OCR no esta configurado.", {
            requestNotSentConfirmed: true,
            allowAwsFallback: true,
            engine: "perfect_flow_ocr"
        });
    }
    const baseUrl = env.PERFECT_FLOW_OCR_URL.trim().replace(/\/+$/, "");
    const path = side === "back" ? "/internal/ocr/ine/back" : "/internal/ocr/ine/front";
    const base64 = Buffer.isBuffer(image?.bytes) ? image.bytes.toString("base64") : image?.base64;
    const timeoutMs = Math.max(1000, Math.min(25000, Math.round((Number(timeoutSeconds) || 12) * 1000)));

    let response;
    try {
        response = await fetchImpl(`${baseUrl}${path}`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...(env.PERFECT_FLOW_OCR_SECRET ? { "X-Internal-OCR-Secret": env.PERFECT_FLOW_OCR_SECRET } : {})
            },
            body: JSON.stringify({ image: { mimeType: image.mimeType, base64 } }),
            signal: AbortSignal.timeout(timeoutMs)
        });
    } catch (cause) {
        const notSent = confirmedConnectionNotSent(cause) || ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED"].includes(cause?.code);
        throw ocrError(503, "INTERNAL_OCR_UNAVAILABLE", "No fue posible consultar el OCR interno.", {
            requestNotSentConfirmed: notSent,
            allowAwsFallback: true,
            engine: "perfect_flow_ocr"
        });
    }

    if (!response?.ok) {
        throw ocrError(503, "INTERNAL_OCR_UNAVAILABLE", "El servicio interno de OCR no respondio con exito.", {
            requestNotSentConfirmed: response?.status === 503,
            allowAwsFallback: true,
            engine: "perfect_flow_ocr"
        });
    }

    let payload;
    try { payload = await response.json(); }
    catch {
        throw ocrError(503, "INTERNAL_OCR_RESPONSE_INVALID", "Respuesta invalida del OCR interno.", {
            allowAwsFallback: true,
            engine: "perfect_flow_ocr"
        });
    }

    const fields = payload?.fields && typeof payload.fields === "object" ? payload.fields : {};
    const mrzValidation = side === "back"
        ? (payload?.mrzValidation || (Array.isArray(payload?.mrzLines) ? validateIneMrzCheckDigits(payload.mrzLines) : null))
        : null;
    const validations = side === "front"
        ? crossValidateIneSides({ front: fields })
        : {
            curpCheckDigit: null,
            mrzCheckDigits: mrzValidation?.detected ? mrzValidation.mrzCheckDigitsValid : null,
            cruceFrenteReverso: null
        };
    const confidenceByField = payload?.confidenceByField && typeof payload.confidenceByField === "object"
        ? payload.confidenceByField : {};
    const ocrData = buildStructuredOcrPayload({
        side,
        fields,
        confidenceByField,
        validations
    });
    const normalizedResult = {
        fields,
        ...(side === "back" ? {
            documentConsistency: payload?.documentConsistency || {
                birthDateYYMMDD: mrzValidation?.mrzBirthYYMMDD || null,
                mrzExpiryYear: mrzValidation?.mrzExpiryYear || null
            },
            mrzValidation
        } : {}),
        linesDetected: Number(payload?.linesDetected || 0),
        officialValidation: false,
        validations,
        ocrData,
        ocrExecution: {
            engine: payload?.engine || "perfect_flow_ocr",
            fallbackUsed: false,
            steps: [{
                provider: "perfect_flow_ocr",
                service: side === "back" ? "ine_ocr_back" : "ine_ocr_front",
                engine: payload?.engine || "perfect_flow_ocr",
                attemptRole: "primary",
                status: "accepted",
                quantity: 1,
                occurredAt: new Date()
            }]
        }
    };
    const complete = isInternalOcrComplete(side, fields, mrzValidation, validations);
    if (!complete) {
        throw ocrError(422, "INTERNAL_OCR_INCOMPLETE", "El OCR interno devolvio datos incompletos o no validados; se requiere respaldo.", {
            allowAwsFallback: true,
            internalOcrIncomplete: true,
            engine: payload?.engine || "perfect_flow_ocr",
            partialResult: { ...normalizedResult, incomplete: true }
        });
    }

    return normalizedResult;
}
