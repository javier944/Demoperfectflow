/**
 * Componente reutilizable de captura automática de prueba de vida activa (sin botones).
 * Ejecuta YuNet ONNX localmente en un Web Worker para guiar y auto-capturar cada paso
 * con controles de iluminación, nitidez y estabilidad; la verificación definitiva se
 * realiza siempre en el servidor (YuNet + MiniFASNetV2 + MobileFaceNet).
 */
import { LivenessAutoEvaluator } from "./LivenessAutoEvaluator.js";
import { LivenessFaceDetector } from "./LivenessFaceDetector.js";

const SVG_NS = "http://www.w3.org/2000/svg";
// Perímetro de la elipse vertical rx=98, ry=132 comenzando arriba (12 en punto).
const OVAL_RING_PATH = "M 110 13 A 98 132 0 0 1 110 277 A 98 132 0 0 1 110 13";
const OVAL_RING_PERIMETER = 726.52;

const DEFAULT_STEP_COPY = Object.freeze({
    center: {
        title: "Mira al frente",
        instruction: "Centra tu rostro dentro del óvalo; capturaremos en automático."
    },
    turn_left: {
        title: "Gira a tu izquierda",
        instruction: "Gira suavemente tu cabeza hacia tu izquierda sin salir del óvalo."
    },
    turn_right: {
        title: "Gira a tu derecha",
        instruction: "Gira suavemente tu cabeza hacia tu derecha sin salir del óvalo."
    },
    closer: {
        title: "Acércate a la cámara",
        instruction: "Acerca tu rostro al óvalo mirando al frente."
    },
    blink: {
        title: "Parpadea",
        instruction: "Cierra y abre los ojos suavemente dentro del óvalo."
    }
});

const STEP_BADGES = Object.freeze({
    center: "FRONTAL",
    turn_left: "IZQUIERDA",
    turn_right: "DERECHA",
    closer: "ACERCAR",
    blink: "PARPADEO"
});

function captureCanvasFrame(video, maxDim = 720, quality = 0.86) {
    const videoWidth = video.videoWidth || 640;
    const videoHeight = video.videoHeight || 480;
    const scale = Math.min(1, maxDim / Math.max(videoWidth, videoHeight));
    const width = Math.max(64, Math.round(videoWidth * scale));
    const height = Math.max(64, Math.round(videoHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: false });
    if (!ctx) throw new Error("No se pudo preparar la captura de imagen.");
    // Captura directa sin espejar (mirrored: false) para evaluación determinística en servidor.
    ctx.drawImage(video, 0, 0, width, height);
    const dataUrl = canvas.toDataURL("image/jpeg", quality);
    const base64 = dataUrl.split(",")[1] || "";
    if (!base64) throw new Error("No se pudo obtener el fotograma de la cámara.");
    return { mimeType: "image/jpeg", base64 };
}

function createSvgElement(tag, attrs = {}) {
    const node = document.createElementNS
        ? document.createElementNS(SVG_NS, tag)
        : document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) {
        node.setAttribute?.(key, String(value));
    }
    return node;
}

function createDirectionalCue() {
    const cue = document.createElement("div");
    cue.className = "pf-internal-liveness__cue";
    cue.setAttribute("aria-hidden", "true");

    const leftArrow = createSvgElement("svg", {
        class: "pf-internal-liveness__arrow pf-internal-liveness__arrow--left",
        viewBox: "0 0 36 36",
        fill: "none"
    });
    leftArrow.appendChild(createSvgElement("path", {
        d: "M22 8L12 18L22 28",
        stroke: "currentColor",
        "stroke-width": "3.5",
        "stroke-linecap": "round",
        "stroke-linejoin": "round"
    }));

    const rightArrow = createSvgElement("svg", {
        class: "pf-internal-liveness__arrow pf-internal-liveness__arrow--right",
        viewBox: "0 0 36 36",
        fill: "none"
    });
    rightArrow.appendChild(createSvgElement("path", {
        d: "M14 8L24 18L14 28",
        stroke: "currentColor",
        "stroke-width": "3.5",
        "stroke-linecap": "round",
        "stroke-linejoin": "round"
    }));

    const pulseRing = document.createElement("span");
    pulseRing.className = "pf-internal-liveness__closer-pulse";

    cue.append(leftArrow, rightArrow, pulseRing);
    return cue;
}

/**
 * Componente de captura biométrica automática con ciclo constructor -> render(container) -> updateStep -> destroy.
 */
