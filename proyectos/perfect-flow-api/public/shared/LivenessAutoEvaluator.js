/**
 * Evaluador determinístico de auto-captura de prueba de vida activa para el navegador.
 * Aplica márgenes ligeramente más exigentes que `challengeVerifier.js` del servidor
 * para reducir rechazos falsos, sin sustituir jamás el veredicto definitivo del servidor.
 */

export const AUTO_LIVENESS_DEFAULTS = Object.freeze({
    minFaceScore: 0.72,
    minBrightness: 46,
    maxBrightness: 240,
    minSharpness: 10,
    centerMinWidth: 0.2,
    centerMaxWidth: 0.64,
    centerMinX: 0.28,
    centerMaxX: 0.72,
    centerMinY: 0.22,
    centerMaxY: 0.78,
    centerMaxYaw: 0.16,
    centerMaxRollDeg: 16,
    turnMinYawDelta: 0.15,
    turnWrongDirThreshold: 0.1,
    closerMinIodFactor: 1.18,
    closerMinAreaFactor: 1.32,
    closerMaxWidth: 0.9,
    minHoldMsCenter: 480,
    minHoldMsMotion: 260,
    minCaptureGapMs: 650,
    graceDropMs: 240,
});

function clamp01(value) {
    return value < 0 ? 0 : (value > 1 ? 1 : value);
}

/**
 * Máquina de estados que evalúa cada fotograma detectado por YuNet y decide cuándo
 * el rostro cumple el paso vigente con calidad y estabilidad suficientes para capturar solo.
 */
export class LivenessAutoEvaluator {
    constructor(steps = [], config = {}) {
        this.steps = Array.isArray(steps)
            ? steps.map((item) => (typeof item === "string" ? item : item?.id)).filter(Boolean)
            : [];
        this.cfg = { ...AUTO_LIVENESS_DEFAULTS, ...config };
        this.stepIndex = 0;
        this.baselinePose = null;
        this.holdStartedAt = null;
        this.lastGoodAt = null;
        this.lastCaptureAt = 0;
    }

    get currentStep() {
        return this.steps[this.stepIndex] || null;
    }

    get completed() {
        return this.stepIndex >= this.steps.length;
    }

    /** Registra la captura exitosa del paso activo y avanza al siguiente paso del reto. */
    recordCapture(pose, nowMs = Date.now()) {
        if (this.currentStep === "center" && pose) {
            this.baselinePose = { ...pose };
        }
        this.stepIndex += 1;
        this.holdStartedAt = null;
        this.lastGoodAt = null;
        this.lastCaptureAt = nowMs;
    }

