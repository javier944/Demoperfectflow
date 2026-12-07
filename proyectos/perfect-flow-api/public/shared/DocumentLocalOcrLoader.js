/** Carga diferida del OCR local. No se inician workers hasta solicitar una lectura. */
let loading;

function loadDocumentOcrEngine() {
    if (!loading) {
        loading = new Promise((resolve, reject) => {
            const script = document.createElement("script");
            let settled = false;
            const finish = (error, engine) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (error) {
                    script.remove();
                    reject(error);
                } else resolve(engine);
            };
            const timer = setTimeout(() => finish(new Error("Motor de lectura no disponible.")), 20000);
            script.src = "/shared/ocr/engine/index.js";
            script.async = true;
            script.onerror = () => finish(new Error("Motor de lectura no disponible."));
            script.onload = () => {
                const engine = window.PerfectFlowDocumentOcr;
                if (typeof engine?.createLocalWorker !== "function") return finish(new Error("Motor de lectura no disponible."));
                finish(null, engine);
            };
            document.head.append(script);
        }).catch(error => {
            loading = undefined;
            throw error;
        });
    }
    return loading;
}

function waitForEngine(signal) {
    if (!signal) return loadDocumentOcrEngine();
    if (signal.aborted) return Promise.reject(new Error("Lectura local cancelada."));
    return new Promise((resolve, reject) => {
        const abort = () => reject(new Error("Lectura local cancelada."));
        signal.addEventListener("abort", abort, { once: true });
        loadDocumentOcrEngine().then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
}

export async function createDocumentOcrWorker({ signal } = {}) {
    const engine = await waitForEngine(signal);
    if (signal?.aborted) throw new Error("Lectura local cancelada.");
    return engine.createLocalWorker({ signal });
}