export class InternalLivenessCapture {
    constructor({
        challengeToken,
        steps = [],
        expiresAt = null,
        onComplete,
        onCancel,
        onError,
        getUserMedia = (constraints) => navigator.mediaDevices.getUserMedia(constraints),
        createDetector = () => new LivenessFaceDetector(),
        detectIntervalMs = 80,
        transitionDelayMs = 550,
        fallbackStepDelayMs = 2600,
        evaluatorConfig = {},
        now = () => Date.now(),
        captureFrame = captureCanvasFrame
    }) {
        this.challengeToken = challengeToken;
        this.expiresAt = expiresAt;
        this.onComplete = onComplete;
        this.onCancel = onCancel;
        this.onError = onError;
        this.getUserMedia = getUserMedia;
        this.createDetector = createDetector;
        this.detectIntervalMs = detectIntervalMs;
        this.transitionDelayMs = transitionDelayMs;
        this.fallbackStepDelayMs = fallbackStepDelayMs;
        this.now = now;
        this.captureFrame = captureFrame;

        this.active = false;
        this.stream = null;
        this.detector = null;
        this.stepIndex = 0;
        this.capturing = false;
        this.loopTimer = null;
        this.fallbackTimer = null;
        this.transitionTimer = null;
        this.frames = [];
        this.host = null;
        this.consecutiveDetectErrors = 0;
        this.usingFallback = false;

        this.normalizedSteps = (Array.isArray(steps) ? steps : []).map((item) => {
            const id = typeof item === "string" ? item : item?.id;
            const fallback = DEFAULT_STEP_COPY[id] || {
                title: "Sigue la indicación",
                instruction: "Mantén tu rostro visible dentro del óvalo."
            };
            return {
                id,
                title: (typeof item === "object" && item?.title) || fallback.title,
                instruction: (typeof item === "object" && item?.instruction) || fallback.instruction
            };
        });

        this.evaluator = new LivenessAutoEvaluator(this.normalizedSteps, evaluatorConfig);

        this.root = document.createElement("div");
        this.root.className = "pf-internal-liveness";

        this.progressBar = document.createElement("ol");
        this.progressBar.className = "pf-internal-liveness__steps";
        this.stepPills = this.normalizedSteps.map((step, idx) => {
            const pill = document.createElement("li");
            pill.className = "pf-internal-liveness__pill";
            pill.textContent = `${idx + 1}. ${STEP_BADGES[step.id] || step.title}`;
            this.progressBar.appendChild(pill);
            return pill;
        });

        this.promptBox = document.createElement("div");
        this.promptBox.className = "pf-internal-liveness__prompt";
        this.stepCounter = document.createElement("span");
        this.stepCounter.className = "pf-internal-liveness__counter";
        this.stepTitle = document.createElement("h3");
        this.stepTitle.className = "pf-internal-liveness__title";
        this.stepInstruction = document.createElement("p");
        this.stepInstruction.className = "pf-internal-liveness__instruction";
        this.promptBox.append(this.stepCounter, this.stepTitle, this.stepInstruction);

        this.stage = document.createElement("div");
        this.stage.className = "pf-internal-liveness__stage";
        this.stage.dataset.state = "loading";

        this.video = document.createElement("video");
        this.video.className = "pf-internal-liveness__video";
        this.video.autoplay = true;
        this.video.playsInline = true;
        this.video.muted = true;
        this.video.setAttribute("playsinline", "");
        this.video.setAttribute("muted", "");

        this.overlay = document.createElement("div");
        this.overlay.className = "pf-internal-liveness__overlay";
        this.overlay.setAttribute("aria-hidden", "true");

        this.oval = document.createElement("div");
        this.oval.className = "pf-internal-liveness__oval";

        this.ringSvg = createSvgElement("svg", {
            class: "pf-internal-liveness__ring",
            viewBox: "0 0 220 290",
            fill: "none"
        });
        this.ringTrack = createSvgElement("path", {
            class: "pf-internal-liveness__ring-track",
            d: OVAL_RING_PATH
        });
        this.ringFill = createSvgElement("path", {
            class: "pf-internal-liveness__ring-fill",
            d: OVAL_RING_PATH,
            "stroke-dasharray": String(OVAL_RING_PERIMETER),
            "stroke-dashoffset": String(OVAL_RING_PERIMETER)
        });
        this.ringSvg.append(this.ringTrack, this.ringFill);
        this.oval.appendChild(this.ringSvg);

        this.directionalCue = createDirectionalCue();
        this.overlay.append(this.oval, this.directionalCue);

        this.statusBanner = document.createElement("div");
        this.statusBanner.className = "pf-internal-liveness__banner";
        this.statusBanner.setAttribute("role", "status");
        this.statusBanner.setAttribute("aria-live", "polite");
        this.statusBanner.textContent = "Iniciando cámara frontal...";

        this.stage.append(this.video, this.overlay, this.statusBanner);

        this.autoNote = document.createElement("p");
        this.autoNote.className = "pf-internal-liveness__auto-note";
        this.autoNote.textContent = "Captura automática activa: solo sigue las indicaciones, no necesitas presionar ningún botón.";

        this.root.append(this.progressBar, this.promptBox, this.stage, this.autoNote);
    }

