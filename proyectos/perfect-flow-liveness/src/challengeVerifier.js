/**
 * Verificacion del reto activo en servidor + agregacion de anti-spoofing pasivo
 * + consistencia de identidad entre fotogramas (bloquea intercambio a mitad del reto).
 * 100% deterministico en servidor; nunca confia en banderas del cliente.
 */
import { canonicalize5Landmarks } from "./faceAlign.js";

export const SUPPORTED_CHALLENGE_STEPS = Object.freeze([
    "center",
    "turn_left",
    "turn_right",
    "closer",
    "blink",
    "look_up"
]);

export function cosineSimilarity(a, b) {
    if (!a || !b || a.length !== b.length || !a.length) return 0;
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        normA += a[i] * a[i];
        normB += b[i] * b[i];
    }
    const denom = Math.sqrt(normA) * Math.sqrt(normB);
    if (!Number.isFinite(denom) || denom < 1e-12) return 0;
    return Math.max(-1, Math.min(1, dot / denom));
}

/**
 * Convierte similitud coseno de MobileFaceNet / ArcFace (-1..1) a escala 0..100
 * calibrada para comparacion rostro vivo vs fotografia impresa del INE.
 */
export function cosineToPercent(cosine, thresholdCosine = 0.36) {
    if (!Number.isFinite(cosine)) return 0;
    if (cosine <= 0) return 0;
    if (cosine >= thresholdCosine) {
        // Mapea [thresholdCosine .. 0.78] -> [85 .. 99.8]
        const span = Math.max(0.05, 0.78 - thresholdCosine);
        const ratio = Math.min(1, (cosine - thresholdCosine) / span);
        return Number((85 + ratio * 14.8).toFixed(2));
    }
    // Mapea [0 .. thresholdCosine) -> [0 .. 84.9]
    return Number(((cosine / thresholdCosine) * 84.9).toFixed(2));
}

/** Extrae geometria facial de los 5 puntos de YuNet (pose yaw/pitch/roll y escala). */
export function computeFacePoseMetrics(detection, imgWidth, imgHeight, eyeOpenness = null) {
    const [eyeLeftImg, eyeRightImg, nose, mouthLeftImg, mouthRightImg] = canonicalize5Landmarks(detection.landmarks);
    const eyeMidX = (eyeLeftImg[0] + eyeRightImg[0]) / 2;
    const eyeMidY = (eyeLeftImg[1] + eyeRightImg[1]) / 2;
    const mouthMidX = (mouthLeftImg[0] + mouthRightImg[0]) / 2;
    const mouthMidY = (mouthLeftImg[1] + mouthRightImg[1]) / 2;
    const interOcular = Math.hypot(eyeRightImg[0] - eyeLeftImg[0], eyeRightImg[1] - eyeLeftImg[1]);
    const eyeToMouth = Math.hypot(mouthMidX - eyeMidX, mouthMidY - eyeMidY);

    // yawRatio < 0: nariz desplazada hacia la izquierda de la imagen; > 0: hacia la derecha.
    const yawRatio = interOcular > 1 ? (nose[0] - eyeMidX) / interOcular : 0;
    // pitchRatio menor cuando la persona mira hacia arriba (nariz mas cerca de la linea de ojos).
    const pitchRatio = eyeToMouth > 1 ? (nose[1] - eyeMidY) / eyeToMouth : 0.5;
    const rollDeg = Math.atan2(eyeRightImg[1] - eyeLeftImg[1], eyeRightImg[0] - eyeLeftImg[0]) * (180 / Math.PI);

    const bboxCenterX = (detection.bbox.x + detection.bbox.width / 2) / Math.max(1, imgWidth);
    const bboxCenterY = (detection.bbox.y + detection.bbox.height / 2) / Math.max(1, imgHeight);
    const faceWidthRatio = detection.bbox.width / Math.max(1, imgWidth);
    const faceAreaRatio = (detection.bbox.width * detection.bbox.height) / Math.max(1, imgWidth * imgHeight);
    const interOcularRatio = interOcular / Math.max(1, imgWidth);

    return {
        yawRatio: Number(yawRatio.toFixed(4)),
        pitchRatio: Number(pitchRatio.toFixed(4)),
        rollDeg: Number(rollDeg.toFixed(2)),
        bboxCenterX: Number(bboxCenterX.toFixed(4)),
        bboxCenterY: Number(bboxCenterY.toFixed(4)),
        faceWidthRatio: Number(faceWidthRatio.toFixed(4)),
        faceAreaRatio: Number(faceAreaRatio.toFixed(4)),
        interOcularRatio: Number(interOcularRatio.toFixed(4)),
        ...(eyeOpenness !== null ? { eyeOpenness: Number(eyeOpenness.toFixed(4)) } : {})
    };
}

