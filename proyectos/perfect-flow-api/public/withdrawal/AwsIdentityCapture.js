import DocumentCapture from "../shared/DocumentCapture.js";
export { readDocumentImage as readIneImage } from "../shared/DocumentCapture.js";
const identityIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const regionPattern = /^[a-z]{2}-[a-z-]+-\d$/;
const expiryBufferMs = 5000;
const regionLabels = {
    "us-east-1": "Virginia (Estados Unidos)",
    "us-west-2": "Oregón (Estados Unidos)",
    "eu-west-1": "Irlanda",
    "ap-northeast-1": "Tokio (Japón)",
    "ap-south-1": "Mumbai (India)",
    "sa-east-1": "São Paulo (Brasil)",
    "ap-southeast-5": "Malasia",
    "ap-southeast-7": "Tailandia"
};
let detectorLoad;

/** El SDK oficial se compila con Webpack en una entrada independiente y se carga solo cuando se necesita. */
export function loadLivenessDetector() {
    if (detectorLoad) return detectorLoad;
    const script = document.createElement("script");
    const styles = document.createElement("link");
    script.src = "/withdrawal-liveness-assets/index.js";
    script.async = true;
    styles.rel = "stylesheet";
    styles.href = "/withdrawal-liveness-assets/styles.css";
    detectorLoad = new Promise((resolve, reject) => {
        let timer;
        const cleanup = () => {
            clearTimeout(timer);
            script.onload = script.onerror = styles.onload = styles.onerror = null;
        };
        const fail = () => {
            cleanup();
            script.remove();
            styles.remove();
            reject(new Error("No fue posible cargar la captura oficial. Puedes consultar nuevamente."));
        };
        let loaded = 0;
        const done = () => {
            if (++loaded !== 2) return;
            const detector = globalThis.PerfectFlowLivenessCapture;
            if (!detector || typeof detector.mount !== "function") return fail();
            cleanup();
            resolve(detector);
        };
        script.onload = styles.onload = done;
        script.onerror = styles.onerror = fail;
        timer = setTimeout(fail, 30000);
        document.head.append(styles, script);
    }).catch(error => {
        detectorLoad = null;
        throw error;
    });
    return detectorLoad;
}

/** Frente y reverso primero; después se pide una única captura de vida en la sesión ya autorizada. */
export default class AwsIdentityCapture {
    constructor({ identitySessionId, region, request, onIdentity, onPending, progress, isCurrent,
        loadDetector = loadLivenessDetector, documentCaptureFactory = options => new DocumentCapture(options),
        cameraSupported = () => globalThis.isSecureContext && Boolean(navigator.mediaDevices?.getUserMedia) }) {
        this.identitySessionId = identitySessionId;
        this.region = region;
        this.request = request;
        this.onIdentity = onIdentity;
        this.onPending = onPending;
        this.progress = progress;
        this.isCurrent = isCurrent;
        this.loadDetector = loadDetector;
        this.documentCaptureFactory = documentCaptureFactory;
        this.cameraSupported = cameraSupported;
        this.images = {};
        this.originalImages = {};
        this.active = true;
        this.started = false;
        this.busy = false;
        this.completing = false;
    }

    element(tag, text = "", className) {
        const node = document.createElement(tag);
        node.textContent = text;
        if (className) node.className = className;
        return node;
    }

    valid() {
        return this.active && this.isCurrent();
    }

    route(action) {
        return "session/" + encodeURIComponent(this.identitySessionId) + "/" + action;
    }

    destroyDetector() {
        this.unmount?.();
        this.unmount = null;
        this.releaseCredentials?.();
        this.releaseCredentials = null;
    }

    destroy() {
        this.active = false;
        clearTimeout(this.timer);
        this.destroyDetector();
        this.documentCapture?.destroy();
        this.documentCapture = null;
        this.images = {};
        this.originalImages = {};
    }

    setProgress(title, state = "ready") {
        this.progress?.update({ activeStep: 1, title, state });
    }