    /** Coloca el componente en el contenedor recibido e inicia cámara y detector en paralelo. */
    render(container) {
        this.host = container;
        this.active = true;
        this.host.replaceChildren(this.root);
        this.updateStep(0);
        this.setProgress(0);
        void this.startCameraAndDetector();
        return this;
    }

    /** Actualiza indicador de paso, título, instrucción y señalización direccional. */
    updateStep(index) {
        this.stepIndex = index;
        const current = this.normalizedSteps[this.stepIndex];
        if (!current) return;
        this.stepPills.forEach((pill, idx) => {
            pill.dataset.state = idx < this.stepIndex ? "done" : (idx === this.stepIndex ? "active" : "pending");
        });
        this.stepCounter.textContent = `Paso ${this.stepIndex + 1} de ${this.normalizedSteps.length}`;
        this.stepTitle.textContent = current.title;
        this.stepInstruction.textContent = current.instruction;
        this.stage.dataset.step = current.id;
        this.setProgress(0);
    }

    /** Actualiza el anillo circular de progreso (0..1) y el estado visual del óvalo. */
    setProgress(progress, visualState = null) {
        const clamped = Math.max(0, Math.min(1, Number(progress) || 0));
        const offset = Number((OVAL_RING_PERIMETER * (1 - clamped)).toFixed(2));
        this.ringFill.setAttribute?.("stroke-dashoffset", String(offset));
        if (visualState) {
            this.stage.dataset.state = visualState;
        }
    }

    /** Solicita acceso a la cámara frontal e inicializa el detector YuNet en paralelo. */
    async startCameraAndDetector() {
        try {
            if (!this.normalizedSteps.length || !this.challengeToken) {
                throw new Error("Reto de prueba de vida incompleto.");
            }
            this.statusBanner.textContent = "Iniciando cámara y detección automática...";

            const detectorInstance = this.createDetector();
            this.detector = detectorInstance;
            const detectorPromise = detectorInstance
                .init()
                .then(() => ({ ok: true }))
                .catch(() => ({ ok: false }));

            this.stream = await this.getUserMedia({
                video: {
                    facingMode: { ideal: "user" },
                    width: { ideal: 720 },
                    height: { ideal: 960 }
                },
                audio: false
            });
            if (!this.active) {
                this.stopResources();
                return;
            }
            this.video.srcObject = this.stream;
            await this.video.play();
            if (!this.active) {
                this.stopResources();
                return;
            }

            this.statusBanner.textContent = "Preparando detección automática...";
            const detectorStatus = await detectorPromise;
            if (!this.active) {
                this.stopResources();
                return;
            }

            if (detectorStatus.ok) {
                this.stage.dataset.state = "searching";
                this.statusBanner.textContent = "Coloca tu rostro dentro del óvalo.";
                this.scheduleNextDetection(50);
            } else {
                this.detector?.destroy?.();
                this.detector = null;
                this.startTimedAutoFallback();
            }
        } catch (error) {
            if (!this.active) return;
            this.destroy();
            this.onError?.(error);
        }
    }

    scheduleNextDetection(delayMs = this.detectIntervalMs) {
        if (!this.active || this.capturing || this.usingFallback) return;
        clearTimeout(this.loopTimer);
        this.loopTimer = setTimeout(() => {
            void this.detectTick();
        }, delayMs);
    }

    /** Ejecuta un ciclo de detección local YuNet y dispara auto-captura cuando el paso es estable. */
    async detectTick() {
        if (!this.active || this.capturing || !this.stream || !this.detector) return;
        if (this.expiresAt && this.now() >= this.expiresAt) {
            this.destroy();
            this.onCancel?.();
            return;
        }
        try {
            const sample = await this.detector.detectVideoFrame(this.video);
            if (!this.active || this.capturing) return;
            this.consecutiveDetectErrors = 0;

            const evaluation = this.evaluator.evaluate(sample, this.now());
            this.statusBanner.textContent = evaluation.hint;
            this.setProgress(evaluation.progress, evaluation.state);

            if (evaluation.readyToCapture) {
                await this.captureCurrentStep(sample.pose);
                return;
            }
        } catch {
            if (!this.active || this.capturing) return;
            this.consecutiveDetectErrors += 1;
            if (this.consecutiveDetectErrors >= 5) {
                this.detector?.destroy?.();
                this.detector = null;
                this.startTimedAutoFallback();
                return;
            }
        }
        this.scheduleNextDetection();
    }

    /** Respaldo automático sin botones si el navegador no soporta WASM/Worker. */
    startTimedAutoFallback() {
        if (!this.active || this.usingFallback) return;
        this.usingFallback = true;
        this.autoNote.textContent = "Captura automática por tiempo activa: sigue cada indicación sin presionar botones.";
        this.runFallbackStepCountdown();
    }

