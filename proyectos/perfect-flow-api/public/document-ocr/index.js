/** Adaptador privado de Tesseract, cargado sólo al usar un documento. */
import { createWorker } from "tesseract.js";

const directory = "/shared/ocr";
const maxImageBytes = 2 * 1024 * 1024;

function localImageBytes(image) {
    if (typeof image === "string") {
        const data = /^data:image\/(?:jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(image);
        if (!data || data[1].length > Math.ceil(maxImageBytes / 3) * 4) throw new Error("Imagen local no válida.");
        const decoded = atob(data[1]);
        if (!decoded.length || decoded.length > maxImageBytes) throw new Error("Imagen local fuera de límite.");
        const bytes = new Uint8Array(decoded.length);
        for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i);
        return bytes;
    }
    if (image instanceof Blob && image.size > 0 && image.size <= maxImageBytes && ["image/jpeg", "image/png"].includes(image.type)) return image;
    if (image instanceof Uint8Array && image.byteLength > 0 && image.byteLength <= maxImageBytes) return image;
    throw new Error("La lectura de calidad sólo admite una imagen local.");
}

function createLocalWorker({ signal } = {}) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new Error("Lectura local cancelada."));
        let nativeWorker;
        let finished = false;
        const finishError = (message) => {
            if (finished) return;
            finished = true;
            signal?.removeEventListener("abort", abort);
            nativeWorker?.terminate();
            reject(new Error(message));
        };
        const abort = () => finishError("Lectura local cancelada.");
        signal?.addEventListener("abort", abort, { once: true });
        createWorker("spa", 1, {
            workerPath: directory + "/worker.min.js",
            corePath: directory,
            langPath: directory,
            cacheMethod: "none",
            gzip: true,
            workerBlobURL: false,
            logging: false,
            logger: () => {},
            errorHandler: () => finishError("Lectura local no disponible."),
            onWorker: (worker) => {
                nativeWorker = worker;
                if (finished || signal?.aborted) worker.terminate();
            },
        }).then(worker => {
            if (finished || signal?.aborted) {
                worker.terminate();
                return abort();
            }
            finished = true;
            signal?.removeEventListener("abort", abort);
            resolve({
                recognize: (image, options = {}, output = { text: true, blocks: true }) =>
                    worker.recognize(localImageBytes(image), options, output),
                terminate: () => worker.terminate(),
            });
        }).catch(() => finishError("Lectura local no disponible."));
    });
}

window.PerfectFlowDocumentOcr = Object.freeze({ createLocalWorker });
