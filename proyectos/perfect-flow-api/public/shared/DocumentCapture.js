import { prepareDocumentPhoto, rotateDocumentImage, rotateDocumentImage180 } from "./DocumentPhoto.js";
import { loadDocumentOpenCV } from "./DocumentOpenCV.js";
import { selectDocumentPhoto } from "./DocumentBurst.js";
import { documentOcrBudgetMs } from "./DocumentLocalOcr.js";

const imageTypes = new Set(["image/jpeg", "image/png"]);
const maxImageBytes = 2 * 1024 * 1024;
const maxCameraSide = 4096;
const maxCameraPixels = 16 * 1024 * 1024;
const maxCameraBytes = 16 * 1024 * 1024;
const burstLimit = 3;
const nativeBurstBudgetMs = 3000;
const nativeShotTimeoutMs = 2400;
const frameWaitMs = 360;
const frameSpacingMs = 100;
// Mismo límite de trabajo del escáner final; evita mantener tres capturas 4K
// completas en memoria sin ganar detalle sobre el resultado.
const maxCandidatePixels = 10 * 1024 * 1024;
const localReviewBudgetMs = documentOcrBudgetMs;
const defaultSides = [
    { key: "frontImage", label: "Frente del INE" },
    { key: "backImage", label: "Reverso del INE" }
];

const node = (tag, text = "", className) => {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    return element;
};

const action = (text, className, handler) => {
    const button = node("button", text, className);
    button.type = "button";
    button.onclick = handler;
    return button;
};

const stopStream = stream => {
    for (const track of stream?.getTracks?.() || []) track.stop();
};

/** La opción de archivos es exclusiva de los servicios que admiten documentos existentes. */
export async function readDocumentImage(file) {
    if (!file || !imageTypes.has(file.type) || !file.size || file.size > maxImageBytes) {
        throw new Error("Selecciona una imagen JPG o PNG de hasta 2 MB.");
    }
    const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    const valid = file.type === "image/jpeg" ? head[0] === 255 && head[1] === 216 && head[2] === 255 :
        [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => head[index] === value);
    if (!valid) throw new Error("El archivo no corresponde a una imagen JPG o PNG.");
    const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("No fue posible leer la imagen."));
        reader.readAsDataURL(file);
    });
    const separator = data.indexOf(",");
    if (separator === -1) throw new Error("No fue posible preparar la imagen.");
    return { mimeType: file.type, base64: data.slice(separator + 1) };
}

/** Presenta únicamente señales calculadas; no publica texto OCR ni un dictamen de identidad. */
export function documentQualityChecks(quality = {}, side) {
    const q = quality || {};
    const check = (label, state, detail) => ({ label, state, detail });
    const dimensions = Number.isInteger(q.imageWidth) && q.imageWidth > 0 &&
        Number.isInteger(q.imageHeight) && q.imageHeight > 0
        ? q.imageWidth + " × " + q.imageHeight + " px" : "";
    const edgesCut = q.clipped === true || q.framed === false;
    const resolution = edgesCut || q.resolution === "check" ? "warning" :
        q.resolution === "good" ? "good" : "unknown";
    const lighting = q.light === "dark" || q.light === "bright" || q.glare === "check" ? "warning" :
        q.light === "good" && q.glare === "good" ? "good" : "unknown";
    const fineRegions = [q.fineLegibility, side === "backImage" ? q.backLegibility : q.frontLegibility];
    const focus = q.focus === "check" || fineRegions.includes("check") ? "warning" :
        q.focus === "good" && !fineRegions.includes("unknown") ? "good" : "unknown";
    const isPartialBackMrz = side === "backImage" && q.localLegibility === "readable" &&
        q.completeLineCount === 1 && q.mrzSecondLineCount === 0 && !(q.cicLabels > 0 && q.idLabels > 0);
    const text = q.localLegibility === "review" || isPartialBackMrz ? "warning" :
        q.localLegibility === "readable" ? "good" : "unknown";
    const textDetail = text === "good"
        ? (side === "backImage"
            ? (q.completeLineCount === 1 && q.mrzSecondLineCount === 1 ? "Zona MRZ (2 líneas) detectable"
                : q.completeLineCount === 1 ? "Zona MRZ detectable"
                : q.cicLabels > 0 && q.idLabels > 0 ? "Códigos CIC/ID detectables" : "Texto detectable")
            : "Texto detectable")
        : text === "warning"
            ? (q.localLegibilityReason === "conflicting_local_passes"
                ? "Lecturas locales inconsistentes: revisa o repite"
                : isPartialBackMrz
                    ? "MRZ parcial (1 línea): línea 1 detectada; confirma la 2ª"
                    : side === "backImage"
                        ? (q.localLegibilityReason === "back_low_legibility" ? "Zona MRZ borrosa" : "Revisa la zona MRZ")
                        : q.localLegibilityReason === "low_legibility" ? "Texto borroso: repite la foto" : "Revisa los datos")
            : q.localLegibilityReason === "timeout" ? "Tiempo local agotado: revisa o repite" : "Sin comprobar";
    const result = [
        check("Resolución", resolution, edgesCut ? "Deja las cuatro esquinas visibles"
            : resolution === "good" ? dimensions || "Adecuada"
            : resolution === "warning" ? "Acerca la credencial" : "Sin comprobar"),
        check("Luz y reflejos", lighting, lighting === "good" ? "Iluminación adecuada" :
            q.light === "dark" ? "Falta iluminación" : lighting === "warning" ? "Evita reflejos" : "Sin comprobar"),
        check("Nitidez", focus, focus === "good" ? "Enfoque adecuado" :
            focus === "warning" ? "Enfoca el texto" : "Revisa visualmente"),
        check("Lectura preliminar", text, textDetail)
    ];
    if (side === "frontImage") {
        const missingVigenciaOnIne = q.localLegibility === "readable" && q.vigenciaLabelYearCount === 0 &&
            (q.localLabelCount >= 2 || Number.isInteger(q.criticalFrontFieldCount));
        result.push(check("Año de vigencia",
            q.vigenciaLabelYearCount > 0 ? "good" : missingVigenciaOnIne ? "warning" : "unknown",
            q.vigenciaLabelYearCount > 0 ? "Señal de lectura encontrada"
                : missingVigenciaOnIne ? "No confirmado: revisa o repite" : "Comprueba que se vea completo"));
    }
    return result;
}

const allowedLocalOcrReasons = new Set([
    "legible", "partial_mrz", "conflicting_local_passes", "back_low_legibility", "low_legibility",
    "insufficient_back_text", "insufficient_text", "no_text", "no_confidence", "timeout",
    "engine_unavailable", "cancelled"
]);

/** Extrae únicamente contadores numéricos y códigos de motivo fijos; nunca texto OCR. */
function localOcrQualityMetrics(outcome) {
    if (!outcome || typeof outcome !== "object") return {};
    const numericKeys = [
        "vigenciaLabelYearCount", "nombreSignalCount", "curpSignalCount", "nacimientoSignalCount",
        "criticalFrontFieldCount", "completeLineCount", "machineReadableLines",
        "mrzSecondLineCount", "mrzLinesConfirmedCount", "mrzReadableCharCount", "cicLabels", "idLabels",
        "conflictingFieldCount", "secondPassUsed", "secondPassScale"
    ];
    const metrics = {};
    if (Number.isFinite(outcome.legibilityScore)) metrics.localLegibilityScore = outcome.legibilityScore;
    if (Number.isInteger(outcome.labelCount)) metrics.localLabelCount = outcome.labelCount;
    for (const key of numericKeys) {
        if (Number.isFinite(outcome[key])) metrics[key] = outcome[key];
    }
    if (typeof outcome.reason === "string" && allowedLocalOcrReasons.has(outcome.reason)) {
        metrics.localLegibilityReason = outcome.reason;
    }
    return metrics;
}

function hasFrontCriticalTelemetry(outcome) {
    return Boolean(outcome && (Number.isInteger(outcome.criticalFrontFieldCount) || outcome.labelCount >= 2));
}