    render(container) {
        this.container = container;
        const panel = this.element("section", "", "pld-flow__panel aws-liveness");
        panel.append(this.element("span", "IDENTIDAD SEGURA", "pld-flow__eyebrow"),
            this.element("h2", "Prepara tu INE"),
            this.element("p", "Toma o sube una fotografía del frente y otra del reverso de tu INE vigente. Comprueba que todos los datos se lean.", "help"));
        const documents = this.element("div", "", "aws-liveness__documents");
        panel.append(this.element("p", "Para comprobar tu identidad, las imágenes del INE y la captura biométrica se procesan mediante un proveedor tecnológico externo en " + (regionLabels[this.region] || this.region) + ". El proveedor devuelve imágenes de referencia y de auditoría, no el video completo de la prueba. Perfect Flow integra las evidencias disponibles en tu expediente.", "help"));
        this.notice = this.element("p", "La prueba de vida puede mostrar destellos de colores. Si tú o alguien de tu familia tiene antecedentes de fotosensibilidad, toma precauciones o cancela. La cámara de rostro no se iniciará hasta que prepares ambos lados de tu INE y continúes.", "help");
        this.notice.setAttribute("role", "status");
        this.submit = this.element("button", "Continuar a prueba de vida", "pld-flow__action");
        this.submit.type = "button";
        this.submit.onclick = () => this.start();
        const actions = this.element("div", "", "pld-flow__actions");
        const cancel = this.element("button", "Cancelar captura", "secondary-button");
        cancel.type = "button";
        cancel.onclick = () => this.pending("Has cancelado antes de iniciar la prueba. Puedes cerrar esta sesión o consultar el expediente.", false);
        this.cancelButton = cancel;
        actions.append(cancel, this.submit);
        panel.append(documents, this.notice, actions);
        this.form = panel;
        container.replaceChildren(panel);
        this.setProgress("Prepara tu identificación");
        this.documentCapture = this.documentCaptureFactory({
            allowFile: true,
            isCurrent: () => this.valid(),
            onChange: (images, originals = {}) => {
                if (!this.valid()) return;
                this.images = { ...images };
                this.originalImages = { ...originals };
                this.updateSubmit();
            }
        });
        this.documentCapture.render(documents);
        this.updateSubmit();
    }

    updateSubmit() {
        this.submit.disabled = this.busy || this.started || !this.images.frontImage || !this.images.backImage;
        this.documentCapture?.setDisabled(this.busy || this.started);
        if (this.cancelButton) this.cancelButton.disabled = this.busy || this.started;
    }

    /** Credenciales de corta duración solo en el cierre de esta captura; no archivos, URL ni almacenamiento del navegador. */
    validateStart(data) {
        const capture = data?.awsLiveness;
        const credentials = data?.credentials;
        const expiresAt = Date.parse(capture?.expiresAt);
        const expiration = Date.parse(credentials?.expiration);
        if (!identityIdPattern.test(capture?.sessionId || "") || capture?.region !== this.region ||
            !regionPattern.test(capture.region) || !Number.isFinite(expiresAt) || expiresAt <= Date.now() + expiryBufferMs ||
            !Number.isFinite(expiration) || expiration <= expiresAt || !credentials ||
            !["accessKeyId", "secretAccessKey", "sessionToken"].every(key => typeof credentials[key] === "string" && credentials[key])) {
            throw new Error("El servidor no confirmó la autorización de esta captura.");
        }
        return { capture, expiresAt, credentials: {
            accessKeyId: credentials.accessKeyId,
            secretAccessKey: credentials.secretAccessKey,
            sessionToken: credentials.sessionToken,
            expiration: new Date(expiration)
        } };
    }

    async start() {
        if (!this.valid() || this.busy || this.started || !this.images.frontImage || !this.images.backImage) return;
        if (!this.cameraSupported()) {
            this.notice.textContent = "La cámara no está disponible en este navegador. Abre esta sesión en un navegador seguro con cámara.";
            return;
        }
        this.busy = true;
        this.updateSubmit();
        this.setProgress("Preparando la captura", "loading");
        this.notice.textContent = "Preparando la captura oficial...";
        let detector;
        try {
            // Preparar los recursos de interfaz antes de iniciar la sesión de AWS (tres minutos de vigencia).
            detector = await this.loadDetector();
        } catch {
            if (!this.valid()) return;
            this.busy = false;
            this.updateSubmit();
            this.setProgress("Prepara tu identificación");
            this.notice.textContent = "No fue posible cargar la captura oficial. No se inició la prueba de vida; puedes volver a intentarlo.";
            return;
        }
        if (!this.valid()) return;
        this.started = true;
        this.notice.textContent = "Solicitando la autorización de captura...";
        try {
            const data = await this.request(this.route("aws-credentials"), {});
            if (!this.valid()) return;
            if (data?.identity?.sessionId === this.identitySessionId && data.identity.providerMode === "verificamex_v3") {
                // El backend confirmó que no envió la sesión AWS y decidió usar el respaldo. No se solicita otra.
                this.destroy();
                this.onIdentity(data.identity);
                return;
            }
            const { capture, expiresAt, credentials } = this.validateStart(data);
            this.expiry = expiresAt;
            this.mountDetector(detector, capture, credentials);
            if (this.valid() && !this.completing) this.timer = setTimeout(() => this.pending("La ventana de captura terminó. Consulta el estado antes de iniciar otro intento."), Math.max(0, expiresAt - Date.now()));
        } catch {
            // Podría haberse abierto una sesión; no solicitar credenciales ni crear otra automáticamente.
            if (this.valid()) this.pending("No se pudo confirmar la autorización de captura. Consulta el estado; no repitas la verificación.");
        }
    }

