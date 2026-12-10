import { mountInternalLivenessCapture } from "../shared/InternalLivenessCapture.js";
import LivenessDeviceChoice, { isLikelyMobileDevice, normalizeHandoffUrl } from "../shared/LivenessDeviceChoice.js";

const tokenPattern = /^[a-f0-9]{64}$/;
const sessionPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const id = location.pathname.split("/").pop();
const token = new URLSearchParams(location.hash.slice(1)).get("token");
if (window.self !== window.top) document.documentElement.classList.add("portal-embedded");
// La autorización no viaja en URL al servidor, ni se guarda en el navegador.
history.replaceState(null, "", location.pathname);
const byId = value => document.getElementById(value);
const panels = ["loading", "handoff", "intro", "detector", "result"];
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
        this.provider = null;
        this.mobileOrigin = null;
        this.preferLaptop = false;
        this.handoff = null;
        this.handoffTimer = null;
        this.handoffPolling = false;
        byId("consent").addEventListener("change", () => { byId("start").disabled = !byId("consent").checked || this.busy; });
        byId("start").addEventListener("click", () => this.start());
        byId("check").addEventListener("click", () => this.check());
        byId("backToMobile")?.addEventListener("click", () => this.returnToMobileHandoff());
        byId("backToMobileResult")?.addEventListener("click", () => this.returnToMobileHandoff());
        window.addEventListener("pagehide", () => {
            this.stopHandoffPoll();
            this.destroyHandoff();
            this.destroyCapture();
        });
    }

    show(panel) {
        for (const name of panels) {
            const node = byId(name);
            if (node) node.hidden = name !== panel;
        }
    }
    loading(message) {
        this.stopHandoffPoll();
        byId("loading").querySelector("p").textContent = message;
        this.show("loading");
    }
    stopHandoffPoll() {
        clearTimeout(this.handoffTimer);
        this.handoffTimer = null;
        this.handoffPolling = false;
    }
    destroyHandoff() {
        this.handoff?.destroy();
        this.handoff = null;
    }
    buildHandoffUrl() {
        if (!sessionPattern.test(id) || !tokenPattern.test(token || "")) return null;
        const origin = normalizeHandoffUrl(this.mobileOrigin)
            ? new URL(this.mobileOrigin).origin
            : window.location.origin;
        return normalizeHandoffUrl(`${origin}/identity-liveness/${encodeURIComponent(id)}#token=${token}`);
    }
    hasCameraSupport() {
        return Boolean(window.isSecureContext && navigator.mediaDevices?.getUserMedia);
    }
    showHandoff() {
        const handoffUrl = this.buildHandoffUrl();
        if (!handoffUrl) {
            this.preferLaptop = true;
            return this.showLaptopIntro();
        }
        if (!this.handoff) {
            this.handoff = new LivenessDeviceChoice({
                handoffUrl,
                onContinueLaptop: () => this.continueOnLaptop()
            });
            this.handoff.render(byId("handoff"));
        }
        this.show("handoff");
        this.startHandoffPoll();
    }
    continueOnLaptop() {
        if (this.finished || this.captureStarted) return;
        this.preferLaptop = true;
        this.stopHandoffPoll();
        this.destroyHandoff();
        this.showLaptopIntro();
    }
    returnToMobileHandoff() {
        if (this.finished || this.captureStarted) return;
        this.preferLaptop = false;
        this.showHandoff();
    }
    showLaptopIntro() {
        if (!this.hasCameraSupport()) {
            return this.display(
                "review",
                "Necesitas una cámara disponible",
                "No detectamos cámara disponible en este equipo. Escanea el código QR con tu celular para completar la prueba de vida.",
                false,
                !isLikelyMobileDevice() && Boolean(this.buildHandoffUrl())
            );
        }
        const backBtn = byId("backToMobile");
        if (backBtn) backBtn.hidden = isLikelyMobileDevice() || !this.buildHandoffUrl();
        this.show("intro");
    }
    startHandoffPoll() {
        if (this.handoffPolling || this.finished || this.preferLaptop || this.captureStarted) return;
        this.handoffPolling = true;
        const poll = async () => {
            if (!this.handoffPolling || this.finished || this.preferLaptop || this.captureStarted) return;
            try {
                const state = await request("state");
                if (!this.handoffPolling || this.finished || this.preferLaptop || this.captureStarted) return;
                if (state?.status && state.status !== "prepared") {
                    if (pendingStates.includes(state.status)) {
                        this.handoff?.updateStatus("Detectamos tu prueba de vida en curso desde tu celular. Esperando confirmación...");
                    } else {
                        this.stopHandoffPoll();
                        this.destroyHandoff();
                        this.render(state);
                        return;
                    }
                }
            } catch {
                // Reintentar silenciosamente hasta que el celular concluya o venza la sesión.
            }
            if (this.handoffPolling && !this.finished && !this.preferLaptop && !this.captureStarted) {
                this.handoffTimer = setTimeout(poll, 2500);
            }
        };
        this.handoffTimer = setTimeout(poll, 2500);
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
    display(status, title, message, check = false, showMobileOption = false) {
        this.stopHandoffPoll();
        this.destroyCapture();
        byId("result").dataset.status = status;
        byId("resultIcon").textContent = status === "verified" ? "✓" : status === "rejected" ? "×" : "◷";
        byId("resultTitle").textContent = title;
        byId("resultMessage").textContent = message;
        byId("check").hidden = !check;
        const backBtn = byId("backToMobileResult");
        if (backBtn) backBtn.hidden = !showMobileOption;
        this.show("result");
    }
    render(state) {
        if (state?.provider) this.provider = state.provider;
        if (state?.mobileOrigin) this.mobileOrigin = state.mobileOrigin;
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
            this.destroyHandoff();
            this.display(state.status, ...states[state.status]);
            try {
                if (window.parent && window.parent !== window) {
                    window.parent.postMessage({ source: "perfect-flow-liveness", sessionId: id, status: state.status }, window.location.origin);
                    // Aviso mínimo sin datos sensibles para que el comercio consulte su backend autenticado.
                    window.parent.postMessage("perfectflow:session-result", "*");
                }
            } catch { /* noop */ }
            return;
        }
        if (state?.status === "prepared" && !this.captureStarted) {
            if (!this.preferLaptop && !isLikelyMobileDevice()) {
                return this.showHandoff();
            }
            return this.showLaptopIntro();
        }
        if (pendingStates.includes(state?.status)) {
            if (!this.preferLaptop && !this.captureStarted && !isLikelyMobileDevice()) {
                this.showHandoff();
                this.handoff?.updateStatus("Detectamos tu prueba de vida en curso desde tu celular. Esperando confirmación...");
                return;
            }
            return this.display("pending", "Estamos comprobando tu prueba", "Consulta el estado de esta misma sesión antes de repetirla.", true);
        }
        this.display("review", "Sesión no disponible", "Vuelve al sitio del comercio.");
    }
    async init() {
        if (!sessionPattern.test(id) || !tokenPattern.test(token || "")) {
            return this.display("expired", "Enlace no disponible", "Abre el enlace vigente que te proporcionó el comercio.");
        }
        try {
            const state = await request("state");
            this.render(state);
        } catch {
            this.display("expired", "Sesión no disponible", "Solicita un enlace vigente al comercio.");
        }
    }
    async start() {
        if (this.busy || this.captureStarted || this.finished || !byId("consent").checked) return;
        this.busy = true;
        byId("start").disabled = true;
        this.loading("Preparando la cámara...");
        try {
            const useInternal = this.provider === "perfect_flow_liveness";
            let detector = null;
            if (!useInternal) {
                // Si el componente no carga todavía, no se abre la sesión facturable.
                detector = await loadDetector();
            }
            this.captureStarted = true;
            this.loading("Solicitando la autorización de captura...");
            const data = await request("start", { consent: true });
            if (data?.internalLiveness) {
                const internal = data.internalLiveness;
                const expiry = Date.parse(internal?.expiresAt);
                if (!sessionPattern.test(internal?.sessionId || "") ||
                    !tokenPattern.test(internal?.challengeToken || "") ||
                    !Array.isArray(internal?.steps) || internal.steps.length < 2 ||
                    !Number.isFinite(expiry) || expiry <= Date.now() + 5000) {
                    throw new Error("No se confirmó la autorización.");
                }
                this.show("detector");
                this.unmount = mountInternalLivenessCapture(byId("detector"), {
                    challengeToken: internal.challengeToken,
                    steps: internal.steps,
                    expiresAt: expiry,
                    onComplete: payload => this.completeInternal(payload),
                    onCancel: () => this.captureProblem(),
                    onError: () => this.captureProblem()
                });
                this.expiryTimer = setTimeout(() => this.captureProblem(), Math.max(0, expiry - Date.now()));
                return;
            }
            if (!detector) detector = await loadDetector();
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
    async completeInternal(payload) {
        if (this.busy || this.finished) return;
        this.destroyCapture();
        this.busy = true;
        this.loading("Verificando tu prueba de vida en servidor...");
        try {
            const state = await request("result", payload);
            this.render(state);
        } catch {
            this.display("pending", "Resultado pendiente", "No pudimos comprobar la respuesta. Consulta nuevamente sin repetir tu captura.", true);
        } finally { this.busy = false; }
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