function missingCriticalFrontLabels(outcome) {
    if (!outcome || outcome.status !== "readable" || !hasFrontCriticalTelemetry(outcome)) return [];
    const missing = [];
    if (!(outcome.nombreSignalCount > 0)) missing.push("nombre");
    if (!(outcome.curpSignalCount > 0)) missing.push("CURP");
    if (!(outcome.nacimientoSignalCount > 0)) missing.push("fecha de nacimiento");
    if (!(outcome.vigenciaLabelYearCount > 0)) missing.push("año de vigencia (4 dígitos)");
    return missing;
}

function isGenericFrontWithoutSignals(outcome) {
    return Boolean(outcome && outcome.status === "readable" && hasFrontCriticalTelemetry(outcome) &&
        !(outcome.labelCount >= 2) && (outcome.criticalFrontFieldCount || 0) === 0);
}

function isPartialBackMrzOutcome(outcome) {
    return Boolean(outcome && outcome.status === "readable" &&
        outcome.completeLineCount === 1 && outcome.mrzSecondLineCount === 0 &&
        !(outcome.cicLabels > 0 && outcome.idLabels > 0));
}

/** Compara resultados OCR locales de forma determinista para elegir la mejor versión sin degradar. */
function localOcrOutcomeRank(outcome, side) {
    if (!outcome || typeof outcome !== "object") return 0;
    const isUnreadable = outcome.reason === "low_legibility" || outcome.reason === "back_low_legibility";
    const statusWeight = isUnreadable ? 100 : outcome.status === "readable" ? 3000 : outcome.status === "review" ? 1200 : 500;
    const fieldWeight = side === "frontImage"
        ? (Number.isInteger(outcome.criticalFrontFieldCount) ? outcome.criticalFrontFieldCount * 220 : 0) +
          (outcome.labelCount >= 2 ? 120 : 0)
        : (outcome.completeLineCount === 1 ? 350 : 0) +
          (outcome.mrzSecondLineCount === 1 ? 250 : 0) +
          (outcome.cicLabels > 0 && outcome.idLabels > 0 ? 150 : 0);
    const score = Number.isFinite(outcome.legibilityScore) ? outcome.legibilityScore : 0;
    return statusWeight + fieldWeight + score;
}

function hasOpticalDefect(quality) {
    const q = quality || {};
    return q.failure === "unreadable" || q.light === "dark" || q.light === "bright" ||
        q.glare === "check" || q.focus === "check" || q.resolution === "check" ||
        q.clipped === true || q.fineLegibility === "check" ||
        q.frontLegibility === "check" || q.backLegibility === "check";
}

/** Rectángulo real de la imagen completa bajo object-fit: contain. */
export function containedVideoRect(videoWidth, videoHeight, stage) {
    if (![videoWidth, videoHeight, stage?.width, stage?.height].every(value => Number.isFinite(value) && value > 0) ||
        ![stage?.left, stage?.top].every(Number.isFinite)) return null;
    const scale = Math.min(stage.width / videoWidth, stage.height / videoHeight);
    const width = videoWidth * scale, height = videoHeight * scale;
    return { left: stage.left + (stage.width - width) / 2, top: stage.top + (stage.height - height) / 2, width, height };
}

/** Solicita alta resolución sin aplicar al sensor la geometría del vídeo. */
export function documentPhotoSettings(capabilities = {}) {
    const dimensions = [capabilities.imageWidth, capabilities.imageHeight];
    const settings = {};
    if (dimensions.every(range => Number.isFinite(range?.max) && range.max > 0)) {
        const [width, height] = dimensions.map(range => range.max);
        const scale = Math.min(1, maxCameraSide / Math.max(width, height), Math.sqrt(maxCameraPixels / (width * height)));
        const values = dimensions.map(range => {
            const min = Math.max(1, range.min || 1);
            const step = Math.max(1, range.step || 1);
            return Math.floor((range.max * scale - min) / step) * step + min;
        });
        if (values.every((value, index) => value >= (dimensions[index].min || 1) && value > 0)) {
            [settings.imageWidth, settings.imageHeight] = values;
        }
    }
    if (Array.isArray(capabilities.fillLightMode) && capabilities.fillLightMode.includes("off")) {
        settings.fillLightMode = "off";
    }
    return settings;
}

/** Conserva resolución, cámara y demás restricciones al ajustar controles opcionales. */
function cameraControlConstraints(previous = {}, values = {}) {
    const { advanced, ...base } = previous;
    const keys = Object.keys(values);
    for (const key of keys) delete base[key];
    const retained = (Array.isArray(advanced) ? advanced : []).map(entry =>
        Object.fromEntries(Object.entries(entry).filter(([key]) => !keys.includes(key))))
        .filter(entry => Object.keys(entry).length);
    return { ...base, advanced: [...retained, ...keys.map(key => ({ [key]: values[key] }))] };
}

/** Espera acotada y cancelable. Una fotografía tardía no vuelve a abrir la sesión. */
function cameraOperation(start, message, timeout, signal, dispose) {
    return new Promise((resolve, reject) => {
        if (signal.aborted || timeout <= 0) return reject(new Error(message));
        let settled = false, timer;
        const finish = (error, value) => {
            if (settled) {
                if (value) dispose?.(value);
                return;
            }
            settled = true;
            clearTimeout(timer);
            signal.removeEventListener("abort", abort);
            if (error) reject(error);
            else resolve(value);
        };
        const abort = () => finish(new Error("Captura cancelada."));
        timer = setTimeout(() => finish(new Error(message)), timeout);
        signal.addEventListener("abort", abort, { once: true });
        Promise.resolve().then(() => {
            if (signal.aborted) throw new Error("Captura cancelada.");
            return start();
        }).then(value => finish(null, value), error => finish(error));
    });
}

/** Sólo se conserva un nuevo fotograma presentado, no tres copias del mismo. */
function nextVideoFrame(video, previousTime, signal) {
    return new Promise(resolve => {
        if (!video || signal.aborted) return resolve(false);
        const earliest = performance.now() + frameSpacingMs;
        let frameId = null, poll, timer, settled = false;
        const finish = value => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            clearInterval(poll);
            if (frameId !== null) video.cancelVideoFrameCallback?.(frameId);
            signal.removeEventListener("abort", abort);
            resolve(value);
        };
        const abort = () => finish(false);
        timer = setTimeout(abort, frameWaitMs);
        signal.addEventListener("abort", abort, { once: true });
        if (typeof video.requestVideoFrameCallback === "function") {
            const onFrame = (_now, metadata) => {
                frameId = null;
                if (settled) return;
                const mediaTime = metadata?.mediaTime ?? video.currentTime;
                if (Number.isFinite(mediaTime) && mediaTime > previousTime + .08 && performance.now() >= earliest) finish(mediaTime);
                else frameId = video.requestVideoFrameCallback(onFrame);
            };
            frameId = video.requestVideoFrameCallback(onFrame);
        } else {
            poll = setInterval(() => {
                const mediaTime = video.currentTime;
                if (Number.isFinite(mediaTime) && mediaTime > previousTime + .10 && performance.now() >= earliest) finish(mediaTime);
            }, 40);
        }
    });
}

/** Guardar todo el sensor del video para que OpenCV encuentre los cuatro bordes. */
function snapshotDocument(video, createCanvas) {
    const width = video.videoWidth, height = video.videoHeight;
    if (![width, height].every(Number.isFinite) || Math.min(width, height) < 150 || Math.max(width, height) < 240) return null;
    const canvas = createCanvas();
    const scale = Math.min(1, maxCameraSide / Math.max(width, height),
        Math.sqrt(maxCandidatePixels / (width * height)));
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    try {
        const context = canvas.getContext("2d");
        if (!context) throw new Error("No fue posible preparar la fotografía.");
        context.drawImage(video, 0, 0, width, height, 0, 0, canvas.width, canvas.height);
        return canvas;
    } catch (error) {
        canvas.width = canvas.height = 0;
        throw error;
    }
}

/** Mantiene la fotografía de cámara en memoria, no la guarda ni la sube. */
async function decodeCameraPhoto(blob) {
    if (!blob?.size || blob.size > maxCameraBytes || !imageTypes.has(blob.type)) {
        throw new Error("Formato o tamaño de fotografía no disponible.");
    }
    if (typeof globalThis.createImageBitmap === "function") {
        try { return await globalThis.createImageBitmap(blob); } catch {}
    }
    // FileReader respeta el CSP img-src data: de las sesiones.
    const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error("No fue posible leer la fotografía."));
        reader.readAsDataURL(blob);
    });
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("No fue posible leer la fotografía."));
        image.src = data;
    });
}

