/**
 * Cliente del Web Worker local de detección facial YuNet ONNX (/shared/liveness/worker.js).
 * Extrae fotogramas crudos sin espejo desde un <video> hacia un lienzo reutilizable y
 * transfiere el búfer RGBA sin copia al worker para mantener la interfaz fluida.
 */

const YUNET_MAX_SIDE = 640;

export class LivenessFaceDetector {
    constructor({ assetBase = "/shared/liveness/", workerUrl = "/shared/liveness/worker.js", initTimeoutMs = 25000 } = {}) {
        this.assetBase = assetBase;
        this.workerUrl = workerUrl;
        this.initTimeoutMs = initTimeoutMs;
        this.worker = null;
        this.ready = false;
        this.disposed = false;
        this.requestSeq = 0;
        this.pending = new Map();
        this.canvas = null;
        this.ctx = null;
    }

    /** Inicia el Web Worker y espera a que cargue onnxruntime-web + face_detection_yunet_2023mar.onnx. */
    async init() {
        if (this.disposed) throw new Error("El detector fue detenido.");
        if (this.ready && this.worker) return;
        if (typeof globalThis.Worker !== "function") {
            throw new Error("Web Workers no disponibles en este navegador.");
        }

        const worker = new globalThis.Worker(this.workerUrl, { type: "classic" });
        this.worker = worker;

        await new Promise((resolve, reject) => {
            let settled = false;
            const finish = (err) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (err) reject(err);
                else resolve();
            };

            const timer = setTimeout(() => {
                finish(new Error("El detector facial tardó demasiado en iniciar."));
            }, this.initTimeoutMs);

            worker.onmessage = (event) => {
                const msg = event.data || {};
                if (msg.type === "ready") {
                    this.ready = true;
                    finish(null);
                    return;
                }
                if (msg.type === "error") {
                    finish(new Error(msg.message || "Error al inicializar detección facial."));
                    return;
                }
                if (msg.type === "result" || msg.type === "detect-error") {
                    const entry = this.pending.get(msg.id);
                    if (!entry) return;
                    this.pending.delete(msg.id);
                    clearTimeout(entry.timer);
                    if (msg.type === "result") entry.resolve(msg);
                    else entry.reject(new Error(msg.message || "Error al analizar fotograma."));
                }
            };

            worker.onerror = () => {
                finish(new Error("No se pudo ejecutar el worker local de detección facial."));
                this.rejectAllPending(new Error("El detector facial dejó de responder."));
            };

            worker.postMessage({ type: "init", assetBase: this.assetBase });
        });
    }

    /** Analiza el fotograma actual del elemento <video> y devuelve pose y calidad facial. */
    async detectVideoFrame(video, { scoreThreshold = 0.6, timeoutMs = 6000 } = {}) {
        if (this.disposed || !this.ready || !this.worker) {
            throw new Error("El detector facial no está listo.");
        }
        const videoWidth = video?.videoWidth || 0;
        const videoHeight = video?.videoHeight || 0;
        if (videoWidth < 32 || videoHeight < 32) {
            return { faceCount: 0, score: 0, pose: null, quality: { brightness: 0, sharpness: 0 } };
        }

        const scale = Math.min(YUNET_MAX_SIDE / videoWidth, YUNET_MAX_SIDE / videoHeight);
        const scaledW = Math.max(1, Math.min(YUNET_MAX_SIDE, Math.round(videoWidth * scale)));
        const scaledH = Math.max(1, Math.min(YUNET_MAX_SIDE, Math.round(videoHeight * scale)));

        if (!this.canvas) {
            this.canvas = document.createElement("canvas");
        }
        if (this.canvas.width !== scaledW || this.canvas.height !== scaledH) {
            this.canvas.width = scaledW;
            this.canvas.height = scaledH;
            this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
        }
        if (!this.ctx) {
            throw new Error("No se pudo preparar el lienzo de análisis.");
        }

        // Dibuja fotograma crudo sin espejo (mirrored: false) igual que la captura final al servidor.
        this.ctx.drawImage(video, 0, 0, scaledW, scaledH);
        const imageData = this.ctx.getImageData(0, 0, scaledW, scaledH);
        const buffer = imageData.data.buffer;

        const id = ++this.requestSeq;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error("Tiempo agotado analizando el fotograma."));
            }, timeoutMs);
            this.pending.set(id, { resolve, reject, timer });
            this.worker.postMessage(
                { type: "detect", id, rgba: buffer, width: scaledW, height: scaledH, scoreThreshold },
                [buffer],
            );
        });
    }

    rejectAllPending(error) {
        for (const [id, entry] of this.pending.entries()) {
            clearTimeout(entry.timer);
            entry.reject(error);
            this.pending.delete(id);
        }
    }

    /** Detiene el worker y libera memoria de sesión ONNX y lienzo. */
    destroy() {
        if (this.disposed) return;
        this.disposed = true;
        this.ready = false;
        this.rejectAllPending(new Error("Detector detenido."));
        if (this.worker) {
            try {
                this.worker.postMessage({ type: "dispose" });
            } catch {
                // Ignora si el worker ya estaba cerrado.
            }
            try {
                this.worker.terminate();
            } catch {
                // Ignora errores de cierre del navegador.
            }
            this.worker = null;
        }
        this.ctx = null;
        this.canvas = null;
    }
}
