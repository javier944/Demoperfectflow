/** Adaptador local del worker de Tesseract: permite abortar incluso antes del arranque. */
module.exports = ({ workerPath, workerBlobURL, onWorker }) => {
    const expected = new URL("/shared/ocr/worker.min.js", window.location.href);
    if (workerBlobURL !== false || new URL(workerPath, window.location.href).href !== expected.href) {
        throw new Error("El motor de lectura local requiere un worker propio.");
    }
    const worker = new Worker(expected.href);
    try {
        if (typeof onWorker !== "function") throw new Error("Control de cancelación no disponible.");
        onWorker(worker);
        return worker;
    } catch (error) {
        worker.terminate();
        throw error;
    }
};