function sourceDimensions(photo) {
    return { width: photo?.naturalWidth || photo?.width || 0, height: photo?.naturalHeight || photo?.height || 0 };
}

function releasePhotoSource(source) {
    if (!source) return;
    try {
        if (typeof source.close === "function") source.close();
        else if (typeof source.src === "string") source.src = "";
        else if (typeof source.getContext === "function") source.width = source.height = 0;
    } catch {} // No impedir liberar las restantes fotografías ni detener el stream.
}

function boundedPhotoSource(source, createCanvas) {
    const { width, height } = sourceDimensions(source);
    if (!Number.isFinite(width) || !Number.isFinite(height) ||
        width < 240 || height < 150 || width * height > maxCameraPixels * 2) {
        throw new Error("Dimensiones de fotografía no disponibles.");
    }
    const scale = Math.min(1, maxCameraSide / Math.max(width, height),
        Math.sqrt(maxCandidatePixels / (width * height)));
    if (scale === 1) return source;
    const canvas = createCanvas();
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    try {
        const context = canvas.getContext("2d");
        if (!context) throw new Error("No fue posible preparar la fotografía.");
        context.drawImage(source, 0, 0, canvas.width, canvas.height);
        return canvas;
    } catch (error) {
        releasePhotoSource(canvas);
        throw error;
    }
}

/** Captura frontal/reverso dentro del portal, con un stream a la vez. No envía ni almacena archivos. */
export default class DocumentCapture {
    constructor({
        sides = defaultSides,
        allowFile = false,
        onChange = () => {},
        isCurrent = () => true,
        cameraSupported = () => globalThis.isSecureContext && Boolean(globalThis.navigator?.mediaDevices?.getUserMedia),
        getCamera = constraints => navigator.mediaDevices.getUserMedia(constraints),
        createCanvas = () => document.createElement("canvas"),
        readImage = readDocumentImage,
        createImageCapture = track => typeof globalThis.ImageCapture === "function" ? new globalThis.ImageCapture(track) : null,
        decodePhoto = decodeCameraPhoto,
        preparePhoto = prepareDocumentPhoto,
        rotatePhoto180 = rotateDocumentImage180,
        rotatePhoto = rotateDocumentImage,
        selectPhoto = selectDocumentPhoto,
        assessLegibility = null,
        burstBudgetMs = nativeBurstBudgetMs
    } = {}) {
        this.sides = sides;
        this.allowFile = allowFile;
        this.onChange = onChange;
        this.isCurrent = isCurrent;
        this.cameraSupported = cameraSupported;
        this.getCamera = getCamera;
        this.createCanvas = createCanvas;
        this.readImage = readImage;
        this.createImageCapture = createImageCapture;
        this.decodePhoto = decodePhoto;
        this.preparePhoto = preparePhoto;
        this.rotatePhoto180 = rotatePhoto180;
        this.rotatePhoto = rotatePhoto;
        this.selectPhoto = selectPhoto;
        this.assessLegibility = assessLegibility;
        this.burstBudgetMs = Number.isFinite(burstBudgetMs) ? Math.max(1, Math.min(nativeBurstBudgetMs, burstBudgetMs)) : nativeBurstBudgetMs;
        this.active = true;
        this.disabled = false;
        this.cameraControlQueue = null;
        this.tapFocus = false;
        this.images = {};
        this.originalImages = {};
        this.index = 0;
        this.generation = 0;
    }

    valid(generation = this.generation) {
        return this.active && this.isCurrent() && generation === this.generation;
    }

    get side() { return this.sides[this.index]; }

    setPhase(phase) {
        this.phase = phase;
        if (this.root) this.root.dataset.phase = phase;
    }

    render(host) {
        this.root = node("section", "", "document-capture");
        this.root.setAttribute("aria-label", "Captura de documentos");
        this.steps = node("ol", "", "document-capture__steps");
        this.stage = node("div", "", "document-capture__stage");
        this.root.append(this.steps, this.stage);
        host.replaceChildren(this.root);
        this.showPreparation();
        this.handleVisibility = () => {
            if (document.hidden && (this.stream || ["opening", "processing"].includes(this.phase))) {
                this.showPreparation("Cámara pausada. Abre la cámara nuevamente al continuar.");
            }
        };
        this.handleLeave = () => this.destroy();
        document.addEventListener?.("visibilitychange", this.handleVisibility);
        globalThis.window?.addEventListener?.("pagehide", this.handleLeave);
    }

    renderSteps() {
        this.steps.replaceChildren();
        for (const [index, side] of this.sides.entries()) {
            const complete = Boolean(this.images[side.key]);
            const item = node("li", "", "document-capture__step");
            item.dataset.state = complete ? "complete" : index === this.index ? "current" : "pending";
            if (index === this.index && !complete) item.setAttribute("aria-current", "step");
            item.append(node("span", complete ? "✓" : String(index + 1), "document-capture__step-number"),
                node("span", side.label, "document-capture__step-label"));
            this.steps.append(item);
        }
    }

    announce(message, warning = false) {
        if (!this.message || this.message.textContent === message && this.message.dataset.state === (warning ? "warning" : "normal")) return;
        this.message.textContent = message;
        this.message.dataset.state = warning ? "warning" : "normal";
    }

    releaseCamera() {
        this.generation++;
        if (this.video) {
            for (const event of ["loadeddata", "canplay", "resize"]) this.video.removeEventListener?.(event, this.cameraReadyHandler);
            this.video.pause?.();
            this.video.srcObject = null;
        }
        stopStream(this.stream);
        this.stream = null;
        this.video = null;
        this.cameraReadyHandler = null;
        this.captureButton = null;
        this.torchButton = null;
        this.torch = false;
        this.torchPending = false;
        this.cameraControlQueue = null;
        this.tapFocus = false;
        if (this.viewport) this.viewport.onclick = null;
    }

    showPreparation(message) {
        if (!this.active) return;
        this.discardCapture();
        this.releaseCamera();
        this.clearPreview();
        if (this.sides.every(side => this.images[side.key])) {
            return this.showSummary();
        }
        this.setPhase("preparation");
        this.renderSteps();
        const heading = node("h3", this.side.label, "document-capture__title");
        const instructions = node("p", this.side.document === false ? "Toma o sube una fotografía clara de tu rostro." : this.allowFile ? "Toma una foto o sube una imagen completa y legible del documento." : "Fotografía el INE completo, con buena luz.", "document-capture__help");
        this.message = node("p", "", "document-capture__message");
        this.message.setAttribute("role", "status");
        this.stage.replaceChildren(heading, instructions, this.message,
            action("Abrir cámara", "document-capture__primary", () => this.openCamera()));
        if (this.allowFile) {
            const fileLabel = node("label", this.side.document === false ? "O sube una fotografía (JPG o PNG, máximo 2 MB)" : "O sube una imagen del INE (JPG o PNG, máximo 2 MB)", "document-capture__file");
            const input = node("input");
            input.type = "file";
            input.accept = "image/jpeg,image/png";
            input.onchange = () => this.selectFile(input.files?.[0]);
            fileLabel.append(input);
            this.stage.append(fileLabel);
        }
        if (message) this.announce(message, true);
        this.syncDisabled();
    }

