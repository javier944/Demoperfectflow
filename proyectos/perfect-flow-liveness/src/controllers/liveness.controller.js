import { decodeImageInput } from "../services/imageValidation.service.js";
import { SUPPORTED_CHALLENGE_STEPS, verifyActiveLivenessChallenge } from "../challengeVerifier.js";

const JSON_HEADERS = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
};

/** Consulta disponibilidad de modelos ONNX locales del microservicio de liveness. */
export const getHealth = async (req, res, { faceEngine }) => {
    try {
        const models = typeof faceEngine.checkModelsAvailable === "function"
            ? await faceEngine.checkModelsAvailable()
            : { detector: true, antiSpoof: true, recognizer: true, allReady: true };
        res.writeHead(models.allReady ? 200 : 503, JSON_HEADERS);
        return res.end(JSON.stringify({
            ok: models.allReady,
            service: "perfect-flow-liveness",
            runtime: "nodejs",
            engine: "perfect_flow_liveness_onnx",
            models
        }));
    } catch (error) {
        console.error("PERFECT_FLOW_LIVENESS_HEALTH_ERROR", { type: error?.name || "Error" });
        res.writeHead(503, JSON_HEADERS);
        return res.end(JSON.stringify({
            ok: false,
            service: "perfect-flow-liveness",
            runtime: "nodejs",
            engine: "perfect_flow_liveness_onnx",
            code: "LIVENESS_HEALTH_ERROR",
            message: "No fue posible verificar la disponibilidad de los modelos ONNX."
        }));
    }
};

/** Ejecuta verificación pasiva anti-spoofing + reto activo + consistencia de identidad sobre fotogramas. */
export const verifyLiveness = async (req, res, { body, faceEngine, env }) => {
    try {
        const steps = Array.isArray(body?.challengeSteps) ? body.challengeSteps : [];
        const rawFrames = Array.isArray(body?.frames) ? body.frames : [];
        if (steps.length < 2 || steps.length > 5 || !steps.every((step) => SUPPORTED_CHALLENGE_STEPS.includes(step))) {
            res.writeHead(400, JSON_HEADERS);
            return res.end(JSON.stringify({
                success: false,
                code: "INVALID_CHALLENGE_STEPS",
                message: "Secuencia de reto activo inválida."
            }));
        }
        if (rawFrames.length !== steps.length) {
            res.writeHead(400, JSON_HEADERS);
            return res.end(JSON.stringify({
                success: false,
                code: "INVALID_LIVENESS_FRAMES",
                message: "La cantidad de fotogramas no coincide con la secuencia del reto."
            }));
        }

        const decodedFrames = rawFrames.map((item, idx) => {
            const img = decodeImageInput(item, `fotograma ${idx + 1}`);
            const ts = item?.capturedAt !== undefined ? Date.parse(item.capturedAt) : NaN;
            return {
                step: typeof item?.step === "string" ? item.step : steps[idx],
                capturedAtMs: Number.isFinite(ts) ? ts : null,
                ...img
            };
        });

        const analyzedFrames = [];
        for (const frame of decodedFrames) {
            const analyzed = await faceEngine.analyzeLivenessFrame(frame.bytes, {
                step: frame.step,
                sha256: frame.sha256,
                capturedAtMs: frame.capturedAtMs
            });
            analyzedFrames.push(analyzed);
        }

        const verdict = verifyActiveLivenessChallenge({
            challengeSteps: steps,
            analyzedFrames,
            mirrored: body?.mirrored === true,
            thresholds: {
                minAntiSpoofMedian: Number(env.PERFECT_FLOW_ANTISPOOF_MEDIAN_MIN || 0.55),
                minAntiSpoofFloor: Number(env.PERFECT_FLOW_ANTISPOOF_FLOOR_MIN || 0.35),
                minConsistencyCosine: Number(env.PERFECT_FLOW_LIVENESS_CONSISTENCY_MIN || 0.36)
            }
        });

        res.writeHead(200, JSON_HEADERS);
        return res.end(JSON.stringify({
            success: true,
            engine: "perfect_flow_liveness_onnx",
            modelsUsed: [
                "face_detection_yunet_2023mar.onnx",
                "2.7_80x80_MiniFASNetV2.onnx",
                "w600k_mbf.onnx"
            ],
            passed: verdict.passed,
            status: verdict.passed ? "SUCCEEDED" : "FAILED",
            confidence: verdict.confidence,
            antiSpoofScore: verdict.antiSpoofScore,
            antiSpoofMinScore: verdict.antiSpoofMinScore,
            challengeVerified: verdict.challengeVerified,
            consistencySimilarity: verdict.consistencySimilarity,
            challengeResults: verdict.challengeResults,
            reasons: verdict.reasons,
            referenceFrameIndex: verdict.referenceFrameIndex
        }));
    } catch (error) {
        const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
        const code = typeof error?.code === "string" ? error.code : "LIVENESS_ENGINE_ERROR";
        if (status >= 500) {
            console.error("PERFECT_FLOW_LIVENESS_ERROR", { code, type: error?.name || "Error" });
        }
        res.writeHead(status, JSON_HEADERS);
        return res.end(JSON.stringify({
            success: false,
            code,
            message: status >= 500 ? "Error interno al procesar la verificación facial." : error.message
        }));
    }
};

/** Compara 1:1 dos rostros (rostro vivo vs foto INE) mediante embeddings MobileFaceNet ONNX. */
export const compareFaces = async (req, res, { body, faceEngine }) => {
    try {
        const source = decodeImageInput(body?.sourceImage, "imagen origen");
        const target = decodeImageInput(body?.targetImage, "imagen objetivo");
        const comparison = await faceEngine.compareFaces(source.bytes, target.bytes);
        res.writeHead(200, JSON_HEADERS);
        return res.end(JSON.stringify({
            success: true,
            engine: "perfect_flow_liveness_onnx",
            modelsUsed: [
                "face_detection_yunet_2023mar.onnx",
                "w600k_mbf.onnx"
            ],
            match: comparison.match === true,
            similarity: comparison.similarity,
            threshold: comparison.threshold,
            cosineSimilarity: comparison.cosineSimilarity,
            cosineThreshold: comparison.cosineThreshold,
            facesDetected: comparison.facesDetected,
            reason: comparison.reason
        }));
    } catch (error) {
        const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
        const code = typeof error?.code === "string" ? error.code : "LIVENESS_ENGINE_ERROR";
        if (status >= 500) {
            console.error("PERFECT_FLOW_LIVENESS_ERROR", { code, type: error?.name || "Error" });
        }
        res.writeHead(status, JSON_HEADERS);
        return res.end(JSON.stringify({
            success: false,
            code,
            message: status >= 500 ? "Error interno al procesar la verificación facial." : error.message
        }));
    }
};
