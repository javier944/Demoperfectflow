/**
 * Carga diferida de OpenCV.js del mismo origen. La compilación WASM va embebida
 * en el recurso local; no hay descargas de terceros ni envíos de fotografías.
 */
let loading;

export function loadDocumentOpenCV() {
    if (!loading) {
        loading = new Promise((resolve, reject) => {
            const script = document.createElement("script");
            let settled = false;
            const finish = (error, cv) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (error) {
                    script.remove();
                    reject(error);
                } else {
                    resolve(cv);
                }
            };
            const timer = setTimeout(() => finish(new Error("OpenCV no está disponible.")), 20000);
            script.src = "/shared/opencv-5.0.0.js";
            script.async = true;
            script.onerror = () => {
                if (settled) return;
                finish(new Error("No se pudo cargar el encuadre automático."));
                // Un fallo de descarga no inició WASM; una captura futura puede volver a intentar.
                loading = undefined;
            };
            script.onload = async () => {
                try {
                    const cv = await window.cv;
                    if (!cv || typeof cv.Mat !== "function" || typeof cv.findContours !== "function"
                        || typeof cv.warpPerspective !== "function" || typeof cv.getPerspectiveTransform !== "function") {
                        throw new Error("OpenCV no está listo.");
                    }
                    finish(null, cv);
                } catch (error) {
                    finish(error);
                }
            };
            document.head.append(script);
        });
    }
    return loading;
}