    async openCamera() {
        if (!this.valid() || this.disabled || ["opening", "camera", "processing"].includes(this.phase)) return;
        if (!this.cameraSupported()) {
            this.announce("La cámara no está disponible. Utiliza un navegador seguro con permiso de cámara (HTTPS).", true);
            return;
        }
        this.releaseCamera();
        this.setPhase("opening");
        const generation = this.generation;
        this.stage.replaceChildren(node("h3", this.side.label, "document-capture__title"));
        this.viewport = node("div", "", "document-capture__viewport");
        this.video = node("video", "", "document-capture__video");
        this.video.muted = true;
        this.video.autoplay = true;
        this.video.playsInline = true;
        this.video.setAttribute("playsinline", "");
        this.viewport.append(this.video);
        this.cameraReadyHandler = () => {
            if (this.valid(generation)) this.refreshCameraStatus();
        };
        for (const event of ["loadeddata", "canplay", "resize"]) this.video.addEventListener(event, this.cameraReadyHandler);
        this.message = node("p", "Solicitando permiso para abrir la cámara...", "document-capture__message");
        this.message.setAttribute("role", "status");
        const actions = node("div", "", "document-capture__actions");
        this.captureButton = action("Tomar foto", "document-capture__primary document-capture__shutter", () => this.capture());
        this.captureButton.disabled = true;
        actions.append(action("Cerrar cámara", "secondary-button", () => this.showPreparation()), this.captureButton);
        this.stage.append(this.viewport, this.message, actions);
        try {
            // En teléfonos en vertical solicitamos el mismo nivel de
            // resolución en orientación retrato, sólo como preferencia.
            const portrait = globalThis.matchMedia?.("(orientation: portrait)")?.matches === true;
            const stream = await this.getCamera({
                video: { facingMode: { ideal: "environment" },
                    width: { ideal: portrait ? 2160 : 3840 },
                    height: { ideal: portrait ? 3840 : 2160 } },
                audio: false
            });
            if (!this.valid(generation) || this.disabled) {
                stopStream(stream);
                return;
            }
            this.stream = stream;
            this.video.srcObject = stream;
            for (const track of stream.getVideoTracks?.() || []) track.addEventListener?.("ended", () => {
                if (this.valid(generation)) this.showPreparation("La cámara se desconectó. Puedes abrirla nuevamente.");
            }, { once: true });
            await this.video.play();
            if (!this.valid(generation)) return;
            this.setPhase("camera");
            // La misma promesa local del escáner se comparte con el procesamiento final.
            // No se bloquea el visor ni una toma manual mientras termina de cargar.
            if (this.preparePhoto === prepareDocumentPhoto) loadDocumentOpenCV().catch(() => {});
            this.configureFocus(stream);
            this.configureTorch(stream, actions);
            this.refreshCameraStatus();
            this.syncDisabled();
        } catch (error) {
            if (!this.valid(generation)) return;
            const denied = ["NotAllowedError", "SecurityError", "PermissionDeniedError"].includes(error?.name);
            this.showPreparation(denied
                ? "No hay permiso de cámara. Habilítalo en tu navegador y vuelve a intentarlo."
                : "No fue posible abrir la cámara. Comprueba que esté disponible y vuelva a intentarlo.");
        }
    }

    /** Los controles opcionales nunca bloquean una captura ni cambian el zoom. */
    applyCameraControls(track, values, generation = this.generation) {
        if (!track?.applyConstraints || !Object.keys(values).length) return Promise.resolve(false);
        // Evita que encender la luz durante un ajuste de enfoque reemplace sus restricciones.
        const next = Promise.resolve(this.cameraControlQueue).catch(() => {}).then(async () => {
            if (!this.valid(generation) || this.disabled || this.phase !== "camera") return false;
            await track.applyConstraints(cameraControlConstraints(track.getConstraints?.() || {}, values));
            return true;
        });
        this.cameraControlQueue = next.catch(() => false);
        return next;
    }

    /** Las capacidades opcionales de cada dispositivo no son requisitos para abrir la cámara. */
    configureFocus(stream) {
        for (const [index, track] of (stream?.getVideoTracks?.() || []).entries()) {
            try {
                const capabilities = track.getCapabilities?.() || {};
                const automatic = {};
                for (const key of ["focusMode", "exposureMode", "whiteBalanceMode"]) {
                    if (Array.isArray(capabilities[key]) && capabilities[key].includes("continuous")) automatic[key] = "continuous";
                }
                this.applyCameraControls(track, automatic).catch(() => {});
                const modes = Array.isArray(capabilities.focusMode) ? capabilities.focusMode : [];
                const focusMode = modes.includes("continuous") ? "continuous" : modes.includes("single-shot") ? "single-shot" : null;
                const expModes = Array.isArray(capabilities.exposureMode) ? capabilities.exposureMode : [];
                const exposureMode = expModes.includes("continuous") ? "continuous" : expModes.includes("single-shot") ? "single-shot" : null;
                if (index === 0 && focusMode && this.viewport && track.applyConstraints && Array.isArray(track.getSettings?.()?.pointsOfInterest)) {
                    this.tapFocus = true;
                    this.viewport.onclick = event => this.focusOnPoint(track, focusMode, event, exposureMode);
                }
            } catch {}
        }
    }