    runFallbackStepCountdown() {
        if (!this.active || this.capturing || !this.usingFallback) return;
        if (this.expiresAt && this.now() >= this.expiresAt) {
            this.destroy();
            this.onCancel?.();
            return;
        }
        const totalMs = Math.max(900, this.fallbackStepDelayMs);
        const startedAt = this.now();
        this.stage.dataset.state = "aligning";

        const tick = () => {
            if (!this.active || this.capturing || !this.usingFallback) return;
            const elapsed = this.now() - startedAt;
            const ratio = Math.min(1, elapsed / totalMs);
            const remainingSec = Math.max(1, Math.ceil((totalMs - elapsed) / 1000));
            this.setProgress(ratio, ratio >= 0.6 ? "locked" : "aligning");
            if (elapsed >= totalMs) {
                this.statusBanner.textContent = "Capturando...";
                void this.captureCurrentStep(null);
                return;
            }
            this.statusBanner.textContent = `Mantén la posición... captura automática en ${remainingSec} s`;
            this.fallbackTimer = setTimeout(tick, 180);
        };

        this.fallbackTimer = setTimeout(tick, 120);
    }

    /** Captura automáticamente el fotograma del paso activo y envía al completar la secuencia. */
    async captureCurrentStep(pose = null) {
        if (!this.active || this.capturing || !this.stream) return;
        if (this.expiresAt && this.now() >= this.expiresAt) {
            this.destroy();
            this.onCancel?.();
            return;
        }

        this.capturing = true;
        clearTimeout(this.loopTimer);
        clearTimeout(this.fallbackTimer);
        this.setProgress(1, "captured");
        this.oval.dataset.flash = "true";

        try {
            globalThis.navigator?.vibrate?.(35);
        } catch {
            // La vibración háptica es opcional.
        }

        try {
            const current = this.normalizedSteps[this.stepIndex];
            const frame = this.captureFrame(this.video);
            const capturedAtMs = this.now();
            this.frames.push({
                step: current.id,
                mimeType: frame.mimeType,
                base64: frame.base64,
                capturedAt: new Date(capturedAtMs).toISOString()
            });
            this.evaluator.recordCapture(pose, capturedAtMs);

            const nextIndex = this.stepIndex + 1;
            if (nextIndex >= this.normalizedSteps.length) {
                this.stepPills.forEach((pill) => {
                    pill.dataset.state = "done";
                });
                this.statusBanner.textContent = "Fotogramas capturados. Verificando en servidor...";
                this.stopResources();
                this.active = false;
                await this.onComplete?.({
                    challengeToken: this.challengeToken,
                    frames: this.frames,
                    mirrored: false
                });
                return;
            }

            this.updateStep(nextIndex);
            this.statusBanner.textContent = `Paso ${nextIndex} registrado. ${this.normalizedSteps[nextIndex].title}...`;
            this.transitionTimer = setTimeout(() => {
                if (!this.active) return;
                delete this.oval.dataset.flash;
                this.capturing = false;
                if (this.usingFallback) {
                    this.runFallbackStepCountdown();
                } else {
                    this.stage.dataset.state = "searching";
                    this.scheduleNextDetection(40);
                }
            }, this.transitionDelayMs);
        } catch (error) {
            this.destroy();
            this.onError?.(error);
        }
    }

    /** Detiene cámara, temporizadores y worker de detección facial. */
    stopResources() {
        clearTimeout(this.loopTimer);
        clearTimeout(this.fallbackTimer);
        clearTimeout(this.transitionTimer);
        this.loopTimer = null;
        this.fallbackTimer = null;
        this.transitionTimer = null;

        if (this.detector) {
            try {
                this.detector.destroy();
            } catch {
                // Ignora errores al liberar el worker.
            }
            this.detector = null;
        }

        if (this.stream) {
            for (const track of this.stream.getTracks()) {
                try {
                    track.stop();
                } catch {
                    // Ignora pistas ya liberadas por el navegador.
                }
            }
            this.stream = null;
        }
        try {
            this.video.srcObject = null;
        } catch {
            // Ignora entornos sintéticos sin srcObject mutable.
        }
    }

    /** Desmonta el componente y libera los recursos multimedia y WASM. */
    destroy = () => {
        if (!this.active) return;
        this.active = false;
        this.stopResources();
        if (this.host) {
            this.host.replaceChildren();
        }
    };
}

/** Monta la captura biométrica automática en el contenedor indicado y devuelve la función de limpieza. */
export function mountInternalLivenessCapture(host, options) {
    const capture = new InternalLivenessCapture(options);
    capture.render(host);
    return capture.destroy;
}