function median(values) {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Evalua la secuencia completa de fotogramas recibidos contra los pasos emitidos por el servidor.
 *
 * @param {object} params
 * @param {string[]} params.challengeSteps - Secuencia emitida por servidor (ej. ["center", "turn_left", "closer"])
 * @param {Array<object>} params.analyzedFrames - Fotogramas ya procesados por ONNX (YuNet + MiniFASNetV2 + ArcFace)
 * @param {boolean} [params.mirrored=false] - Indica si los frames fueron espejados horizontalmente
 * @param {object} [params.thresholds] - Umbrales configurables
 */
export function verifyActiveLivenessChallenge({
    challengeSteps,
    analyzedFrames,
    mirrored = false,
    thresholds = {}
}) {
    const cfg = {
        minFaceScore: thresholds.minFaceScore ?? 0.65,
        maxCenterYaw: thresholds.maxCenterYaw ?? 0.26,
        maxCenterRollDeg: thresholds.maxCenterRollDeg ?? 24,
        minFaceWidthRatio: thresholds.minFaceWidthRatio ?? 0.12,
        minYawDelta: thresholds.minYawDelta ?? 0.11,
        minCloserIodFactor: thresholds.minCloserIodFactor ?? 1.13,
        minCloserAreaFactor: thresholds.minCloserAreaFactor ?? 1.24,
        maxBlinkOpennessFactor: thresholds.maxBlinkOpennessFactor ?? 0.82,
        minLookUpPitchDelta: thresholds.minLookUpPitchDelta ?? 0.06,
        minAntiSpoofMedian: thresholds.minAntiSpoofMedian ?? 0.55,
        minAntiSpoofFloor: thresholds.minAntiSpoofFloor ?? 0.35,
        minConsistencyCosine: thresholds.minConsistencyCosine ?? 0.36,
        minTotalDurationMs: thresholds.minTotalDurationMs ?? 300,
        maxTotalDurationMs: thresholds.maxTotalDurationMs ?? 120000
    };

    const reasons = [];
    if (!Array.isArray(challengeSteps) || challengeSteps.length < 2 || challengeSteps.length > 5) {
        return { passed: false, confidence: 0, antiSpoofScore: 0, challengeVerified: false, consistencySimilarity: 0, reasons: ["INVALID_CHALLENGE_SPEC"], challengeResults: [], referenceFrameIndex: -1 };
    }
    if (!Array.isArray(analyzedFrames) || analyzedFrames.length !== challengeSteps.length) {
        return { passed: false, confidence: 0, antiSpoofScore: 0, challengeVerified: false, consistencySimilarity: 0, reasons: ["FRAME_COUNT_MISMATCH"], challengeResults: [], referenceFrameIndex: -1 };
    }

    // 1. Verificar hashes unicos (bloquea repeticion del mismo fotograma) y orden temporal
    const seenHashes = new Set();
    let prevTs = null;
    for (let i = 0; i < analyzedFrames.length; i++) {
        const frame = analyzedFrames[i];
        if (!frame.sha256 || seenHashes.has(frame.sha256)) {
            reasons.push("DUPLICATE_FRAME_DETECTED");
            break;
        }
        seenHashes.add(frame.sha256);
        if (Number.isFinite(frame.capturedAtMs)) {
            if (prevTs !== null && frame.capturedAtMs < prevTs) {
                reasons.push("NON_MONOTONIC_TIMESTAMPS");
                break;
            }
            prevTs = frame.capturedAtMs;
        }
    }
    const timestamps = analyzedFrames.map(f => f.capturedAtMs).filter(Number.isFinite);
    if (timestamps.length >= 2) {
        const spanMs = timestamps[timestamps.length - 1] - timestamps[0];
        if (spanMs < cfg.minTotalDurationMs) reasons.push("CAPTURE_TOO_FAST");
        if (spanMs > cfg.maxTotalDurationMs) reasons.push("CAPTURE_EXPIRED");
    }

    // 2. Verificar deteccion de un solo rostro claro por fotograma
    const centerIndex = challengeSteps.indexOf("center");
    const baselineIndex = centerIndex >= 0 ? centerIndex : 0;
    const baseline = analyzedFrames[baselineIndex];

    const challengeResults = [];
    for (let i = 0; i < challengeSteps.length; i++) {
        const expectedStep = challengeSteps[i];
        const frame = analyzedFrames[i];
        const stepPassedReasons = [];
        const stepFailReasons = [];

        if (frame.step && frame.step !== expectedStep) {
            stepFailReasons.push("STEP_ORDER_MISMATCH");
        }
        if (frame.faceCount !== 1 || !frame.detection || frame.detection.score < cfg.minFaceScore) {
            stepFailReasons.push(frame.faceCount > 1 ? "MULTIPLE_FACES" : "NO_CLEAR_FACE");
        } else if (!frame.pose) {
            stepFailReasons.push("POSE_UNAVAILABLE");
        } else {
            const p = frame.pose;
            const bp = baseline?.pose;
            if (p.faceWidthRatio < cfg.minFaceWidthRatio) {
                stepFailReasons.push("FACE_TOO_SMALL");
            }
            if (expectedStep === "center") {
                if (Math.abs(p.yawRatio) <= cfg.maxCenterYaw && Math.abs(p.rollDeg) <= cfg.maxCenterRollDeg &&
                    p.bboxCenterX >= 0.15 && p.bboxCenterX <= 0.85 && p.bboxCenterY >= 0.12 && p.bboxCenterY <= 0.88) {
                    stepPassedReasons.push("FRONTAL_CENTERED");
                } else {
                    stepFailReasons.push("NOT_CENTERED_FRONTAL");
                }
            } else if (expectedStep === "turn_left" || expectedStep === "turn_right") {
                if (!bp) {
                    stepFailReasons.push("MISSING_BASELINE");
                } else {
                    const deltaYaw = p.yawRatio - bp.yawRatio;
                    // En camara sin espejo (raw), girar la cabeza a la izquierda del usuario desplaza la nariz
                    // hacia la derecha de la imagen (+deltaYaw). Si el frame viene espejado, es -deltaYaw.
                    const expectedSign = expectedStep === "turn_left"
                        ? (mirrored ? -1 : 1)
                        : (mirrored ? 1 : -1);
                    if (deltaYaw * expectedSign >= cfg.minYawDelta) {
                        stepPassedReasons.push("YAW_SHIFT_CONFIRMED");
                    } else {
                        stepFailReasons.push("HEAD_TURN_NOT_CONFIRMED");
                    }
                }
            } else if (expectedStep === "closer") {
                if (!bp) {
                    stepFailReasons.push("MISSING_BASELINE");
                } else {
                    const iodFactor = p.interOcularRatio / Math.max(0.001, bp.interOcularRatio);
                    const areaFactor = p.faceAreaRatio / Math.max(0.0001, bp.faceAreaRatio);
                    if (iodFactor >= cfg.minCloserIodFactor || areaFactor >= cfg.minCloserAreaFactor) {
                        stepPassedReasons.push("PROXIMITY_INCREASE_CONFIRMED");
                    } else {
                        stepFailReasons.push("CLOSER_NOT_CONFIRMED");
                    }
                }
            } else if (expectedStep === "blink") {
                if (!bp || !Number.isFinite(p.eyeOpenness) || !Number.isFinite(bp.eyeOpenness) || bp.eyeOpenness <= 0) {
                    stepFailReasons.push("BLINK_SIGNAL_UNAVAILABLE");
                } else if (p.eyeOpenness <= bp.eyeOpenness * cfg.maxBlinkOpennessFactor) {
                    stepPassedReasons.push("BLINK_CONFIRMED");
                } else {
                    stepFailReasons.push("BLINK_NOT_CONFIRMED");
                }
            } else if (expectedStep === "look_up") {
                if (!bp) {
                    stepFailReasons.push("MISSING_BASELINE");
                } else if ((bp.pitchRatio - p.pitchRatio) >= cfg.minLookUpPitchDelta) {
                    stepPassedReasons.push("PITCH_UP_CONFIRMED");
                } else {
                    stepFailReasons.push("LOOK_UP_NOT_CONFIRMED");
                }
            } else {
                stepFailReasons.push("UNSUPPORTED_STEP");
            }
        }

        const stepOk = stepFailReasons.length === 0;
        if (!stepOk) reasons.push(`${expectedStep}:${stepFailReasons.join(",")}`);
        challengeResults.push({
            step: expectedStep,
            passed: stepOk,
            faceScore: frame.detection ? Number(frame.detection.score.toFixed(4)) : 0,
            antiSpoofRealScore: frame.antiSpoof ? Number(frame.antiSpoof.realScore.toFixed(4)) : 0,
            pose: frame.pose || null,
            reasons: stepOk ? stepPassedReasons : stepFailReasons
        });
    }

    const challengeVerified = reasons.length === 0 && challengeResults.every(item => item.passed);

    // 3. Evaluacion anti-spoofing pasivo (MiniFASNetV2 sobre todos los frames con rostro)
    const spoofScores = analyzedFrames
        .filter(f => f.antiSpoof && Number.isFinite(f.antiSpoof.realScore))
        .map(f => f.antiSpoof.realScore);
    const antiSpoofMedian = spoofScores.length === analyzedFrames.length ? median(spoofScores) : 0;
    const antiSpoofMin = spoofScores.length === analyzedFrames.length ? Math.min(...spoofScores) : 0;
    const antiSpoofPassed = spoofScores.length === analyzedFrames.length &&
        antiSpoofMedian >= cfg.minAntiSpoofMedian &&
        antiSpoofMin >= cfg.minAntiSpoofFloor;
    if (!antiSpoofPassed) reasons.push("PASSIVE_ANTISPOOF_REJECTED");

    // 4. Consistencia de identidad entre el fotograma frontal y los demas pasos (bloquea swap)
    let minConsistencyCosine = 1;
    let consistencyChecked = false;
    if (baseline?.embedding) {
        for (let i = 0; i < analyzedFrames.length; i++) {
            if (i === baselineIndex) continue;
            const other = analyzedFrames[i];
            if (!other?.embedding) {
                minConsistencyCosine = 0;
                consistencyChecked = true;
                break;
            }
            const sim = cosineSimilarity(baseline.embedding, other.embedding);
            if (sim < minConsistencyCosine) minConsistencyCosine = sim;
            consistencyChecked = true;
        }
    } else {
        minConsistencyCosine = 0;
    }
    const consistencyPassed = consistencyChecked && minConsistencyCosine >= cfg.minConsistencyCosine;
    if (!consistencyPassed) reasons.push("CROSS_FRAME_IDENTITY_MISMATCH");

    const passed = challengeVerified && antiSpoofPassed && consistencyPassed && reasons.length === 0;

    // Confianza combinada 0..100 compatible con el contrato de StandaloneLivenessService (>= 80 para aprobar)
    const spoofPct = Math.max(0, Math.min(100, antiSpoofMedian * 100));
    const consistencyPct = cosineToPercent(minConsistencyCosine, cfg.minConsistencyCosine);
    const challengePct = challengeResults.length
        ? (challengeResults.filter(r => r.passed).length / challengeResults.length) * 100
        : 0;
    let confidence = Number((spoofPct * 0.55 + challengePct * 0.25 + consistencyPct * 0.20).toFixed(2));
    if (passed && confidence < 82) {
        // Si paso reto activo + anti-spoofing + consistencia, calibrar dentro de [82..99.5]
        const bonus = Math.min(17.5, ((antiSpoofMedian - cfg.minAntiSpoofMedian) / Math.max(0.05, 1 - cfg.minAntiSpoofMedian)) * 17.5);
        confidence = Number((82 + Math.max(0, bonus)).toFixed(2));
    }
    if (!passed && confidence >= 80) {
        confidence = 74.5;
    }

    return {
        passed,
        confidence,
        antiSpoofScore: Number((antiSpoofMedian * 100).toFixed(2)),
        antiSpoofMinScore: Number((antiSpoofMin * 100).toFixed(2)),
        challengeVerified,
        consistencySimilarity: Number(minConsistencyCosine.toFixed(4)),
        challengeResults,
        reasons,
        referenceFrameIndex: baseline?.detection ? baselineIndex : -1
    };
}