    focusOnPoint(track, focusMode, event, exposureMode = null) {
        if (!this.valid() || this.disabled || this.phase !== "camera") return;
        if (!this.cameraReady() || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
        const image = containedVideoRect(this.video.videoWidth, this.video.videoHeight, this.video.getBoundingClientRect());
        if (!image) return;
        const x = (event.clientX - image.left) / image.width;
        const y = (event.clientY - image.top) / image.height;
        if (x < 0 || x > 1 || y < 0 || y > 1) return;
        // Ignorar toques en bandas del visor, fuera del fotograma real.
        this.applyCameraControls(track, {
            focusMode,
            ...(exposureMode ? { exposureMode } : {}),
            pointsOfInterest: [{ x, y }]
        }).catch(() => {});
    }

    configureTorch(stream, actions) {
        try {
            const track = stream.getVideoTracks?.()[0];
            const capability = track?.getCapabilities?.()?.torch;
            if (!(capability === true || Array.isArray(capability) && capability.includes(true)) || !track.applyConstraints) return;
            this.torch = Boolean(track.getSettings?.()?.torch);
            this.torchButton = action(this.torch ? "Apagar luz" : "Encender luz", "secondary-button document-capture__torch", () => this.toggleTorch(track));
            this.torchButton.setAttribute("aria-pressed", String(this.torch));
            actions.before(this.torchButton);
        } catch {}
    }

    async toggleTorch(track) {
        if (!this.valid() || this.disabled || this.phase !== "camera" || this.torchPending) return;
        const generation = this.generation;
        this.torchPending = true;
        try {
            const desired = !this.torch;
            const applied = await this.applyCameraControls(track, { torch: desired }, generation);
            if (!applied || !this.valid(generation) || this.phase !== "camera" || !this.torchButton) return;
            const actual = track.getSettings?.()?.torch;
            this.torch = typeof actual === "boolean" ? actual : desired;
            this.torchButton.textContent = this.torch ? "Apagar luz" : "Encender luz";
            this.torchButton.setAttribute("aria-pressed", String(this.torch));
        } catch {
            if (this.valid(generation) && this.phase === "camera") this.announce("No fue posible controlar la luz de esta cámara.", true);
        } finally {
            if (this.valid(generation)) this.torchPending = false;
        }
    }

    cameraReady() {
        return Boolean(this.video && this.video.readyState >= 2 &&
            Number.isFinite(this.video.videoWidth) && Number.isFinite(this.video.videoHeight) &&
            this.video.videoWidth > 0 && this.video.videoHeight > 0);
    }

    refreshCameraStatus() {
        if (!this.valid() || this.disabled || this.phase !== "camera" || !this.captureButton) return;
        const ready = this.cameraReady();
        this.captureButton.disabled = !ready;
        // Sólo estado de disponibilidad. El recorte y la calidad se analizan
        // automáticamente después de disparar, no se exige encajar en una guía.
        this.announce(ready ? "Fotografía el INE completo, con buena luz." : "Espera a que la cámara esté lista.");
    }

    releaseCandidate(resources, candidate) {
        const index = resources?.candidates.indexOf(candidate) ?? -1;
        if (index < 0) return;
        resources.candidates.splice(index, 1);
        if (!resources.candidates.some(item => item.source === candidate.source)) releasePhotoSource(candidate.source);
    }

    releaseCandidates(resources) {
        if (!resources) return;
        for (const source of new Set(resources.candidates.map(candidate => candidate.source))) {
            releasePhotoSource(source);
        }
        resources.candidates.length = 0;
    }

    discardCapture(resources = this.captureResources) {
        if (!resources) return;
        resources.cancel.abort();
        this.releaseCandidates(resources);
        if (this.captureResources === resources) this.captureResources = null;
    }

    showProcessing({ message = "Preparando fotografía...", help = "Optimizando la imagen para enviarla al motor de lectura." } = {}) {
        this.setPhase("processing");
        this.captureButton = null;
        const loading = node("div", "", "pf-loading-card document-capture__processing");
        loading.dataset.pfLoadingPrimary = "true";
        loading.setAttribute("role", "status");
        loading.setAttribute("aria-busy", "true");
        this.processingMessage = node("strong", message);
        loading.append(this.processingMessage, node("p", help, "document-capture__help"));
        const cancel = action("Cancelar fotografía", "secondary-button", () => this.showPreparation());
        // Safari puede pausar un vídeo retirado del DOM. Deja el visor en su
        // posición mientras se obtiene la ráfaga; se retira al cerrar el stream.
        const heading = this.stage.querySelector(".document-capture__title");
        if (this.viewport?.parentNode === this.stage && heading) {
            for (const child of [...this.stage.children]) {
                if (child !== heading && child !== this.viewport) child.remove();
            }
            this.stage.append(loading, cancel);
        } else {
            this.stage.replaceChildren(node("h3", this.side.label, "document-capture__title"), loading, cancel);
        }
    }

    captureVideoCandidate(resources) {
        if (resources.cancel.signal.aborted || resources.candidates.length >= burstLimit ||
            !this.video || this.video.readyState < 2) return;
        try {
            const source = snapshotDocument(this.video, this.createCanvas);
            if (source) resources.candidates.push({ source, sourceType: "video", originalBlob: null });
        } catch {}
    }

    async captureNativeBurst(resources, track, generation) {
        const signal = resources.cancel.signal;
        const current = () => !signal.aborted && this.valid(generation) && !this.disabled;
        if (!track || !current()) return;
        const start = performance.now();
        const remaining = () => this.burstBudgetMs - (performance.now() - start);
        try {
            const native = this.createImageCapture(track);
            if (!native?.takePhoto) return;
            let settings = {};
            if (native.getPhotoCapabilities) {
                try {
                    const capabilities = await cameraOperation(() => native.getPhotoCapabilities(),
                        "Capacidades no disponibles.", Math.min(450, remaining()), signal);
                    settings = documentPhotoSettings(capabilities);
                } catch {}
            }
            // A lo sumo dos fotografías nativas y un fotograma alternativo.
            // Cada llamada espera la anterior; un timeout termina esta ráfaga.
            for (let i = 0; i < 2 && resources.candidates.length < burstLimit && current() && remaining() > 0; i++) {
                let source = null;
                try {
                    if (i > 0) {
                        if (remaining() < 350) break;
                        await cameraOperation(() => new Promise(resolve => setTimeout(resolve, 100)),
                            "Fotografía no disponible.", remaining(), signal);
                    }
                    if (!current()) break;
                    const originalBlob = await cameraOperation(() => native.takePhoto(settings),
                        "La captura de alta resolución no respondió.", Math.min(nativeShotTimeoutMs, remaining()), signal);
                    if (!current()) break;
                    source = await cameraOperation(() => this.decodePhoto(originalBlob),
                        "No fue posible leer la fotografía.", remaining(), signal, releasePhotoSource);
                    if (!current()) break;
                    const bounded = boundedPhotoSource(source, this.createCanvas);
                    if (bounded !== source) releasePhotoSource(source);
                    resources.candidates.push({ source: bounded, sourceType: "still", originalBlob });
                    source = null;
                } catch {
                    break;
                } finally {
                    releasePhotoSource(source);
                }
            }
        } catch {}
    }

    async completeVideoBurst(resources, initialTime, dimensions, generation) {
        const signal = resources.cancel.signal;
        const current = () => !signal.aborted && this.valid(generation) && !this.disabled;
        let previousTime = initialTime;
        // Si el teléfono no soporta ImageCapture o una toma falla, se aprovechan
        // fotogramas distintos ya disponibles sin insistir en la cámara nativa.
        while (current() && resources.candidates.length < burstLimit) {
            const video = this.video;
            if (!video || video.videoWidth !== dimensions.width || video.videoHeight !== dimensions.height) break;
            const mediaTime = await nextVideoFrame(video, previousTime, signal);
            if (mediaTime === false || !current()) break;
            previousTime = mediaTime;
            const previousCount = resources.candidates.length;
            this.captureVideoCandidate(resources);
            if (resources.candidates.length === previousCount) break;
        }
    }

    async capture() {
        if (!this.valid() || this.disabled || this.phase !== "camera") return;
        if (!this.cameraReady()) return this.announce("Espera a que la cámara esté lista.", true);
        let generation = this.generation;
        const resources = { cancel: new AbortController(), candidates: [] };
        const initialTime = this.video.currentTime || 0;
        const dimensions = { width: this.video.videoWidth, height: this.video.videoHeight };
        this.captureResources = resources;
        try {
            // Conservar el fotograma completo del momento exacto de pulsar.
            this.captureVideoCandidate(resources);
            const track = this.stream?.getVideoTracks?.()[0];
            this.showProcessing();
            await this.captureNativeBurst(resources, track, generation);
            if (!this.valid(generation) || this.disabled) return;
            await this.completeVideoBurst(resources, initialTime, dimensions, generation);
            if (!this.valid(generation) || this.disabled) return;
            if (!resources.candidates.length) throw new Error("La resolución de la cámara es baja o no fue posible tomar la foto. Repite la captura.");
            this.releaseCamera();
            this.viewport?.remove?.();
            generation = this.generation;
            if (this.processingMessage) this.processingMessage.textContent = "Preparando la mejor fotografía...";
            // Permite que el loading se pinte antes del trabajo de OpenCV en el hilo principal.
            if (typeof globalThis.requestAnimationFrame === "function") {
                await cameraOperation(() => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0))),
                    "No hay fotograma.", 150, resources.cancel.signal).catch(() => {});
            }
            if (!this.valid(generation) || this.disabled) return;
            const result = await this.selectPhoto(resources.candidates, {
                preparePhoto: this.preparePhoto,
                createCanvas: this.createCanvas,
                side: this.side.qualitySide || this.side.key,
                isCurrent: () => this.valid(generation) && !this.disabled && !resources.cancel.signal.aborted,
                onPrepared: candidate => this.releaseCandidate(resources, candidate),
                ...(typeof this.assessLegibility === "function" ? {
                    reviewPhoto: (photo, { timeoutMs }) => this.reviewLocalLegibility(photo, generation, resources.cancel.signal, timeoutMs),
                    reviewBudgetMs: localReviewBudgetMs
                } : {}),
                onProgress: ({ index }) => {
                    if (index > 1 && this.processingMessage) this.processingMessage.textContent = "Optimizando otra toma de la ráfaga...";
                }
            });
            if (!this.valid(generation) || this.disabled || resources.cancel.signal.aborted) return;
            if (!result?.image) throw new Error(result?.message || "No fue posible preparar esta fotografía. Repite la captura.");
            this.releaseCandidates(resources);
            this.showPreview(result.image, result);
        } catch (error) {
            if (this.valid(generation)) this.showPreparation(error?.message || "No fue posible capturar. Repite la foto.");
        } finally {
            // Si el portal dejó de ser vigente sin destruir todavía el
            // componente, no conservar la cámara de esta captura abierta.
            if (this.captureResources === resources && this.stream) this.releaseCamera();
            this.discardCapture(resources);
        }
    }

    async reviewLocalLegibility(result, generation, signal, timeoutMs = localReviewBudgetMs) {
        const isCurrent = () => this.valid(generation) && !this.disabled && !signal.aborted;
        if (!isCurrent()) return null;
        if (hasOpticalDefect(result.quality) || !result.image) return result;
        if (this.processingMessage) this.processingMessage.textContent = "Revisando legibilidad de los datos... Puede tardar hasta un minuto en este dispositivo.";
        const side = this.side.qualitySide || this.side.key;
        const started = performance.now();
        const remainingBudget = () => Math.floor(timeoutMs - (performance.now() - started));
        let activeResult = result;
        let outcome;
        if (timeoutMs <= 0) outcome = { status: "unavailable", reason: "timeout" };
        else {
            try { outcome = await this.assessLegibility(activeResult.image, { side, signal, isCurrent, timeoutMs,
                width: activeResult.quality?.imageWidth,
                height: activeResult.quality?.imageHeight }); }
            catch { outcome = { status: "unavailable", reason: "engine_unavailable" }; }
        }
        if (!isCurrent()) return null;
        // Si existe versión completa rectificada sin filtros distinta de la optimizada y la optimizada
        // no alcanzó lectura ideal, comparar localmente dentro del presupuesto compartido y rescatar la mejor.
        const hasCleanFullAlternative = Boolean(
            activeResult.fullImage?.base64 && activeResult.image?.base64 &&
            activeResult.fullImage.base64 !== activeResult.image.base64
        );
        const needsAlternativeCompare = hasCleanFullAlternative && remainingBudget() > 1600 && (
            outcome?.status !== "readable" ||
            (side === "frontImage" && missingCriticalFrontLabels(outcome).length > 0) ||
            (side === "backImage" && outcome?.mrzSecondLineCount === 0)
        );
        if (needsAlternativeCompare) {
            try {
                const fullOutcome = await this.assessLegibility(activeResult.fullImage, {
                    side, signal, isCurrent,
                    timeoutMs: Math.min(remainingBudget(), 15000),
                    width: activeResult.corrected ? activeResult.quality?.fullImageWidth : undefined,
                    height: activeResult.corrected ? activeResult.quality?.fullImageHeight : undefined
                });
                if (!isCurrent()) return null;
                if (localOcrOutcomeRank(fullOutcome, side) > localOcrOutcomeRank(outcome, side)) {
                    outcome = fullOutcome;
                    activeResult = {
                        ...activeResult,
                        image: activeResult.fullImage,
                        quality: {
                            ...activeResult.quality,
                            ...(Number.isInteger(activeResult.quality?.fullImageWidth) ? { imageWidth: activeResult.quality.fullImageWidth } : {}),
                            ...(Number.isInteger(activeResult.quality?.fullImageHeight) ? { imageHeight: activeResult.quality.fullImageHeight } : {}),
                            upscaleFactor: 1,
                            enhancementApplied: false,
                            enhancementProfile: "none",
                            selectedVersion: "full_rectified",
                            fallbackToFullRectified: true
                        }
                    };
                }
            } catch { /* Conserva la lectura ya obtenida sin generar errores adicionales. */ }
        }
        if (!isCurrent()) return null;
        // Si la credencial quedó invertida (180°) o vertical sin rectificar (90°/270°), intentar rotación pura sin tocar el original.
        if (outcome?.status === "review" && remainingBudget() > 1800) {
            const tryAngle = async (degrees, rotateFn, maxBudgetMs = null) => {
                if (typeof rotateFn !== "function" || remainingBudget() <= 600) return null;
                try {
                    const rotated = await rotateFn(activeResult.image, this.createCanvas);
                    if (!rotated?.image || !isCurrent()) return null;
                    const available = remainingBudget();
                    const retryTimeout = maxBudgetMs ? Math.min(available, maxBudgetMs) : available;
                    if (retryTimeout <= 600) return null;
                    const rotatedOutcome = await this.assessLegibility(rotated.image, {
                        side, signal, isCurrent, timeoutMs: retryTimeout,
                        width: rotated.width, height: rotated.height
                    });
                    if (!isCurrent()) return null;
                    if (rotatedOutcome?.status === "readable") {
                        const ocrMetrics = localOcrQualityMetrics(rotatedOutcome);
                        const preservedOriginal = activeResult.originalImage || activeResult.image;
                        const missingFront = side === "frontImage" ? missingCriticalFrontLabels(rotatedOutcome) : [];
                        const nextQuality = {
                            ...activeResult.quality,
                            ...ocrMetrics,
                            localLegibility: "readable",
                            ...(Number.isInteger(rotated.width) ? { imageWidth: rotated.width } : {}),
                            ...(Number.isInteger(rotated.height) ? { imageHeight: rotated.height } : {}),
                            rotatedDegrees: degrees,
                            ...(degrees === 180 ? { rotated180: true } : {})
                        };
                        if (missingFront.length && activeResult.status === "ready") {
                            return {
                                ...activeResult,
                                status: "review",
                                image: rotated.image,
                                originalImage: preservedOriginal,
                                quality: { ...nextQuality, ready: false, failure: "unknown" },
                                message: isGenericFrontWithoutSignals(rotatedOutcome)
                                    ? "No identificamos las señales esperadas del frente del INE (nombre, CURP, fecha de nacimiento y vigencia). Revisa la imagen ampliada o repite sólo este lado."
                                    : "No pudimos confirmar localmente: " + missingFront.join(", ") +
                                        ". Revisa la imagen ampliada; si algún dato se ve borroso o con reflejo, repite sólo este lado."
                            };
                        }
                        if (side === "backImage" && isPartialBackMrzOutcome(rotatedOutcome) && activeResult.status === "ready") {
                            return {
                                ...activeResult,
                                status: "review",
                                image: rotated.image,
                                originalImage: preservedOriginal,
                                quality: { ...nextQuality, ready: false, failure: "unknown" },
                                message: "Se detectó la línea 1 del MRZ (IDMEX), pero no pudimos confirmar localmente la línea 2. Revisa ambas líneas en la imagen ampliada o repite sólo el reverso."
                            };
                        }
                        return {
                            ...activeResult,
                            image: rotated.image,
                            originalImage: preservedOriginal,
                            quality: nextQuality
                        };
                    }
                } catch {}
                return null;
            };
            const likelyRotatedUnrectified = activeResult.corrected !== true &&
                activeResult.quality?.focus !== "check" &&
                (outcome?.reason === "no_text" || (Number.isInteger(outcome?.wordCount) && outcome.wordCount <= 3));
            if (activeResult.corrected === true && Number.isInteger(activeResult.quality?.imageWidth) && activeResult.quality.imageWidth >= 720) {
                const recovered180 = await tryAngle(180, this.rotatePhoto180);
                if (recovered180) return recovered180;
            } else if (likelyRotatedUnrectified && typeof this.rotatePhoto === "function") {
                const angles = [90, 270, 180];
                for (let i = 0; i < angles.length; i++) {
                    const anglesLeft = angles.length - i;
                    const angleBudget = Math.min(10000, Math.floor(remainingBudget() / anglesLeft));
                    if (angleBudget <= 600) break;
                    const degrees = angles[i];
                    const recovered = await tryAngle(degrees, (img, createCanvas) => this.rotatePhoto(img, degrees, createCanvas), angleBudget);
                    if (recovered) return recovered;
                }
            }
        }
        if (!isCurrent()) return null;
        const localLegibility = ["readable", "review"].includes(outcome?.status) ? outcome.status : "unavailable";
        const ocrMetrics = localOcrQualityMetrics(outcome);
        // Sólo señales numéricas agregadas; no guardamos ni propagamos texto del OCR preliminar.
        const quality = { ...activeResult.quality, ...ocrMetrics, localLegibility };
        if (localLegibility === "readable") {
            const missingFront = side === "frontImage" ? missingCriticalFrontLabels(outcome) : [];
            if (missingFront.length && activeResult.status === "ready") {
                return {
                    ...activeResult,
                    status: "review",
                    quality: { ...quality, ready: false, failure: "unknown" },
                    message: isGenericFrontWithoutSignals(outcome)
                        ? "No identificamos las señales esperadas del frente del INE (nombre, CURP, fecha de nacimiento y vigencia). Revisa la imagen ampliada o repite sólo este lado."
                        : "No pudimos confirmar localmente: " + missingFront.join(", ") +
                            ". Revisa la imagen ampliada; si algún dato se ve borroso o con reflejo, repite sólo este lado."
                };
            }
            if (side === "backImage" && isPartialBackMrzOutcome(outcome) && activeResult.status === "ready") {
                return {
                    ...activeResult,
                    status: "review",
                    quality: { ...quality, ready: false, failure: "unknown" },
                    message: "Se detectó la línea 1 del MRZ (IDMEX), pero no pudimos confirmar localmente la línea 2. Revisa ambas líneas en la imagen ampliada o repite sólo el reverso."
                };
            }
            return { ...activeResult, quality };
        }
        // Defecto objetivo comprobado localmente (baja confianza/proporción legible en frente o MRZ borrosa en reverso):
        // bloquea continuar y solicita repetir únicamente ese lado sin llamada externa.
        const frontLowLegibility = side === "frontImage" && outcome?.reason === "low_legibility";
        const backLowLegibility = side === "backImage" && outcome?.reason === "back_low_legibility";
        if (frontLowLegibility || backLowLegibility) {
            return {
                ...activeResult,
                status: "review",
                quality: { ...quality, failure: "unreadable", ready: false },
                message: frontLowLegibility
                    ? "Los datos del frente no se leen con suficiente claridad. Repite la fotografía de este lado: acerca la credencial, evita reflejos y enfoca el texto."
                    : "Los datos de la zona MRZ del reverso no se leen bien. Repite la fotografía de este lado: evita reflejos y enfoca el texto."
            };
        }
        if (activeResult.status !== "ready") return { ...activeResult, quality };
        const message = outcome?.reason === "conflicting_local_passes"
            ? "La revisión preliminar obtuvo lecturas locales inconsistentes entre sí. Revisa la imagen ampliada o repite sólo este lado."
            : localLegibility === "review"
                ? side === "backImage" ? "No pudimos comprobar la zona MRZ del reverso. Revisa la imagen ampliada; si los caracteres no se distinguen, repite sólo este lado."
                    : "Algunos datos podrían no leerse bien. Revisa la imagen ampliada; acerca la credencial o enfoca el texto si algún dato no se distingue."
                : outcome?.reason === "timeout"
                    ? "La lectura preliminar agotó el tiempo disponible en este dispositivo. Revisa la imagen ampliada o repite la foto sin costo antes de continuar."
                    : "No pudimos comprobar la lectura automáticamente. Revisa la imagen ampliada y confirma que se lean todos los datos.";
        return { ...activeResult, status: "review", quality: { ...quality, ready: false }, message };
    }

    async selectFile(file) {
        if (!file || !this.allowFile || !this.valid() || this.disabled || this.phase !== "preparation") return;
        const generation = ++this.generation;
        const resources = { cancel: new AbortController(), candidates: [] };
        this.captureResources = resources;
        const current = () => this.valid(generation) && !this.disabled && !resources.cancel.signal.aborted;
        let source = null;
        try {
            this.showProcessing({
                message: "Preparando imagen...",
                help: "Optimizando el documento para enviarlo al motor de lectura."
            });
            const original = await this.readImage(file);
            if (!current()) return;
            // CompareFaces acepta una foto facial independiente: no es un
            // documento INE y no debe pasar por el OCR de la credencial.
            if (this.side.document === false) {
                this.showPreview(original, { source: "file" });
                return;
            }
            source = await cameraOperation(() => this.decodePhoto(file),
                "No fue posible leer la imagen.", 5000, resources.cancel.signal, releasePhotoSource);
            if (!current()) return;
            const bounded = boundedPhotoSource(source, this.createCanvas);
            if (bounded !== source) releasePhotoSource(source);
            resources.candidates.push({ source: bounded, sourceType: "still", originalBlob: file });
            source = null;
            // El archivo usa la misma preparación, orientación y legibilidad
            // local que una fotografía tomada con la cámara.
            const result = await this.selectPhoto(resources.candidates, {
                preparePhoto: this.preparePhoto,
                createCanvas: this.createCanvas,
                side: this.side.qualitySide || this.side.key,
                isCurrent: current,
                onPrepared: candidate => this.releaseCandidate(resources, candidate),
                ...(typeof this.assessLegibility === "function" ? {
                    reviewPhoto: (photo, { timeoutMs }) => this.reviewLocalLegibility(photo, generation, resources.cancel.signal, timeoutMs),
                    reviewBudgetMs: localReviewBudgetMs
                } : {})
            });
            if (!current()) return;
            if (!result?.image) throw new Error(result?.message || "No fue posible preparar la imagen.");
            this.releaseCandidates(resources);
            const fileQuality = result.quality ? {
                ...result.quality,
                originalImageExact: true,
                originalImageKind: "exact_native"
            } : result.quality;
            this.showPreview(result.image, { ...result, quality: fileQuality, originalImage: original, source: "file" });
        } catch (error) {
            if (current()) this.showPreparation(error?.message || "No fue posible leer la imagen. Selecciona otra.");
        } finally {
            releasePhotoSource(source);
            this.discardCapture(resources);
        }
    }

    imagePreview(image, label) {
        const preview = node("img", "", "document-capture__preview-image");
        preview.alt = "Vista previa: " + label;
        preview.src = "data:" + image.mimeType + ";base64," + image.base64;
        return preview;
    }

    clearPreview() {
        this.preview = null;
        this.previewOriginal = null;
        this.previewRestricted = false;
        this.previewZooms = [];
        this.manualConfirmation = null;
        this.acceptButton = null;
        this.processingMessage = null;
    }

    canAcceptPreview() {
        return Boolean(this.preview) && !this.previewRestricted && (!this.manualConfirmation || this.manualConfirmation.checked);
    }

    zoomablePhoto(image, label, original = false, { autoExpand = false, onToggle = null, side = null } = {}) {
        const photo = node("div", "", "document-capture__preview-scroll");
        this.previewZooms.push(photo);
        if (["frontImage", "backImage"].includes(side)) photo.dataset.documentSide = side;
        const suffix = original ? " original" : "";
        const initialExpanded = Boolean(autoExpand);
        photo.dataset.zoom = String(initialExpanded);
        photo.setAttribute("role", "button");
        photo.setAttribute("aria-label", (initialExpanded ? "Ver foto completa" : "Ampliar foto") + suffix);
        photo.setAttribute("aria-pressed", String(initialExpanded));
        photo.tabIndex = 0;
        const img = this.imagePreview(image, label);
        if (initialExpanded) {
            img.onload = () => {
                if (!photo.isConnected || photo.dataset.zoom !== "true") return;
                const maxX = Math.max(0, photo.scrollWidth - photo.clientWidth);
                const maxY = Math.max(0, photo.scrollHeight - photo.clientHeight);
                if (side === "backImage") {
                    photo.scrollLeft = Math.round(maxX * 0.5);
                    photo.scrollTop = maxY;
                } else {
                    // Los documentos sin rectificar conservan la proporción
                    // real, de modo que una foto vertical no quede encogida
                    // dentro de un rectángulo horizontal de credencial.
                    photo.scrollLeft = Math.round(maxX * 0.5);
                    photo.scrollTop = Math.round(maxY * 0.3);
                }
            };
        }
        photo.append(img);
        const toggleZoom = () => {
            if (!this.valid() || this.disabled || this.phase !== "preview") return;
            const expanded = photo.dataset.zoom !== "true";
            photo.dataset.zoom = String(expanded);
            photo.setAttribute("aria-label", (expanded ? "Ver foto completa" : "Ampliar foto") + suffix);
            photo.setAttribute("aria-pressed", String(expanded));
            onToggle?.(expanded);
        };
        // En la imagen ampliada, arrastrar para desplazarse no reduce el zoom.
        let start = null;
        photo.onpointerdown = event => { start = { x: event.clientX, y: event.clientY }; };
        photo.onclick = event => {
            if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 12) {
                start = null;
                return;
            }
            start = null;
            toggleZoom();
        };
        photo.onkeydown = event => {
            if (!["Enter", " "].includes(event.key)) return;
            event.preventDefault();
            toggleZoom();
        };
        return photo;
    }

    renderQualityReview(quality) {
        const q = quality || {};
        const side = this.side.qualitySide || this.side.key;
        const review = node("section", "", "document-capture__quality");
        const title = node("strong", "Calidad de la fotografía", "document-capture__quality-title");
        const checks = node("ul", "", "document-capture__quality-list");
        for (const item of documentQualityChecks(q, side)) {
            const row = node("li", "", "document-capture__quality-check");
            row.dataset.state = item.state;
            const icon = node("span", item.state === "good" ? "✓" : item.state === "warning" ? "!" : "–",
                "document-capture__quality-icon");
            icon.setAttribute("aria-hidden", "true");
            const text = node("div", "", "document-capture__quality-text");
            text.append(node("strong", item.label), node("span", item.detail));
            row.append(icon, text);
            checks.append(row);
        }
        review.append(title, checks);
        const metaBadges = [];
        if (q.clipped === true || q.framed === false) metaBadges.push({ label: "Bordes incompletos", state: "warning" });
        else if (q.framed === true) metaBadges.push({ label: "Bordes completos", state: "good" });
        if (Number.isInteger(q.rotatedDegrees)) metaBadges.push({ label: "Orientación ajustada (" + q.rotatedDegrees + "°)", state: "good" });
        else if (q.orientation === "portrait") metaBadges.push({ label: "Orientación vertical corregida", state: "good" });
        else if (q.orientation === "landscape") metaBadges.push({ label: "Orientación horizontal", state: "good" });
        if (q.enhancementApplied === true) metaBadges.push({ label: "Imagen optimizada para lectura", state: "good" });
        if (metaBadges.length) {
            const meta = node("div", "", "document-capture__quality-meta");
            for (const badge of metaBadges) {
                const pill = node("span", badge.label, "document-capture__quality-pill");
                pill.dataset.state = badge.state;
                meta.append(pill);
            }
            review.append(meta);
        }
        const fieldSignals = [];
        const hasIneLabels = q.localLabelCount >= 2;
        if (side === "frontImage" && (q.localLegibility === "readable" || q.localLegibility === "review")) {
            const stateOf = count => count > 0 ? "good" : (hasIneLabels || q.localLegibility === "review") ? "warning" : "unknown";
            fieldSignals.push(
                { label: "Nombre", state: stateOf(q.nombreSignalCount) },
                { label: "CURP", state: stateOf(q.curpSignalCount) },
                { label: "Nacimiento", state: stateOf(q.nacimientoSignalCount) },
                { label: "Vigencia", state: stateOf(q.vigenciaLabelYearCount) }
            );
        } else if (side === "backImage" && (q.localLegibility === "readable" || q.localLegibility === "review")) {
            const mrzLine1Good = q.completeLineCount === 1;
            const mrzLine2Good = q.mrzSecondLineCount === 1;
            const mrzPartial = mrzLine1Good && q.mrzSecondLineCount === 0;
            const conflicting = q.localLegibilityReason === "conflicting_local_passes";
            const codesGood = (q.cicLabels > 0 && q.idLabels > 0) || (mrzLine1Good && mrzLine2Good);
            fieldSignals.push(
                { label: "MRZ línea 1 (IDMEX)", state: mrzLine1Good ? "good" : (conflicting || q.localLegibilityReason === "back_low_legibility") ? "warning" : "unknown" },
                { label: "MRZ línea 2 (datos)", state: mrzLine2Good ? "good" : (mrzPartial || conflicting || q.localLegibilityReason === "back_low_legibility") ? "warning" : "unknown" },
                { label: "Códigos (CIC / ID)", state: codesGood ? "good" : q.localLegibility === "review" ? "warning" : "unknown" }
            );
        }
        if (fieldSignals.length) {
            const fields = node("div", "", "document-capture__quality-fields");
            fields.setAttribute("aria-label", "Señales de campos clave");
            for (const item of fieldSignals) {
                const chip = node("span", (item.state === "good" ? "✓ " : item.state === "warning" ? "! " : "– ") + item.label, "document-capture__quality-pill");
                chip.dataset.state = item.state;
                fields.append(chip);
            }
            review.append(fields);
        }
        const hint = side === "frontImage"
            ? "Revisa el frente: en la vista ampliada, el nombre, la CURP, la fecha de nacimiento y el año de vigencia (4 dígitos) deben verse completos y legibles."
            : side === "backImage"
                ? "Revisa el reverso: comprueba en la vista ampliada que los números pequeños y las líneas de letras y números (MRZ) se lean completos."
                : "Revisa el documento ampliado y confirma que todos los datos se lean completos.";
        review.append(node("p", hint, "document-capture__quality-hint"),
            node("p", "Esta revisión es preliminar; Perfect Flow todavía no ha validado la identidad.", "document-capture__quality-note"));
        return review;
    }

    showPreview(image, { originalImage, source } = {}) {
        if (!this.valid() || this.disabled) return;
        this.setPhase("preview");
        this.clearPreview();
        this.preview = image;
        this.previewOriginal = originalImage?.base64 && originalImage.base64 !== image.base64 ? originalImage : null;
        this.previewRestricted = false;
        const preview = node("div", "", "document-capture__preview");
        const side = this.side.qualitySide || this.side.key;
        const zoomHint = node("span",
            "Toca la imagen para ampliar los datos.",
            "document-capture__zoom-hint");
        preview.append(
            this.zoomablePhoto(image, this.side.label, false, {
                autoExpand: false,
                side,
                onToggle: expanded => {
                    zoomHint.textContent = expanded
                        ? "Vista ampliada para inspección. Desliza para revisar o toca para ver completa."
                        : "Toca la imagen para ampliar los datos.";
                }
            }),
            zoomHint
        );
        const actions = node("div", "", "document-capture__actions");
        this.acceptButton = action("Continuar con esta foto", "document-capture__primary", () => this.accept());
        actions.append(action(source === "file" ? "Cambiar imagen" : "Repetir foto", "secondary-button", () => {
            this.showPreparation();
            if (source !== "file") this.openCamera();
        }), this.acceptButton);
        this.stage.replaceChildren(
            node("h3", "Revisa la foto: " + this.side.label, "document-capture__title"),
            preview,
            node("p",
                this.side.document === false
                    ? "Confirma que tu rostro se vea completo y nítido."
                    : "Confirma que tu identificación se vea completa y continúa para que Perfect Flow lea los datos.",
                "document-capture__help"),
            actions
        );
        this.syncDisabled();
    }

    accept() {
        if (!this.valid() || this.disabled || this.phase !== "preview" || !this.canAcceptPreview()) return;
        this.images[this.side.key] = this.preview;
        if (this.previewOriginal) this.originalImages[this.side.key] = this.previewOriginal;
        else delete this.originalImages[this.side.key];
        this.clearPreview();
        this.onChange({ ...this.images }, { ...this.originalImages });
        const next = this.sides.findIndex(side => !this.images[side.key]);
        if (next === -1) this.showSummary();
        else {
            this.index = next;
            this.showPreparation();
        }
    }

    showSummary() {
        this.setPhase("complete");
        this.renderSteps();
        const cards = node("div", "", "document-capture__summary");
        for (const [index, side] of this.sides.entries()) {
            const card = node("section", "", "document-capture__summary-item");
            card.append(node("span", side.label, "document-capture__summary-label"),
                this.imagePreview(this.images[side.key], side.label),
                action("Repetir " + side.label.toLowerCase(), "secondary-button", () => {
                    if (!this.valid() || this.disabled) return;
                    this.index = index;
                    delete this.images[side.key];
                    delete this.originalImages[side.key];
                    this.onChange({ ...this.images }, { ...this.originalImages });
                    this.showPreparation();
                }));
            cards.append(card);
        }
        this.stage.replaceChildren(node("h3", "Documentos preparados", "document-capture__title"),
            cards, node("p", "Las fotos quedan preparadas en esta sesión. Continúa sólo si son correctas.", "document-capture__help"));
        this.syncDisabled();
    }

    syncDisabled() {
        for (const control of this.root?.querySelectorAll?.("button,input") || []) control.disabled = this.disabled;
        if (this.captureButton) this.captureButton.disabled = this.disabled || this.phase !== "camera" || !this.cameraReady();
        for (const photo of this.previewZooms || []) {
            photo.tabIndex = this.disabled ? -1 : 0;
            photo.setAttribute("aria-disabled", String(this.disabled));
        }
        if (this.acceptButton) this.acceptButton.disabled = this.disabled || !this.canAcceptPreview();
    }

    setDisabled(disabled) {
        this.disabled = Boolean(disabled);
        if (this.disabled && (this.stream || ["opening", "processing"].includes(this.phase))) this.showPreparation();
        this.syncDisabled();
    }

    destroy() {
        if (!this.active) return;
        this.active = false;
        this.setPhase("closed");
        this.discardCapture();
        this.releaseCamera();
        document.removeEventListener?.("visibilitychange", this.handleVisibility);
        globalThis.window?.removeEventListener?.("pagehide", this.handleLeave);
        this.images = {};
        this.originalImages = {};
        this.clearPreview();
        this.stage?.replaceChildren();
        this.root?.replaceChildren();
        this.stage = null;
        this.root = null;
    }
}
