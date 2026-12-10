import DocumentCapture from "../shared/DocumentCapture.js";
import LoadingIndicator from "../shared/LoadingIndicator.js";
import { prepareDocumentStepPayload } from "../shared/SessionOriginalBudget.js";

const SESSION_UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const TOKEN_RE = /^[a-f0-9]{64}$/;

const SERVICE_META = {
    ine_ocr_front: {
        label: "Identificación oficial (frente)",
        desc: "Toma o sube una foto clara del frente de tu identificación oficial.",
        mode: "document",
        sides: [{ key: "image", qualitySide: "frontImage", label: "Frente de tu identificación" }]
    },
    ine_ocr_back: {
        label: "Identificación oficial (reverso)",
        desc: "Toma o sube una foto clara del reverso de tu identificación oficial.",
        mode: "document",
        sides: [{ key: "image", qualitySide: "backImage", label: "Reverso de tu identificación" }]
    },
    face_comparison: {
        label: "Comparación facial",
        desc: "Captura tu identificación y una fotografía actual de tu rostro para compararlas.",
        mode: "document",
        sides: [
            { key: "sourceImage", qualitySide: "frontImage", label: "Foto de tu identificación" },
            { key: "targetImage", document: false, label: "Foto actual de tu rostro" }
        ]
    },
    face_liveness: {
        label: "Prueba de vida",
        desc: "Realiza la captura en vivo usando tu cámara frontal. No se admiten fotos ni videos guardados.",
        mode: "liveness"
    },
    curp_renapo: {
        label: "Validación de CURP",
        desc: "Ingresa tu CURP de 18 caracteres para confirmar su vigencia.",
        mode: "curp"
    },
    ine_nominal: {
        label: "Validación oficial de identificación",
        desc: "Ingresa los códigos CIC e identificador ciudadano de tu credencial.",
        mode: "ine_nominal"
    },
    fiscal_rfc_validation: {
        label: "Validación de RFC",
        desc: "Ingresa tu RFC con homoclave para su comprobación fiscal.",
        mode: "rfc"
    }
};

const STATUS_LABELS = {
    open: "Abierta",
    in_progress: "En progreso",
    completed: "Completada",
    review: "En revisión",
    rejected: "No aprobada",
    expired: "Expirada",
    closed: "Cerrada",
    pending: "Pendiente",
    unavailable: "No disponible",
    not_applicable: "No aplica"
};

const formatDateTimeEs = iso => {
    if (!iso) return "";
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return "";
    const dd = String(d.getDate()).padStart(2, "0");
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const yyyy = d.getFullYear();
    const hh = String(d.getHours()).padStart(2, "0");
    const mi = String(d.getMinutes()).padStart(2, "0");
    return `${dd}/${mm}/${yyyy} ${hh}:${mi}`;
};

const byId = id => document.getElementById(id);

class IdentitySessionPortal {
    constructor() {
        if (window.self !== window.top) {
            document.documentElement.classList.add("portal-embedded");
        }
        this.sessionId = location.pathname.split("/").pop() || "";
        this.storageKey = `pf_id_sess_${this.sessionId}`;
        this.livenessStorageKey = `pf_id_sess_live_${this.sessionId}`;
        const hashToken = new URLSearchParams(location.hash.slice(1)).get("token");
        if (hashToken && TOKEN_RE.test(hashToken)) {
            this.token = hashToken;
            try { sessionStorage.setItem(this.storageKey, hashToken); } catch { /* noop */ }
            history.replaceState(null, "", location.pathname);
        } else {
            try { this.token = sessionStorage.getItem(this.storageKey) || ""; } catch { this.token = ""; }
        }

        this.session = null;
        this.activeServiceId = null;
        this.capture = null;
        this.livenessFrame = null;
        this.capturedImages = {};
        this.capturedOriginals = {};
        this.livenessInfo = this.readSavedLiveness();
        this.busy = false;
        this.parentOrigin = this.resolveParentOrigin();

        byId("stepConsent").addEventListener("change", () => this.syncSubmitEnabled());
        byId("submitStepBtn").addEventListener("click", () => void this.submitCurrentStep());
        byId("refreshStateBtn").addEventListener("click", () => void this.loadState());
        byId("closeSessionBtn").addEventListener("click", () => void this.closeSession());
        window.addEventListener("message", event => this.onLivenessMessage(event));
        window.addEventListener("pagehide", () => this.cleanupCapture());
    }