    mountDetector(detector, capture, temporary) {
        const panel = this.element("section", "", "pld-flow__panel aws-liveness");
        const host = this.element("div", "", "aws-liveness__detector");
        panel.append(this.element("span", "IDENTIDAD SEGURA", "pld-flow__eyebrow"),
            this.element("h2", "Prueba de vida"),
            this.element("p", "Sigue las instrucciones de captura en tiempo real.", "help"), host);
        const cancel = this.element("button", "Cancelar captura", "secondary-button");
        cancel.type = "button";
        cancel.onclick = () => this.pending("Captura cancelada. Consulta el estado antes de iniciar otro intento.");
        panel.append(cancel);
        this.documentCapture?.destroy();
        this.documentCapture = null;
        this.container.replaceChildren(panel);
        this.form = null;
        this.setProgress("Completa la prueba de vida", "waiting");
        let credentials = temporary;
        this.releaseCredentials = () => { credentials = null; };
        const credentialProvider = async () => {
            if (!this.valid() || !credentials || Date.now() >= this.expiry) throw new Error("La autorización de captura ya no está vigente.");
            return credentials;
        };
        this.unmount = detector.mount(host, {
            sessionId: capture.sessionId,
            region: capture.region,
            credentialProvider,
            onAnalysisComplete: () => this.complete(),
            onUserCancel: () => this.pending("Captura cancelada. Consulta el estado antes de iniciar otro intento."),
            onError: () => this.pending("La captura no se pudo completar. Consulta el estado antes de repetir la prueba.")
        });
    }

    async complete() {
        if (!this.valid() || this.completing) return;
        this.completing = true;
        clearTimeout(this.timer);
        // El callback oficial solo significa que terminó el análisis de captura, no que la identidad fue aprobada.
        this.destroyDetector();
        this.setProgress("Comprobando identidad", "loading");
        const panel = this.element("section", "", "pld-flow__panel aws-liveness");
        panel.append(this.element("h2", "Estamos verificando tu identidad"),
            this.element("p", "Consulta oficial de prueba de vida, coincidencia facial y datos de tu identificación. No necesitas repetir la captura.", "help"));
        this.container.replaceChildren(panel);
        await this.submitEvidence();
    }

    async submitEvidence() {
        if (!this.valid()) return;
        try {
            const row = await this.request(this.route("aws-complete"), {
                frontImage: this.images.frontImage,
                backImage: this.images.backImage,
                ...(this.originalImages.frontImage ? { frontOriginalImage: this.originalImages.frontImage } : {}),
                ...(this.originalImages.backImage ? { backOriginalImage: this.originalImages.backImage } : {})
            });
            if (!this.valid()) return;
            if (row?.status === "open" && row.reason === "LIVENESS_IN_PROGRESS") {
                // El backend aún no obtuvo un resultado terminal: reconsultar la misma finalización,
                // nunca crear otra captura. No se reintenta automáticamente ante un resultado incierto.
                if (Date.now() + 3000 < this.expiry) {
                    this.timer = setTimeout(() => this.submitEvidence(), 3000);
                    return;
                }
                return this.pending("La prueba de vida sigue pendiente. Consulta el estado de esta misma sesión.");
            }
            this.destroy();
            this.onIdentity(row);
        } catch {
            if (this.valid()) this.pending("El resultado de identidad todavía no está confirmado. Consulta el estado; no envíes los documentos otra vez.");
        }
    }

    pending(message, autoPoll = true) {
        if (!this.valid()) return;
        this.destroy();
        this.onPending(message, autoPoll);
    }
}
