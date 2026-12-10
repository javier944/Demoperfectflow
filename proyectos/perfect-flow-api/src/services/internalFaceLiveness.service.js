/**
 * Cliente HTTP interno hacia el microservicio independiente perfect-flow-liveness
 * (Node.js + onnxruntime-node + sharp: YuNet + MiniFASNetV2 + MobileFaceNet/ArcFace).
 * Genera retos activos aleatorios verificados en servidor y permite respaldo opcional hacia AWS.
 */
import { randomInt } from "node:crypto";
import { confirmedConnectionNotSent } from "../utils/bankProviderPolicy.js";

const livenessError = (status, code, message, extra = {}) =>
    Object.assign(new Error(message), { status, code, ...extra });

export const INTERNAL_LIVENESS_STEP_INSTRUCTIONS = Object.freeze({
    center: Object.freeze({
        id: "center",
        title: "Mira al frente",
        instruction: "Coloca tu rostro centrado dentro del ovalo con buena iluminacion."
    }),
    turn_left: Object.freeze({
        id: "turn_left",
        title: "Gira a tu izquierda",
        instruction: "Gira suavemente tu cabeza hacia tu izquierda manteniendo el rostro visible."
    }),
    turn_right: Object.freeze({
        id: "turn_right",
        title: "Gira a tu derecha",
        instruction: "Gira suavemente tu cabeza hacia tu derecha manteniendo el rostro visible."
    }),
    closer: Object.freeze({
        id: "closer",
        title: "Acercate a la camara",
        instruction: "Acerca tu rostro ligeramente a la camara mirando al frente."
    }),
    blink: Object.freeze({
        id: "blink",
        title: "Parpadea",
        instruction: "Cierra los ojos un instante y manten el rostro dentro del ovalo."
    })
});

export const isInternalFaceLivenessConfigured = (env = process.env) =>
    typeof env?.PERFECT_FLOW_LIVENESS_URL === "string" &&
    /^https?:\/\/[^/\s]+/i.test(env.PERFECT_FLOW_LIVENESS_URL.trim());

/**
 * Construye una secuencia aleatoria de 3 pasos activos por sesion:
 * 1) Frontal centrado, 2) Giro aleatorio izquierda o derecha, 3) Acercamiento controlado.
 */
export function buildRandomLivenessChallenge(randomIntFn = randomInt) {
    const turn = randomIntFn(0, 2) === 0 ? "turn_left" : "turn_right";
    const stepIds = ["center", turn, "closer"];
    return {
        stepIds,
        steps: stepIds.map(id => ({ ...INTERNAL_LIVENESS_STEP_INSTRUCTIONS[id] }))
    };
}

/**
 * Envia los fotogramas del reto activo al servidor ONNX Node.js (perfect-flow-liveness).
 * Nunca expone detalles internos al cliente final.
 */
export async function executeInternalFaceLiveness(
    { challengeSteps, frames, mirrored = false, timeoutSeconds = 20 },
    { env = process.env, fetchImpl = globalThis.fetch } = {}
) {
    if (!isInternalFaceLivenessConfigured(env)) {
        throw livenessError(503, "INTERNAL_LIVENESS_NOT_CONFIGURED", "El servicio interno de prueba de vida no esta configurado.", {
            requestNotSentConfirmed: true,
            allowAwsFallback: true,
            engine: "perfect_flow_liveness"
        });
    }
    const baseUrl = env.PERFECT_FLOW_LIVENESS_URL.trim().replace(/\/+$/, "");
    const timeoutMs = Math.max(2000, Math.min(35000, Math.round((Number(timeoutSeconds) || 20) * 1000)));
    const serializedFrames = frames.map((frame, index) => ({
        step: frame.step || challengeSteps[index],
        mimeType: frame.mimeType,
        base64: Buffer.isBuffer(frame.bytes) ? frame.bytes.toString("base64") : frame.base64,
        ...(frame.capturedAt ? { capturedAt: frame.capturedAt } : {})
    }));

    let response;
    try {
        response = await fetchImpl(`${baseUrl}/internal/liveness/verify`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...(env.PERFECT_FLOW_LIVENESS_SECRET ? { "X-Internal-Liveness-Secret": env.PERFECT_FLOW_LIVENESS_SECRET } : {})
            },
            body: JSON.stringify({ challengeSteps, mirrored: mirrored === true, frames: serializedFrames }),
            signal: AbortSignal.timeout(timeoutMs)
        });
    } catch (cause) {
        const notSent = confirmedConnectionNotSent(cause) || ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED"].includes(cause?.code);
        throw livenessError(503, "INTERNAL_LIVENESS_UNAVAILABLE", "No fue posible consultar el motor interno de prueba de vida.", {
            requestNotSentConfirmed: notSent,
            allowAwsFallback: true,
            engine: "perfect_flow_liveness"
        });
    }

    if (!response?.ok) {
        throw livenessError(503, "INTERNAL_LIVENESS_UNAVAILABLE", "El servicio interno de prueba de vida no respondio con exito.", {
            requestNotSentConfirmed: response?.status === 503,
            allowAwsFallback: true,
            engine: "perfect_flow_liveness"
        });
    }

    let payload;
    try { payload = await response.json(); }
    catch {
        throw livenessError(503, "INTERNAL_LIVENESS_RESPONSE_INVALID", "Respuesta invalida del motor interno de prueba de vida.", {
            allowAwsFallback: true,
            engine: "perfect_flow_liveness"
        });
    }

    if (payload?.success !== true || typeof payload?.passed !== "boolean" || !Number.isFinite(Number(payload?.confidence))) {
        throw livenessError(503, "INTERNAL_LIVENESS_RESPONSE_INVALID", "Respuesta incompleta del motor interno de prueba de vida.", {
            allowAwsFallback: true,
            engine: "perfect_flow_liveness"
        });
    }

    const refIdx = Number.isInteger(payload.referenceFrameIndex) && payload.referenceFrameIndex >= 0 && payload.referenceFrameIndex < frames.length
        ? payload.referenceFrameIndex
        : 0;
    const referenceBytes = Buffer.isBuffer(frames[refIdx]?.bytes)
        ? frames[refIdx].bytes
        : Buffer.from(frames[refIdx]?.base64 || "", "base64");
    const auditImages = frames
        .filter((_, idx) => idx !== refIdx)
        .slice(0, 4)
        .map(frame => (Buffer.isBuffer(frame.bytes) ? frame.bytes : Buffer.from(frame.base64 || "", "base64")));

    return {
        status: payload.passed ? "SUCCEEDED" : "FAILED",
        passed: payload.passed === true,
        confidence: Number(Number(payload.confidence).toFixed(2)),
        antiSpoofScore: Number.isFinite(Number(payload.antiSpoofScore)) ? Number(payload.antiSpoofScore) : null,
        challengeVerified: payload.challengeVerified === true,
        consistencySimilarity: Number.isFinite(Number(payload.consistencySimilarity)) ? Number(payload.consistencySimilarity) : null,
        reasons: Array.isArray(payload.reasons) ? payload.reasons : [],
        engine: "perfect_flow_liveness",
        referenceImageBytes: referenceBytes.length ? referenceBytes : null,
        auditImages
    };
}