    /** Evalúa una lectura de YuNet + calidad y devuelve estado visual, guía y si procede auto-captura. */
    evaluate(sample, nowMs = Date.now()) {
        const step = this.currentStep;
        if (!step) {
            return {
                state: "done",
                progress: 1,
                readyToCapture: false,
                hint: "Secuencia completada.",
                code: "COMPLETED",
            };
        }

        const faceCount = Number(sample?.faceCount || 0);
        const score = Number(sample?.score || 0);
        const pose = sample?.pose || null;
        const quality = sample?.quality || {};
        const brightness = Number.isFinite(quality.brightness) ? quality.brightness : 120;
        const sharpness = Number.isFinite(quality.sharpness) ? quality.sharpness : 50;

        if (faceCount === 0 || !pose || score < this.cfg.minFaceScore) {
            this.resetHoldIfExpired(nowMs);
            const lowLight = brightness < this.cfg.minBrightness;
            return {
                state: "searching",
                progress: 0,
                readyToCapture: false,
                hint: lowLight
                    ? "No vemos tu rostro. Busca un lugar con más luz."
                    : "Coloca tu rostro dentro del óvalo.",
                code: lowLight ? "LOW_LIGHT" : "NO_FACE",
            };
        }

        if (faceCount > 1) {
            this.resetHold();
            return {
                state: "adjust",
                progress: 0,
                readyToCapture: false,
                hint: "Solo debe aparecer una persona frente a la cámara.",
                code: "MULTIPLE_FACES",
            };
        }

        if (brightness < this.cfg.minBrightness) {
            this.resetHoldIfExpired(nowMs);
            return {
                state: "adjust",
                progress: 0,
                readyToCapture: false,
                hint: "Busca un lugar con más iluminación en tu rostro.",
                code: "LOW_LIGHT",
            };
        }

        if (brightness > this.cfg.maxBrightness) {
            this.resetHoldIfExpired(nowMs);
            return {
                state: "adjust",
                progress: 0,
                readyToCapture: false,
                hint: "Demasiada luz directa. Evita contraluz o reflejos.",
                code: "OVEREXPOSED",
            };
        }

        const stepCheck = this.evaluateStepPose(step, pose);
        if (!stepCheck.ok) {
            this.resetHoldIfExpired(nowMs);
            return {
                state: "adjust",
                progress: stepCheck.partialProgress || 0,
                readyToCapture: false,
                hint: stepCheck.hint,
                code: stepCheck.code,
            };
        }

        if (sharpness < this.cfg.minSharpness) {
            this.resetHoldIfExpired(nowMs);
            return {
                state: "adjust",
                progress: Math.max(0.25, stepCheck.partialProgress || 0),
                readyToCapture: false,
                hint: "Mantente quieto un instante para capturar con nitidez.",
                code: "MOTION_BLUR",
            };
        }

        if (this.lastCaptureAt && nowMs - this.lastCaptureAt < this.cfg.minCaptureGapMs) {
            return {
                state: "aligning",
                progress: 0.2,
                readyToCapture: false,
                hint: "Perfecto, mantén la posición...",
                code: "COOLDOWN",
            };
        }

        if (this.holdStartedAt === null) {
            this.holdStartedAt = nowMs;
        }
        this.lastGoodAt = nowMs;

        const requiredHoldMs = step === "center" ? this.cfg.minHoldMsCenter : this.cfg.minHoldMsMotion;
        const heldMs = Math.max(0, nowMs - this.holdStartedAt);
        const progress = clamp01(0.18 + (heldMs / Math.max(1, requiredHoldMs)) * 0.82);

        if (heldMs >= requiredHoldMs) {
            return {
                state: "locked",
                progress: 1,
                readyToCapture: true,
                hint: "Capturando...",
                code: "READY",
            };
        }

        return {
            state: "locked",
            progress,
            readyToCapture: false,
            hint: "Perfecto, mantente así...",
            code: "HOLDING",
        };
    }

    resetHold() {
        this.holdStartedAt = null;
        this.lastGoodAt = null;
    }

    resetHoldIfExpired(nowMs) {
        if (this.lastGoodAt !== null && nowMs - this.lastGoodAt <= this.cfg.graceDropMs) {
            return;
        }
        this.resetHold();
    }