    resolveParentOrigin() {
        try {
            if (document.referrer) {
                const ref = new URL(document.referrer);
                if (ref.protocol === "https:" || (ref.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(ref.hostname))) {
                    return ref.origin;
                }
            }
        } catch { /* noop */ }
        return window.location.origin;
    }

    readSavedLiveness() {
        try {
            const raw = sessionStorage.getItem(this.livenessStorageKey);
            if (!raw) return null;
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed.portalUrl === "string" && parsed.portalUrl.includes("/identity-liveness/")) {
                return parsed;
            }
        } catch { /* noop */ }
        return null;
    }

    saveLiveness(info) {
        this.livenessInfo = info || null;
        try {
            if (info?.portalUrl) {
                sessionStorage.setItem(this.livenessStorageKey, JSON.stringify({
                    sessionId: info.sessionId || null,
                    portalUrl: info.portalUrl
                }));
            } else {
                sessionStorage.removeItem(this.livenessStorageKey);
            }
        } catch { /* noop */ }
    }

    onLivenessMessage(event) {
        if (event.origin !== window.location.origin) return;
        if (!this.livenessFrame || event.source !== this.livenessFrame.contentWindow) return;
        const msg = event.data;
        if (msg?.source !== "perfect-flow-liveness") return;
        if (this.activeServiceId === "face_liveness" && !this.busy) {
            void this.submitCurrentStep();
        }
    }

    cleanupCapture() {
        if (this.capture) {
            this.capture.destroy();
            this.capture = null;
        }
        if (this.livenessFrame) {
            try { this.livenessFrame.src = "about:blank"; } catch { /* noop */ }
            this.livenessFrame.remove();
            this.livenessFrame = null;
        }
        this.capturedImages = {};
        this.capturedOriginals = {};
    }

    setLoading(show, message = "Procesando solicitud...") {
        this.busy = show;
        const loading = byId("loadingPanel");
        byId("loadingMessage").textContent = message;
        loading.hidden = !show;
        byId("closeSessionBtn").disabled = show;
        byId("refreshStateBtn").disabled = show;
        if (this.capture) this.capture.setDisabled(show);
        this.syncSubmitEnabled();
    }

    setAlert(message = "") {
        const box = byId("alertBanner");
        if (!message) {
            box.hidden = true;
            box.textContent = "";
            return;
        }
        box.textContent = message;
        box.hidden = false;
    }

    async api(path, body) {
        const response = await fetch(`/identity-session-api/${encodeURIComponent(this.sessionId)}${path}`, {
            method: body === undefined ? "GET" : "POST",
            cache: "no-store",
            credentials: "omit",
            referrerPolicy: "no-referrer",
            headers: {
                Authorization: `Bearer ${this.token}`,
                ...(body === undefined ? {} : { "Content-Type": "application/json" })
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.success !== true) {
            throw new Error(data.message || "No fue posible procesar la solicitud.");
        }
        return data.data;
    }

    notifyParent(session) {
        if (!session || !this.parentOrigin) return;
        try {
            const payload = {
                source: "perfect-flow-identity-session",
                sessionId: session.sessionId,
                status: session.status
            };
            if (window.parent && window.parent !== window) {
                window.parent.postMessage(payload, this.parentOrigin);
                // Aviso mínimo sin datos sensibles para que el comercio consulte su backend autenticado.
                window.parent.postMessage("perfectflow:session-result", "*");
            }
            if (window.opener && !window.opener.closed) window.opener.postMessage(payload, this.parentOrigin);
        } catch { /* noop */ }
    }

    async init() {
        LoadingIndicator.install(window);
        if (!SESSION_UUID_RE.test(this.sessionId) || !TOKEN_RE.test(this.token)) {
            this.setLoading(false);
            this.setAlert("El enlace de verificación es inválido o expiró.");
            return;
        }
        await this.loadState();
    }

    async loadState() {
        this.setAlert("");
        this.setLoading(true, "Consultando el estado de tu verificación...");
        try {
            const session = await this.api("/state");
            this.renderSession(session);
        } catch (error) {
            this.setAlert(error.message || "No fue posible cargar la sesión.");
            byId("activeStepPanel").hidden = true;
        } finally {
            this.setLoading(false);
        }
    }

    renderSession(session) {
        this.session = session;
        const meta = byId("sessionMeta");
        meta.hidden = false;

        const badge = byId("statusBadge");
        badge.dataset.status = session.status;
        badge.textContent = STATUS_LABELS[session.status] || session.status;

        const totalSteps = (session.steps || []).filter(s => s.status !== "not_applicable").length;
        const doneSteps = (session.steps || []).filter(s => s.status === "completed").length;
        byId("progressText").textContent = `${doneSteps} de ${totalSteps} pasos completados`;
        byId("expiryText").textContent = session.expiresAtUtc
            ? `Vigencia hasta: ${formatDateTimeEs(session.expiresAtUtc)}`
            : "";

        const isActive = ["open", "in_progress"].includes(session.status);
        byId("closeSessionBtn").hidden = !isActive;

        const list = byId("stepsList");
        list.replaceChildren();
        const nextServiceId = isActive ? session.nextStep?.serviceId || null : null;
        for (const step of session.steps || []) {
            const li = document.createElement("li");
            li.className = "id-session-step-item";
            li.dataset.serviceId = step.serviceId;
            li.dataset.status = step.status;
            li.dataset.active = String(step.serviceId === nextServiceId);

            const label = document.createElement("span");
            label.className = "id-session-step-item__label";
            label.textContent = SERVICE_META[step.serviceId]?.label || step.serviceId;

            const tag = document.createElement("span");
            tag.className = "id-session-step-item__tag";
            const statusText = STATUS_LABELS[step.status] || step.status;
            tag.textContent = step.reusedFromOperationId ? `${statusText} (reutilizado)` : statusText;

            li.append(label, tag);
            list.append(li);
        }
        byId("stepsPanel").hidden = false;

        if (!isActive) {
            this.cleanupCapture();
            this.saveLiveness(null);
            try { sessionStorage.removeItem(this.storageKey); } catch { /* noop */ }
            byId("activeStepPanel").hidden = true;
            this.renderOutcome(session);
            this.notifyParent(session);
            return;
        }

        byId("outcomePanel").hidden = true;
        if (nextServiceId) {
            const stepChanged = this.activeServiceId !== nextServiceId;
            this.activeServiceId = nextServiceId;
            this.renderActiveStep(nextServiceId, stepChanged);
        } else {
            this.cleanupCapture();
            byId("activeStepPanel").hidden = true;
        }
    }

    renderActiveStep(serviceId, stepChanged) {
        const cfg = SERVICE_META[serviceId] || { label: serviceId, desc: "Completa este paso para continuar.", mode: "curp" };
        const stepObj = (this.session?.steps || []).find(s => s.serviceId === serviceId);
        byId("activeStepPanel").hidden = false;
        byId("stepTitle").textContent = cfg.label;
        byId("stepDescription").textContent = cfg.desc;

        if (!stepChanged && cfg.mode === "document" && this.capture) {
            this.syncSubmitEnabled();
            return;
        }

        this.cleanupCapture();
        const captureHost = byId("stepCaptureHost");
        const fieldsHost = byId("stepFieldsHost");
        captureHost.replaceChildren();
        fieldsHost.replaceChildren();
        byId("stepConsent").checked = false;

        if (cfg.mode === "document") {
            byId("consentWrap").hidden = false;
            byId("submitStepBtn").textContent = "Enviar verificación";
            this.capture = new DocumentCapture({
                sides: cfg.sides,
                allowFile: true,
                onChange: (images, originals = {}) => {
                    this.capturedImages = images || {};
                    this.capturedOriginals = originals || {};
                    this.syncSubmitEnabled();
                }
            });
            this.capture.render(captureHost);
        } else if (cfg.mode === "liveness") {
            byId("consentWrap").hidden = false;
            const box = document.createElement("div");
            box.className = "id-session-liveness-box";
            const resumeUrl = stepObj?.livenessPortalUrl || this.livenessInfo?.portalUrl || null;
            if (stepObj?.livenessPortalUrl && stepObj.livenessPortalUrl !== this.livenessInfo?.portalUrl) {
                this.saveLiveness({ sessionId: stepObj.livenessSessionId || null, portalUrl: stepObj.livenessPortalUrl });
            }
            if (stepObj?.status === "in_progress" || resumeUrl) {
                const info = document.createElement("p");
                info.className = "id-session-meta__sub";
                info.textContent = "Completa la captura en vivo aquí dentro de tu misma sesión y, al finalizar, confirma el resultado sin repetir la prueba.";
                box.append(info);
                if (resumeUrl) {
                    const frame = document.createElement("iframe");
                    frame.className = "id-session-liveness-frame";
                    let safeFrameUrl = resumeUrl;
                    try {
                        const parsed = new URL(resumeUrl, window.location.origin);
                        const isLoopback = ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
                        const isPrivateLan = /^(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/.test(parsed.hostname);
                        if (isLoopback && isPrivateLan && parsed.pathname.startsWith("/identity-liveness/")) {
                            safeFrameUrl = `${window.location.origin}${parsed.pathname}${parsed.search}${parsed.hash}`;
                        }
                    } catch { /* conserva resumeUrl */ }
                    frame.src = safeFrameUrl;
                    frame.title = "Captura en vivo de prueba de vida";
                    frame.allow = "camera";
                    this.livenessFrame = frame;
                    box.append(frame);
                }
                byId("submitStepBtn").textContent = "Consultar resultado de prueba de vida";
                byId("stepConsent").checked = true;
            } else {
                const info = document.createElement("p");
                info.className = "id-session-meta__sub";
                info.textContent = "La captura segura en vivo se abrirá aquí mismo con tu cámara frontal, sin salir de esta sesión.";
                box.append(info);
                byId("submitStepBtn").textContent = "Preparar prueba de vida";
            }
            fieldsHost.append(box);
        } else if (cfg.mode === "curp") {
            byId("consentWrap").hidden = false;
            byId("submitStepBtn").textContent = "Validar CURP";
            fieldsHost.append(this.makeField("inputCurp", "CURP (18 caracteres)", { maxLength: 18, placeholder: "Ej. GALA900515MDFRRL09", uppercase: true }));
        } else if (cfg.mode === "ine_nominal") {
            byId("consentWrap").hidden = false;
            byId("submitStepBtn").textContent = "Validar credencial";
            fieldsHost.append(
                this.makeField("inputCic", "CIC (8 o 9 dígitos)", { maxLength: 9, placeholder: "123456789" }),
                this.makeField("inputIdCiudadano", "Identificador ciudadano (8 o 9 dígitos)", { maxLength: 9, placeholder: "987654321" }),
                this.makeSelect("inputIneModel", "Modelo de credencial", [
                    { value: "E", label: "Modelo E / G / H" },
                    { value: "D", label: "Modelo D" }
                ])
            );
        } else if (cfg.mode === "rfc") {
            byId("consentWrap").hidden = false;
            byId("submitStepBtn").textContent = "Validar RFC";
            fieldsHost.append(this.makeField("inputRfc", "RFC con homoclave", { maxLength: 13, placeholder: "Ej. GALA900515741", uppercase: true }));
        }
        this.syncSubmitEnabled();
    }

    makeField(id, labelText, { maxLength = 64, placeholder = "", uppercase = false } = {}) {
        const wrap = document.createElement("div");
        wrap.className = "id-session-field";
        const label = document.createElement("label");
        label.htmlFor = id;
        label.textContent = labelText;
        const input = document.createElement("input");
        input.id = id;
        input.type = "text";
        input.maxLength = maxLength;
        input.placeholder = placeholder;
        input.autocomplete = "off";
        input.addEventListener("input", () => {
            if (uppercase) input.value = input.value.toUpperCase();
            this.syncSubmitEnabled();
        });
        wrap.append(label, input);
        return wrap;
    }

    makeSelect(id, labelText, options) {
        const wrap = document.createElement("div");
        wrap.className = "id-session-field";
        const label = document.createElement("label");
        label.htmlFor = id;
        label.textContent = labelText;
        const select = document.createElement("select");
        select.id = id;
        for (const opt of options) {
            const option = document.createElement("option");
            option.value = opt.value;
            option.textContent = opt.label;
            select.append(option);
        }
        select.addEventListener("change", () => this.syncSubmitEnabled());
        wrap.append(label, select);
        return wrap;
    }

    canSubmitCurrentStep() {
        if (this.busy || !this.activeServiceId) return false;
        const cfg = SERVICE_META[this.activeServiceId];
        if (!cfg) return false;
        if (!byId("stepConsent").checked) return false;
        if (cfg.mode === "document") {
            return cfg.sides.every(side => Boolean(this.capturedImages[side.key]?.base64));
        }
        if (cfg.mode === "liveness") return true;
        if (cfg.mode === "curp") {
            return /^[A-Z0-9]{18}$/.test((byId("inputCurp")?.value || "").trim().toUpperCase());
        }
        if (cfg.mode === "ine_nominal") {
            return /^\d{8,9}$/.test((byId("inputCic")?.value || "").trim()) &&
                /^\d{8,9}$/.test((byId("inputIdCiudadano")?.value || "").trim());
        }
        if (cfg.mode === "rfc") {
            return /^[A-Z&Ñ]{3,4}\d{6}[A-Z0-9]{3}$/.test((byId("inputRfc")?.value || "").trim().toUpperCase());
        }
        return false;
    }

    syncSubmitEnabled() {
        byId("submitStepBtn").disabled = !this.canSubmitCurrentStep();
    }

    async buildStepPayload() {
        const cfg = SERVICE_META[this.activeServiceId];
        if (cfg.mode === "document") {
            const prepared = await prepareDocumentStepPayload({
                sides: cfg.sides,
                capturedImages: this.capturedImages,
                capturedOriginals: this.capturedOriginals
            });
            return { payload: prepared.payload, error: prepared.error };
        }
        if (cfg.mode === "liveness") {
            const stepObj = (this.session?.steps || []).find(s => s.serviceId === "face_liveness");
            return { payload: stepObj?.status === "in_progress" ? { sync: true } : {}, error: null };
        }
        if (cfg.mode === "curp") {
            return { payload: { consent: true, curp: (byId("inputCurp")?.value || "").trim().toUpperCase() }, error: null };
        }
        if (cfg.mode === "ine_nominal") {
            return {
                payload: {
                    consent: true,
                    cic: (byId("inputCic")?.value || "").trim(),
                    idCiudadano: (byId("inputIdCiudadano")?.value || "").trim(),
                    model: byId("inputIneModel")?.value || "E"
                },
                error: null
            };
        }
        if (cfg.mode === "rfc") {
            return { payload: { consent: true, rfc: (byId("inputRfc")?.value || "").trim().toUpperCase() }, error: null };
        }
        return { payload: { consent: true }, error: null };
    }

    async submitCurrentStep() {
        if (!this.canSubmitCurrentStep()) return;
        const serviceId = this.activeServiceId;
        this.setAlert("");
        const { payload, error } = await this.buildStepPayload();
        if (error || !payload) {
            this.setAlert(error || "No fue posible preparar las fotografías dentro del límite seguro de envío.");
            return;
        }
        this.setLoading(true, "Procesando paso de verificación...");
        try {
            const result = await this.api(`/steps/${encodeURIComponent(serviceId)}`, payload);
            if (result.liveness?.portalUrl) {
                this.saveLiveness(result.liveness);
            } else if (serviceId === "face_liveness" && result.step?.status !== "in_progress") {
                this.saveLiveness(null);
            }
            this.renderSession(result.session);
            if (serviceId === "face_liveness" && (result.liveness?.portalUrl || result.step?.livenessPortalUrl) && result.step?.status === "in_progress") {
                this.renderActiveStep("face_liveness", true);
            }
        } catch (error) {
            this.setAlert(error.message || "No fue posible procesar este paso.");
        } finally {
            this.setLoading(false);
        }
    }

    async closeSession() {
        this.cleanupCapture();
        this.saveLiveness(null);
        this.setAlert("");
        this.setLoading(true, "Cerrando sesión de verificación...");
        try {
            const closed = await this.api("/close", {});
            this.renderSession(closed);
        } catch (error) {
            this.setAlert(error.message || "No fue posible cerrar la sesión.");
        } finally {
            this.setLoading(false);
        }
    }

    renderOutcome(session) {
        const panel = byId("outcomePanel");
        panel.hidden = false;
        const titles = {
            completed: "Verificación completada",
            review: "Verificación en revisión",
            rejected: "Verificación no aprobada",
            closed: "Sesión cerrada",
            expired: "Sesión expirada"
        };
        const messages = {
            completed: "Todos los controles solicitados en esta sesión fueron completados.",
            review: "Uno o más controles requieren revisión adicional. No se ha emitido aprobación automática.",
            rejected: "No fue posible aprobar la verificación con la evidencia proporcionada.",
            closed: "La sesión se cerró antes de completar todos los controles.",
            expired: "El tiempo de vigencia de la sesión finalizó."
        };
        byId("outcomeTitle").textContent = titles[session.status] || "Sesión finalizada";
        byId("outcomeMessage").textContent = messages[session.status] || "Proceso concluido.";
        byId("outcomeNote").textContent = session.outcomeSummary?.corroborationNote || "";

        const evList = byId("outcomeEvidences");
        evList.replaceChildren();
        for (const ev of session.evidences || []) {
            const li = document.createElement("li");
            const label = SERVICE_META[ev.serviceId]?.label || ev.serviceId;
            const st = STATUS_LABELS[ev.status] || ev.status;
            li.textContent = `${label}: ${st}${ev.reused ? " (evidencia vigente reutilizada)" : ""}`;
            evList.append(li);
        }
    }
}

new IdentitySessionPortal().init();