/**
 * Ejecuta comparacion facial 1:1 (INE vs rostro vivo) contra perfect-flow-liveness (ArcFace / MobileFaceNet ONNX).
 */
export async function executeInternalFaceComparison(
    { sourceImage, targetImage, timeoutSeconds = 15 },
    { env = process.env, fetchImpl = globalThis.fetch } = {}
) {
    if (!isInternalFaceLivenessConfigured(env)) {
        throw livenessError(503, "INTERNAL_FACE_COMPARE_NOT_CONFIGURED", "El servicio interno de comparacion facial no esta configurado.", {
            requestNotSentConfirmed: true,
            allowAwsFallback: true,
            engine: "perfect_flow_liveness"
        });
    }
    const baseUrl = env.PERFECT_FLOW_LIVENESS_URL.trim().replace(/\/+$/, "");
    const timeoutMs = Math.max(2000, Math.min(30000, Math.round((Number(timeoutSeconds) || 15) * 1000)));
    const sourceBase64 = Buffer.isBuffer(sourceImage?.bytes) ? sourceImage.bytes.toString("base64") : sourceImage?.base64;
    const targetBase64 = Buffer.isBuffer(targetImage?.bytes) ? targetImage.bytes.toString("base64") : targetImage?.base64;

    let response;
    try {
        response = await fetchImpl(`${baseUrl}/internal/face/compare`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                ...(env.PERFECT_FLOW_LIVENESS_SECRET ? { "X-Internal-Liveness-Secret": env.PERFECT_FLOW_LIVENESS_SECRET } : {})
            },
            body: JSON.stringify({
                sourceImage: { mimeType: sourceImage.mimeType, base64: sourceBase64 },
                targetImage: { mimeType: targetImage.mimeType, base64: targetBase64 }
            }),
            signal: AbortSignal.timeout(timeoutMs)
        });
    } catch (cause) {
        const notSent = confirmedConnectionNotSent(cause) || ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED"].includes(cause?.code);
        throw livenessError(503, "INTERNAL_FACE_COMPARE_UNAVAILABLE", "No fue posible consultar la comparacion facial interna.", {
            requestNotSentConfirmed: notSent,
            allowAwsFallback: true,
            engine: "perfect_flow_liveness"
        });
    }

    if (!response?.ok) {
        throw livenessError(503, "INTERNAL_FACE_COMPARE_UNAVAILABLE", "El servicio interno de comparacion facial no respondio con exito.", {
            requestNotSentConfirmed: response?.status === 503,
            allowAwsFallback: true,
            engine: "perfect_flow_liveness"
        });
    }

    let payload;
    try { payload = await response.json(); }
    catch {
        throw livenessError(503, "INTERNAL_FACE_COMPARE_RESPONSE_INVALID", "Respuesta invalida del motor interno de comparacion facial.", {
            allowAwsFallback: true,
            engine: "perfect_flow_liveness"
        });
    }

    if (payload?.success !== true || typeof payload?.match !== "boolean" || !Number.isFinite(Number(payload?.similarity))) {
        throw livenessError(503, "INTERNAL_FACE_COMPARE_RESPONSE_INVALID", "Respuesta incompleta del motor interno de comparacion facial.", {
            allowAwsFallback: true,
            engine: "perfect_flow_liveness"
        });
    }

    return {
        match: payload.match === true,
        similarity: Number(Number(payload.similarity).toFixed(2)),
        threshold: Number.isFinite(Number(payload.threshold)) ? Number(payload.threshold) : 85,
        cosineSimilarity: Number.isFinite(Number(payload.cosineSimilarity)) ? Number(payload.cosineSimilarity) : null,
        livenessValidated: false,
        faceExecution: {
            engine: "perfect_flow_liveness",
            fallbackUsed: false,
            steps: [{
                provider: "perfect_flow_liveness",
                service: "face_comparison",
                engine: "perfect_flow_liveness",
                attemptRole: "primary",
                status: "accepted",
                quantity: 1,
                occurredAt: new Date()
            }]
        }
    };
}