    evaluateStepPose(step, pose) {
        const cfg = this.cfg;
        if (step === "center") {
            if (pose.faceWidthRatio < cfg.centerMinWidth) {
                return { ok: false, code: "TOO_FAR", hint: "Acércate un poco más a la cámara." };
            }
            if (pose.faceWidthRatio > cfg.centerMaxWidth) {
                return { ok: false, code: "TOO_CLOSE", hint: "Aléjate un poco para centrar tu rostro." };
            }
            if (
                pose.bboxCenterX < cfg.centerMinX ||
                pose.bboxCenterX > cfg.centerMaxX ||
                pose.bboxCenterY < cfg.centerMinY ||
                pose.bboxCenterY > cfg.centerMaxY
            ) {
                return { ok: false, code: "OFF_CENTER", hint: "Centra tu rostro dentro del óvalo." };
            }
            if (Math.abs(pose.rollDeg) > cfg.centerMaxRollDeg) {
                return { ok: false, code: "HEAD_TILTED", hint: "Mantén la cabeza recta mirando al frente." };
            }
            if (Math.abs(pose.yawRatio) > cfg.centerMaxYaw) {
                return { ok: false, code: "NOT_FRONTAL", hint: "Mira directamente al frente de la cámara." };
            }
            return { ok: true, code: "CENTER_OK", partialProgress: 0.4 };
        }

        if (step === "turn_left" || step === "turn_right") {
            const baseYaw = this.baselinePose ? this.baselinePose.yawRatio : 0;
            const deltaYaw = pose.yawRatio - baseYaw;
            // Fotograma crudo sin espejo (mirrored: false): izquierda del usuario -> +deltaYaw, derecha -> -deltaYaw.
            const expectedSign = step === "turn_left" ? 1 : -1;
            const signedDelta = deltaYaw * expectedSign;

            if (pose.faceWidthRatio < 0.14) {
                return { ok: false, code: "TOO_FAR", hint: "Mantén tu rostro cerca del óvalo al girar." };
            }
            if (signedDelta <= -cfg.turnWrongDirThreshold) {
                return {
                    ok: false,
                    code: "WRONG_DIRECTION",
                    hint: step === "turn_left"
                        ? "Gira hacia el otro lado (tu izquierda)."
                        : "Gira hacia el otro lado (tu derecha).",
                };
            }
            if (signedDelta < cfg.turnMinYawDelta) {
                const ratio = clamp01(Math.max(0, signedDelta) / cfg.turnMinYawDelta);
                return {
                    ok: false,
                    code: "TURN_MORE",
                    partialProgress: ratio * 0.55,
                    hint: step === "turn_left"
                        ? "Gira un poco más tu cabeza hacia tu izquierda."
                        : "Gira un poco más tu cabeza hacia tu derecha.",
                };
            }
            return { ok: true, code: "TURN_OK", partialProgress: 0.65 };
        }

        if (step === "closer") {
            const baseIod = this.baselinePose?.interOcularRatio || 0;
            const baseArea = this.baselinePose?.faceAreaRatio || 0;
            const iodFactor = baseIod > 0.001 ? pose.interOcularRatio / baseIod : 0;
            const areaFactor = baseArea > 0.0001 ? pose.faceAreaRatio / baseArea : 0;

            if (pose.faceWidthRatio > cfg.closerMaxWidth) {
                return { ok: false, code: "TOO_CLOSE", hint: "Aléjate apenas un centímetro para ver tu rostro completo." };
            }
            if (
                pose.bboxCenterX < 0.18 ||
                pose.bboxCenterX > 0.82 ||
                pose.bboxCenterY < 0.14 ||
                pose.bboxCenterY > 0.86
            ) {
                return { ok: false, code: "OFF_CENTER", hint: "Acerca tu rostro manteniendo el óvalo centrado." };
            }

            const iodReached = iodFactor >= cfg.closerMinIodFactor;
            const areaReached = areaFactor >= cfg.closerMinAreaFactor;
            if (!iodReached && !areaReached) {
                const iodProgress = clamp01((iodFactor - 1) / Math.max(0.05, cfg.closerMinIodFactor - 1));
                const areaProgress = clamp01((areaFactor - 1) / Math.max(0.05, cfg.closerMinAreaFactor - 1));
                return {
                    ok: false,
                    code: "MOVE_CLOSER",
                    partialProgress: Math.max(iodProgress, areaProgress) * 0.55,
                    hint: "Acerca un poco más tu rostro a la cámara.",
                };
            }
            return { ok: true, code: "CLOSER_OK", partialProgress: 0.65 };
        }

        // Respaldo genérico para pasos adicionales futuros (ej. blink / look_up).
        if (pose.faceWidthRatio < 0.16) {
            return { ok: false, code: "TOO_FAR", hint: "Acerca tu rostro dentro del óvalo." };
        }
        return { ok: true, code: "STEP_OK", partialProgress: 0.5 };
    }
}
