const tokenPattern = /^[a-f0-9]{64}$/;
const sessionPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const id = location.pathname.split("/").pop();
const token = new URLSearchParams(location.hash.slice(1)).get("token");
if (window.self !== window.top) document.documentElement.classList.add("portal-embedded");
// La autorización no viaja en URL al servidor, ni se guarda en el navegador.
history.replaceState(null, "", location.pathname);
const byId = value => document.getElementById(value);
const panels = ["loading", "intro", "detector", "result"];
const pendingStates = ["opening", "capturing", "confirming"];

async function request(action, body) {
    const response = await fetch("/identity-liveness-api/" + encodeURIComponent(id) + "/" + action, {
        method: body === undefined ? "GET" : "POST", cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer",
        headers: { Authorization: "Bearer " + token, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const value = await response.json();
    if (!response.ok || !value.success) throw new Error("No se pudo consultar la sesión.");
    return value.data;
}

/** Carga el componente oficial de Amazon, no archivos de imagen ni una prueba simulada. */
function loadDetector() {
    return new Promise((resolve, reject) => {
        const css = document.createElement("link");
        const script = document.createElement("script");
        css.rel = "stylesheet";
        css.href = "/withdrawal-liveness-assets/styles.css";
        script.src = "/withdrawal-liveness-assets/index.js";
        script.async = true;
        let loaded = 0;
        const fail = () => {
            clearTimeout(timer);
            script.remove();
            css.remove();
            reject(new Error("Detector no disponible."));
        };
        const done = () => {
            if (++loaded !== 2) return;
            clearTimeout(timer);
            if (!globalThis.PerfectFlowLivenessCapture?.mount) return fail();
            resolve(globalThis.PerfectFlowLivenessCapture);
        };
        css.onload = script.onload = done;
        css.onerror = script.onerror = fail;
        const timer = setTimeout(fail, 30000);
        document.head.append(css, script);
    });
}

class LivenessPortal {
    constructor() {
        this.busy = false;
        this.finished = false;
        this.unmount = null;
        this.expiryTimer = null;
        this.releaseCredentials = null;
        this.captureStarted = false;
        byId("consent").addEventListener("change", () => { byId("start").disabled = !byId("consent").checked || this.busy; });
        byId("start").addEventListener("click", () => this.start());
        byId("check").addEventListener("click", () => this.check());
        window.addEventListener("pagehide", () => this.destroyCapture());
    }

    show(panel) {
        for (const name of panels) byId(name).hidden = name !== panel;
    }
    loading(message) {
        byId("loading").querySelector("p").textContent = message;
        this.show("loading");
    }
    destroyCapture() {
        clearTimeout(this.expiryTimer);
        this.expiryTimer = null;
        this.unmount?.();
        this.unmount = null;
        this.releaseCredentials?.();
        this.releaseCredentials = null;
        byId("detector").replaceChildren();
    }
    display(status, title, message, check = false) {
        this.destroyCapture();
        byId("result").dataset.status = status;
        byId("resultIcon").textContent = status === "verified" ? "✓" : status === "rejected" ? "×" : "◷";
        byId("resultTitle").textContent = title;
        byId("resultMessage").textContent = message;
        byId("check").hidden = !check;
        this.show("result");
    }
    render(state) {
        const states = {
            verified: ["Prueba de vida completada", "El resultado de la prueba está confirmado. Puedes volver al sitio del comercio."],
            rejected: ["Prueba de vida no aprobada", "El proveedor no confirmó la prueba. Consulta con el comercio antes de volver a intentarla."],
            review: ["Resultado en revisión", "La captura se recibió, pero su evidencia necesita revisión. Contacta al comercio."],
            reconciliation: ["Resultado sin confirmar", "El comercio debe consultar la sesión existente. No repitas la captura automáticamente."],
            expired: ["Sesión vencida", "Solicita una nueva sesión desde el sitio del comercio."],
            cancelled: ["Captura no disponible", "Vuelve al sitio del comercio para continuar."]
        };
        if (states[state?.status]) {
            this.finished = true;
            this.display(state.status, ...states[state.status]);
            try {
                if (window.parent && window.parent !== window) {
                    window.parent.postMessage({ source: "perfect-flow-liveness", sessionId: id, status: state.status }, window.location.origin);
                }
            } catch { /* noop */ }
            return;
        }
        if (state?.status === "prepared" && !this.captureStarted) {
            return this.show("intro");
        }
        if (pendingStates.includes(state?.status)) {
            return this.display("pending", "Estamos comprobando tu prueba", "Consulta el estado de esta misma sesión antes de repetirla.", true);
        }
        this.display("review", "Sesión no disponible", "Vuelve al sitio del comercio.");
    }
    async init() {
        if (!sessionPattern.test(id) || !tokenPattern.test(token || "")) {
            return this.display("expired", "Enlace no disponible", "Abre el enlace vigente que te proporcionó el comercio.");
        }
        if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
            return this.display("review", "Necesitas una cámara disponible", "Abre la sesión desde tu teléfono con HTTPS y habilita la cámara.");
        }
        try { this.render(await request("state")); }
        catch { this.display("expired", "Sesión no disponible", "Solicita un enlace vigente al comercio."); }
    }
    async start() {
        if (this.busy || this.captureStarted || this.finished || !byId("consent").checked) return;
        this.busy = true;
        byId("start").disabled = true;
        this.loading("Preparando la cámara...");
        try {
            // Si el componente no carga todavía, no se abre la sesión facturable.
            const detector = await loadDetector();
            this.captureStarted = true;
            this.loading("Solicitando la autorización de captura...");
            const data = await request("start", { consent: true });
            const capture = data?.awsLiveness;
            let credentials = data?.credentials;
            const expiry = Date.parse(capture?.expiresAt);
            const expiration = Date.parse(credentials?.expiration);
            if (!sessionPattern.test(capture?.sessionId || "") || !/^[a-z]{2}-[a-z-]+-\d$/.test(capture?.region || "") ||
                !Number.isFinite(expiry) || expiry <= Date.now() + 5000 || !Number.isFinite(expiration) ||
                expiration <= expiry || !["accessKeyId", "secretAccessKey", "sessionToken"].every(key => typeof credentials?.[key] === "string" && credentials[key])) {
                throw new Error("No se confirmó la autorización.");
            }
            credentials = { ...credentials, expiration: new Date(expiration) };
            this.releaseCredentials = () => { credentials = null; data.credentials = undefined; };
            this.show("detector");
            this.unmount = detector.mount(byId("detector"), {
                sessionId: capture.sessionId, region: capture.region,
                credentialProvider: async () => {
                    if (!credentials || Date.now() >= expiry) throw new Error("Captura vencida.");
                    return credentials;
                },
                onAnalysisComplete: () => this.complete(),
                onError: () => this.captureProblem(),
                onUserCancel: () => this.captureProblem()
            });
            this.expiryTimer = setTimeout(() => this.captureProblem(), Math.max(0, expiry - Date.now()));
        } catch {
            if (this.captureStarted) this.display("pending", "No se pudo confirmar la captura", "Consulta el resultado de la sesión existente.", true);
            else this.render({ status: "prepared" });
        } finally {
            this.busy = false;
            byId("start").disabled = !byId("consent").checked || this.captureStarted;
        }
    }
    captureProblem() {
        if (!this.finished) this.display("pending", "Captura interrumpida", "Consulta el resultado de esta sesión antes de solicitar otra.", true);
    }
    async complete() {
        if (this.finished) return;
        this.destroyCapture();
        await this.check();
    }
    async check() {
        if (this.busy || this.finished) return;
        this.busy = true;
        this.loading("Comprobando el resultado...");
        try {
            // El navegador no proporciona imágenes, puntuaciones ni decisiones.
            let state;
            for (let attempt = 0; attempt < 5; attempt++) {
                state = await request("result", {});
                if (!pendingStates.includes(state.status)) break;
                await new Promise(resolve => setTimeout(resolve, 3200));
            }
            this.render(state);
        } catch {
            this.display("pending", "Resultado pendiente", "No pudimos comprobar la respuesta. Consulta nuevamente sin repetir tu captura.", true);
        } finally { this.busy = false; }
    }
}

new LivenessPortal().init();
