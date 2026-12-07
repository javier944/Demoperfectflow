import IdentityDeviceChoice from "./IdentityDeviceChoice.js";
import AwsIdentityCapture from "./AwsIdentityCapture.js";
import PldExpedientFlow from "./PldExpedientFlow.js";
import PldProfileFlow from "./PldProfileFlow.js";
import { sessionMessage, sessionErrorMessage } from "../shared/sessionMessage.js";

const activeIdentityStates = ["creating", "open", "verifying"];
const identityStates = {
    creating: "Preparando sesión de identidad",
    open: "Completa la captura",
    verifying: "Verificando tus datos",
    verified: "Identidad validada",
    review: "La identidad requiere revisión",
    failed: "La identidad no fue confirmada",
    unavailable: "No se pudo completar la verificación"
};

/** Identidad y expediente del titular, en la sesión de retiro que abrió Perfect Flow. */
export default class WithdrawalPldFlow {
    constructor({ sessionId, container, send = (...args) => fetch(...args), onReady, onReload, progress, awsCaptureOptions = {} }) {
        this.sessionId = sessionId;
        this.container = container;
        this.send = send;
        this.onReady = onReady;
        this.onReload = onReload;
        this.progress = progress;
        this.generation = 0;
        this.awsCaptureOptions = awsCaptureOptions;
    }

    element(tag, text = "", className) {
        const node = document.createElement(tag);
        node.textContent = text;
        if (className) node.className = className;
        return node;
    }

    button(text, action, secondary = false) {
        const button = this.element("button", text, secondary ? "secondary-button" : "pld-flow__action");
        button.type = "button";
        button.onclick = action;
        return button;
    }

    isCurrent(generation) {
        return this.generation === generation && !this.controller?.signal.aborted;
    }

    releaseAwsCapture() {
        this.awsCapture?.destroy();
        this.awsCapture = null;
    }

    cancel() {
        this.releaseAwsCapture();
        this.generation++;
        this.controller?.abort();
        clearTimeout(this.timer);
        this.captureChoice = null;
        this.captureView = null;
        this.expedient = null;
        this.registeredRfcAttempt = null;
        this.busy = false;
        this.polling = false;
        this.container.classList.remove("pld-flow");
    }

    request = async (route, options = {}) => {
        const timeout = AbortSignal.timeout(90000);
        const signal = this.controller ? AbortSignal.any([this.controller.signal, timeout]) : timeout;
        const path = `/withdrawal-api/${encodeURIComponent(this.sessionId)}/pld/${route}`;
        const response = await this.send(path, { ...options, signal, cache: "no-store" });
        const body = await response.json();
        if (!response.ok || body?.success !== true) {
            const problem = new Error(sessionMessage(body?.message) || "No fue posible confirmar la operación.");
            problem.code = body?.code;
            problem.status = response.status;
            throw problem;
        }
        return body.data;
    };

    async start(data) {
        this.cancel();
        this.controller = new AbortController();
        const generation = this.generation;
        this.clabe = data.clabe;
        this.customerName = data.customerName || "";
        this.container.classList.add("pld-flow");
        this.showLoading("Consultando tu expediente PLD...");
        try {
            const summary = await this.request("expedient");
            if (this.isCurrent(generation)) return await this.showSummary(summary, generation);
        } catch (error) {
            if (this.isCurrent(generation)) this.showError(sessionErrorMessage(error), [403, 404, 409, 410].includes(error.status) ? this.onReload : () => this.start(data));
        }
    }

    showLoading(message) {
        this.releaseAwsCapture();
        if (this.progress) {
            this.progress.update({ activeStep: 1, title: message, state: "loading" });
            this.container.replaceChildren();
            return;
        }
        const status = this.element("p", message, "pf-loading-card");
        status.setAttribute("role", "status");
        this.container.replaceChildren(status);
    }

    showError(message, action) {
        this.releaseAwsCapture();
        const panel = this.element("section", "", "pld-flow__panel pld-flow__panel--warning");
        panel.append(this.element("h2", "No se pudo continuar"), this.element("p", message, "help"));
        this.container.replaceChildren(panel, this.button("Consultar nuevamente", action || this.onReload, true));
        this.progress?.update({ activeStep: 1, title: "Consulta el estado de la sesión", state: "error" });
    }

    showSummary(summary, generation) {
        const policy = summary?.withdrawalPld;
        if (!policy || !Array.isArray(policy.pending)) return this.showError("El servidor no devolvió los requisitos de tu retiro.", this.onReload);
        if (policy.ready === true) {
            this.container.replaceChildren(this.element("p", "Los requisitos de este retiro están listos.", "verified-label"));
            this.progress?.update({ activeStep: 1, title: "Requisitos del retiro completos" });
            this.showContinue(generation, summary);
            return;
        }
        if (policy.pending.includes("identity")) {
            this.reverify = summary.identity?.verified === true;
            const current = summary.identitySession;
            if (current && activeIdentityStates.includes(current.status)) {
                this.renderIdentity(current, generation);
            } else {
                if (current) this.intent = null;
                this.showIdentityAction(current && identityStates[current.status] || "Para tu retiro necesitamos verificar tu INE y prueba de vida.", Boolean(current), current);
            }
        } else {
            return this.showExpedient(generation, summary);
        }
    }

    showIdentityAction(message, warning = false, result = null) {
        this.releaseAwsCapture();
        clearTimeout(this.timer);
        this.captureChoice = this.captureView = null;
        this.busy = false;
        const panel = this.element("section", "", "pld-flow__panel" + (warning ? " pld-flow__panel--warning" : ""));
        panel.append(this.element("span", "IDENTIDAD SEGURA", "pld-flow__eyebrow"),
            this.element("h2", warning ? "Revisa tu verificación" : "Verifica tu identidad"), this.element("p", message, "help"));
        const awsIdentity = ["aws_verificamex_hybrid", "aws_only"].includes(result?.providerMode);
        if (awsIdentity && ["OFFICIAL_IDENTITY_CHECKS_REQUIRED", "RECONCILIATION_PENDING"].includes(result.reason)) {
            return this.showIdentityPending(result.reason === "OFFICIAL_IDENTITY_CHECKS_REQUIRED"
                ? "Recibimos la validación biométrica, pero todavía faltan comprobaciones oficiales de tu identidad. No necesitas repetir la captura. Contacta al comercio para completar la revisión."
                : "La verificación está pendiente de conciliación. No repitas la captura ni envíes los documentos otra vez. Contacta al comercio si necesitas ayuda.");
        }
        if (!awsIdentity && result?.providerStatus === "FINISHED" && result.result === 100) {
            panel.append(this.element("p", "Comprobación de identidad recibida (100/100).", "verified-label"));
            if (Number.isFinite(result.faceMatch)) panel.append(this.element("p", "Coincidencia facial: " + result.faceMatch.toFixed(2) + "%.", "help"));
            if (result.reason === "PREVIOUS_IDENTITY_CONFLICT") panel.append(this.element("p", "La identidad verificada no coincide con los datos del perfil previo. Contacta al comercio para corregirlos.", "help"));
            else if (result.reason === "IDENTITY_DATA_MISMATCH") panel.append(this.element("p", "Perfect Flow debe revisar la coincidencia y los datos de identidad.", "help"));
        }
        this.container.replaceChildren(panel, this.button(warning ? "Revisar e intentar nuevamente" : "Verificar INE y prueba de vida", () => this.showConsent()));
        this.progress?.update({ activeStep: 1, title: warning ? "Tu identidad necesita atención" : "Verifica tu identidad", state: warning ? "waiting" : "ready" });
    }

    async showConsent() {
        if (this.busy) return;
        this.busy = true;
        const generation = this.generation;
        this.showLoading("Preparando verificación de identidad...");
        try {
            const consent = await this.request("consent");
            if (!this.isCurrent(generation)) return;
            if (typeof consent?.version !== "string" || typeof consent?.text !== "string") throw new Error("No se pudo consultar el consentimiento vigente.");
            const panel = this.element("section", "", "pld-flow__panel");
            panel.append(this.element("span", "IDENTIDAD", "pld-flow__eyebrow"), this.element("h2", "Verificación real de identidad"),
                this.element("p", "Ten a la mano tu INE vigente y permite el acceso a la cámara para la prueba de vida.", "help"));
            const player = this.element("div", "", "pld-flow__player");
            player.append(this.element("span", "TITULAR DEL RETIRO"), this.element("strong", this.customerName || "Identidad pendiente de verificación"));
            const label = this.element("label", "", "rfc-confirmation");
            const check = this.element("input");
            check.type = "checkbox";
            label.append(check, this.element("span", consent.text));
            const note = this.element("p", "La captura se realiza dentro de esta misma sesión de retiro con el proveedor configurado por el comercio. No se inicia hasta que aceptes el consentimiento.", "help");
            const actions = this.element("div", "", "pld-flow__actions");
            const back = this.button("Volver", () => this.showIdentityAction("Para tu retiro necesitamos verificar tu INE y prueba de vida."), true);
            const submit = this.button("Iniciar validación", async () => {
                if (!check.checked || submit.disabled || !this.isCurrent(generation)) return;
                submit.disabled = back.disabled = check.disabled = true;
                submit.textContent = "Conectando...";
                this.progress?.update({ activeStep: 1, title: "Preparando sesión de identidad", state: "loading" });
                if (!this.intent) this.intent = { idempotencyKey: crypto.randomUUID() };
                const intent = this.intent;
                try {
                    const row = await this.request("session", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": intent.idempotencyKey },
                        body: JSON.stringify({ biometricConsent: true, consentVersion: consent.version, ...(this.reverify ? { reverify: true } : {}) }) });
                    if (!this.isCurrent(generation)) return;
                    this.renderIdentity(row, generation);
                } catch (error) {
                    if (!this.isCurrent(generation)) return;
                    if (error.code === "PLD_PROVIDER_RESPONSE_INVALID" && intent === this.intent) this.intent = null;
                    if (error.code === "AWS_LIVENESS_CAPTURE_UNAVAILABLE") {
                        this.showIdentityPending("La captura de identidad no está disponible en esta instalación. No se ha iniciado otra verificación. Consulta el estado o contacta al comercio.");
                        return;
                    }
                    this.showIdentityAction(sessionErrorMessage(error), true);
                }
            });
            submit.disabled = true;
            check.onchange = () => { submit.disabled = !check.checked; };
            actions.append(back, submit);
            panel.append(player, label, note, actions);
            this.container.replaceChildren(panel);
            this.progress?.update({ activeStep: 1, title: "Confirma el consentimiento" });
        } catch (error) {
            if (this.isCurrent(generation)) this.showIdentityAction(sessionErrorMessage(error), true);
        }
    }

    /** Conserva la vista y el iframe ya cargado durante las consultas del estado del proveedor. */
    renderIdentity(row, generation) {
        if (!this.isCurrent(generation)) return;
        clearTimeout(this.timer);
        if (!row?.sessionId || !identityStates[row.status]) return this.showError("No se recibió una sesión de identidad válida.", this.onReload);
        if (!activeIdentityStates.includes(row.status)) {
            this.releaseAwsCapture();
            this.busy = false;
            this.intent = this.captureView = this.captureChoice = null;
            if (row.verified === true) {
                if (row.requiresAccountRevalidation === true) {
                    this.showLoading("Identidad actualizada. Revalidando cuenta y controles vigentes...");
                    this.onReady(this.clabe);
                    return;
                }
                this.showLoading("Consultando expediente de identidad...");
                this.request("expedient").then(async summary => {
                    if (this.isCurrent(generation)) return await this.showSummary(summary, generation);
                }).catch(error => {
                    if (!this.isCurrent(generation)) return;
                    if (error.code === "PLD_PORTAL_REVALIDATION_REQUIRED" || error.code === "PLD_PORTAL_ACCOUNT_CHANGED") {
                        this.showLoading("Identidad actualizada. Revalidando cuenta y controles vigentes...");
                        this.onReady(error.data?.clabe || this.clabe);
                        return;
                    }
                    this.showError(sessionErrorMessage(error), this.onReload);
                });
            } else this.showIdentityAction(identityStates[row.status], true, row);
            return;
        }

        if (["aws_verificamex_hybrid", "aws_only"].includes(row.providerMode)) {
            return this.renderAwsIdentity(row, generation);
        }
        this.releaseAwsCapture();

        const verificationUrl = row.status === "open" ? IdentityDeviceChoice.validProviderUrl(row.verificationUrl) : null;
        let view = this.captureView;
        if (!view || view.sessionId !== row.sessionId || view.panel.parentNode !== this.container) {
            const panel = this.element("section", "", "pld-flow__panel");
            const title = this.element("h2");
            const device = this.element("div");
            const status = this.element("p", "", "help");
            status.setAttribute("role", "status");
            const check = this.button("Consultar estado", () => this.pollIdentity(row.sessionId, generation), true);
            panel.append(this.element("span", "VERIFICACIÓN DE IDENTIDAD", "pld-flow__eyebrow"), title, device, status, check);
            this.container.replaceChildren(panel);
            view = this.captureView = { sessionId: row.sessionId, panel, title, device, status, check };
            this.captureChoice = null;
        }
        const archiving = row.status === "verifying" && row.providerValidated === true;
        view.title.textContent = archiving ? "Comprobación de identidad recibida" : identityStates[row.status];
        if (verificationUrl) {
            if (!this.captureChoice || this.captureChoice.verificationUrl !== verificationUrl) {
                this.captureChoice = new IdentityDeviceChoice({ verificationUrl });
                view.device.replaceChildren();
                this.captureChoice.render(view.device);
            }
            view.status.textContent = "Puedes terminar la captura aquí o desde tu celular. Consultaremos el resultado automáticamente.";
        } else {
            // No abrir enlaces que el proveedor no haya entregado o que ya no estén autorizados.
            view.device.replaceChildren();
            this.captureChoice = null;
            view.status.textContent = archiving ? "Estamos conservando las imágenes y el video de tu identificación. No necesitas repetir la captura." : row.status === "open" ? "El enlace de captura aún no está disponible. Espera la confirmación de Perfect Flow." : "Verificando los datos capturados...";
        }
        this.progress?.update({ activeStep: 1, title: archiving ? "Guardando evidencias" : identityStates[row.status], state: row.status === "open" ? "waiting" : "loading" });
        // Consulta rápidamente el estado local; el backend conserva un plazo propio para llamadas externas.
        this.timer = setTimeout(() => this.pollIdentity(row.sessionId, generation), row.status === "open" ? 5000 : 2500);
    }

    /** Renderiza la captura solo cuando el servidor declara que todavía puede iniciarse. */
    renderAwsIdentity(row, generation) {
        const liveness = row.awsLiveness;
        if (row.status === "open" && liveness?.pendingStart === true &&
            typeof liveness.region === "string" && /^[a-z]{2}-[a-z-]+-\d$/.test(liveness.region)) {
            if (this.awsCapture?.identitySessionId === row.sessionId && this.awsCapture.active) return;
            this.releaseAwsCapture();
            this.captureView = this.captureChoice = null;
            this.awsCapture = new AwsIdentityCapture({
                ...this.awsCaptureOptions,
                identitySessionId: row.sessionId,
                region: liveness.region,
                isCurrent: () => this.isCurrent(generation),
                request: (path, body) => this.post(path, body),
                onIdentity: result => this.renderIdentity(result, generation),
                onPending: (message, autoPoll) => this.showAwsWaiting(row.sessionId, generation, message, autoPoll),
                progress: this.progress
            });
            this.awsCapture.render(this.container);
            return;
        }
        // Los intentos abiertos ya iniciados no vuelven a emitir credenciales, incluso al recargar la página.
        if (row.status === "verifying" || row.status === "creating" || (liveness?.sessionId && liveness.expiresAt)) {
            return this.showAwsWaiting(row.sessionId, generation, "La verificación sigue pendiente. Consulta el resultado; no vuelvas a enviar los documentos.");
        }
        return this.showIdentityPending("La captura de identidad no está disponible en esta instalación. No cargues documentos ni repitas la prueba. Consulta el estado o contacta al comercio.");
    }

    showAwsWaiting(sessionId, generation, message, autoPoll = true) {
        if (!this.isCurrent(generation)) return;
        this.releaseAwsCapture();
        clearTimeout(this.timer);
        const panel = this.element("section", "", "pld-flow__panel pld-flow__panel--warning");
        const status = this.element("p", message, "help");
        status.setAttribute("role", "status");
        const check = this.button("Consultar estado", () => this.pollIdentity(sessionId, generation), true);
        panel.append(this.element("span", "IDENTIDAD SEGURA", "pld-flow__eyebrow"),
            this.element("h2", "Verificación pendiente"), status, check);
        this.container.replaceChildren(panel);
        this.captureView = { sessionId, panel, status, check };
        this.captureChoice = null;
        this.progress?.update({ activeStep: 1, title: "Identidad pendiente de confirmación", state: "waiting" });
        if (autoPoll) this.timer = setTimeout(() => this.pollIdentity(sessionId, generation), 5000);
    }

    /** Conserva el acceso al expediente cuando la captura no puede iniciarse. */
    showIdentityPending(message) {
        this.releaseAwsCapture();
        clearTimeout(this.timer);
        this.captureChoice = this.captureView = null;
        this.busy = false;
        const panel = this.element("section", "", "pld-flow__panel pld-flow__panel--warning");
        const status = this.element("p", message, "help");
        status.setAttribute("role", "status");
        panel.append(this.element("span", "IDENTIDAD SEGURA", "pld-flow__eyebrow"),
            this.element("h2", "Verificación pendiente"), status);
        const generation = this.generation;
        this.container.replaceChildren(panel, this.button("Consultar estado", () => this.refreshExpedient(generation), true));
        this.progress?.update({ activeStep: 1, title: "Identidad pendiente de confirmación", state: "waiting" });
    }

    async pollIdentity(sessionId, generation) {
        if (!this.isCurrent(generation) || this.polling) return;
        this.polling = true;
        clearTimeout(this.timer);
        if (this.captureView) this.captureView.check.disabled = true;
        try {
            const row = await this.request("session/" + encodeURIComponent(sessionId));
            if (this.isCurrent(generation)) this.renderIdentity(row, generation);
        } catch (error) {
            if (!this.isCurrent(generation)) return;
            if ([403, 404, 409, 410].includes(error.status)) {
                this.captureChoice = this.captureView = null;
                this.showError(sessionErrorMessage(error), this.onReload);
            } else {
                if (this.captureView) this.captureView.status.textContent = "No se pudo consultar el resultado. Perfect Flow volverá a comprobarlo.";
                this.timer = setTimeout(() => this.pollIdentity(sessionId, generation), 10000);
            }
        } finally {
            if (this.isCurrent(generation)) {
                this.polling = false;
                if (this.captureView) this.captureView.check.disabled = false;
            }
        }
    }

    async refreshExpedient(generation) {
        if (!this.isCurrent(generation)) return;
        this.showLoading("Consultando tu expediente...");
        try {
            const latest = await this.request("expedient");
            if (this.isCurrent(generation)) await this.showSummary(latest, generation);
        } catch (error) {
            if (this.isCurrent(generation)) this.showError(sessionErrorMessage(error), () => this.refreshExpedient(generation));
        }
    }

    post(path, body) {
        return this.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    }

    async validateRegisteredRfc(generation) {
        if (!this.isCurrent(generation)) return;
        const previous = this.registeredRfcAttempt;
        if (previous) {
            if (previous.correction) this.showRfc(generation, previous.message);
            else this.showRfcPending(generation, previous.message);
            return;
        }
        this.registeredRfcAttempt = { message: "El RFC registrado sigue pendiente de confirmación." };
        this.showLoading("Validando RFC registrado ante el SAT...");
        try {
            const data = await this.post("rfc", {});
            if (!this.isCurrent(generation)) return;
            if (data?.satVerified === true) {
                await this.refreshExpedient(generation);
            } else {
                this.registeredRfcAttempt = { correction: true, message: "El RFC registrado no pudo confirmarse." };
                this.showRfc(generation, this.registeredRfcAttempt.message);
            }
        } catch (error) {
            if (!this.isCurrent(generation)) return;
            const correction = error.status === 422 || error.code === "INVALID_RFC" || error.code === "RFC_IDENTITY_CONFLICT";
            this.registeredRfcAttempt = { correction, message: sessionErrorMessage(error) };
            if (error.code === "RFC_PROVIDER_DEFERRED") return this.refreshExpedient(generation);
            if (correction) this.showRfc(generation, sessionErrorMessage(error));
            else this.showRfcPending(generation, sessionErrorMessage(error));
        }
    }

    showRfcPending(generation, message) {
        this.progress?.update({ activeStep: 1, title: "Validación fiscal pendiente", state: "waiting" });
        const panel = this.element("section", "", "pld-flow__panel");
        panel.append(this.element("h2", "Validación fiscal pendiente"),
            this.element("p", message || "Esperamos la confirmación de tu RFC registrado.", "help"),
            this.button("Consultar expediente", () => this.refreshExpedient(generation), true));
        this.container.replaceChildren(panel);
    }

    showRfc(generation, message = "") {
        this.progress?.update({ activeStep: 1, title: "Valida tu RFC" });
        const form = this.element("form", "", "identity-form");
        const label = this.element("label", "RFC personal (SAT)");
        const input = this.element("input");
        input.required = true;
        input.minLength = 13;
        input.maxLength = 13;
        input.autocomplete = "off";
        input.addEventListener("input", () => { input.value = input.value.toUpperCase(); });
        label.append(input);
        const submit = this.element("button", "Validar RFC ante el SAT");
        submit.type = "submit";
        const result = this.element("p", message, "help");
        result.setAttribute("role", "status");
        form.append(this.element("h2", "Valida tu RFC"), label, submit, result);
        form.onsubmit = async event => {
            event.preventDefault();
            if (!this.isCurrent(generation) || submit.disabled || !form.reportValidity()) return;
            submit.disabled = input.disabled = true;
            result.textContent = "";
            this.progress?.update({ activeStep: 1, title: "Validando RFC ante el SAT", state: "loading" });
            try {
                const rfc = input.value.trim().toUpperCase();
                const data = await this.post("rfc", { rfc });
                if (!this.isCurrent(generation)) return;
                if (data?.satVerified === true) await this.refreshExpedient(generation);
                else result.textContent = "El RFC sigue pendiente de validación.";
            } catch (error) {
                if (error.code === "RFC_PROVIDER_DEFERRED" && this.isCurrent(generation)) {
                    this.registeredRfcAttempt = { correction: false, message: sessionErrorMessage(error) };
                    await this.refreshExpedient(generation);
                    return;
                }
                if (this.isCurrent(generation)) result.textContent = sessionErrorMessage(error);
            } finally {
                submit.disabled = input.disabled = false;
                if (this.isCurrent(generation) && form.parentNode === this.container) {
                    this.progress?.update({ activeStep: 1, title: "Valida tu RFC" });
                }
            }
        };
        this.container.replaceChildren(form);
    }

    showExpedient(generation, summary) {
        this.captureChoice = this.captureView = null;
        if (summary.withdrawalPld.pending.includes("domicile")) return this.showDomicile(generation, summary.domicile);
        if (summary.withdrawalPld.pending.includes("domicile_review")) {
            const archiving = summary.domicile?.status === "awaiting_evidence";
            this.container.replaceChildren(this.element("h2", archiving ? "Preparando tu identificación" : "Comprobante recibido"), this.element("p", archiving ? "Estamos conservando la evidencia de tu INE. No necesitas adjuntar otro comprobante mientras se archiva." : "Tu comprobante ya está en tu expediente. El comercio revisará el documento antes de continuar.", "help"), this.button("Consultar estado", () => this.refreshExpedient(generation), true));
            this.progress?.update({ activeStep: 1, title: "Revisión de domicilio", state: "waiting" });
            return;
        }
        if (summary.withdrawalPld.pending.includes("merchant_contact_required")) {
            this.container.replaceChildren(this.element("h2", "Tu comercio necesita completar tus datos"),
                this.element("p", "El teléfono y correo electrónico deben ser registrados por tu casino. No necesitas capturarlos aquí.", "help"),
                this.button("Consultar nuevamente", () => this.refreshExpedient(generation), true));
            this.progress?.update({ activeStep: 1, title: "Esperando datos del comercio", state: "waiting" });
            return;
        }
        if (summary.withdrawalPld.pending.includes("declarations_review")) {
            this.container.replaceChildren(this.element("h2", "Declaraciones recibidas"), this.element("p", "El comercio revisará la información sobre los recursos y el beneficiario controlador antes de continuar.", "help"),
                this.button("Consultar revisión", () => this.refreshExpedient(generation), true));
            this.progress?.update({ activeStep: 1, title: "Revisión de declaraciones", state: "waiting" });
            return;
        }
        if (summary.withdrawalPld.pending.includes("rfc")) {
            if (summary.rfcOnFile === true) return this.validateRegisteredRfc(generation);
            else this.showRfc(generation);
            return;
        }
        this.progress?.update({ activeStep: 1, title: "Estado del expediente PLD", state: "waiting" });
        this.container.replaceChildren(this.element("p", "Tu información de identidad ya fue validada.", "verified-label"));
        const profileRequirements = summary.profileRequirements || summary.withdrawalPld.profileRequirements;
        const pendingProfile = summary.withdrawalPld.pending.includes("profile") && profileRequirements;
        const combined = pendingProfile && summary.withdrawalPld.pending.includes("declarations") && summary.declarationConsent;
        const profileFlow = pendingProfile ? new PldProfileFlow({
            container: this.container, requirements: profileRequirements,
            submit: async payload => {
                this.progress?.update({ activeStep: 1, title: "Guardando tus datos", state: "loading" });
                try {
                    await this.post("profile", payload);
                    if (!combined && this.isCurrent(generation)) await this.refreshExpedient(generation);
                } catch (error) {
                    if (this.isCurrent(generation)) this.progress?.update({ activeStep: 1, title: "Completa tus datos", state: "ready" });
                    throw error;
                }
            },
            isCurrent: () => this.isCurrent(generation)
        }) : null;
        if (profileFlow && !combined) { profileFlow.render(); return; }
        this.expedient = new PldExpedientFlow(
            this.container,
            summary,
            async declarations => {
                this.progress?.update({ activeStep: 1, title: "Guardando tus declaraciones", state: "loading" });
                try {
                    await this.post("declarations", declarations);
                    if (this.isCurrent(generation)) await this.refreshExpedient(generation);
                } catch (error) {
                    if (this.isCurrent(generation)) this.progress?.update({ activeStep: 1, title: "Confirma tus declaraciones" });
                    throw error;
                }
            },
            () => this.refreshExpedient(generation),
            () => this.isCurrent(generation),
            profileFlow
        );
        this.expedient.render();
    }

    showDomicile(generation, domicile) {
        const panel = this.element("section", "", "pld-flow__panel");
        panel.append(this.element("span", "EXPEDIENTE PLD", "pld-flow__eyebrow"), this.element("h2", "¿Es tu domicilio actual?"));
        if (domicile?.ineAddress) panel.append(this.element("p", domicile.ineAddress, "pld-flow__player"));
        else panel.append(this.element("p", "No contamos con un domicilio utilizable en tu identificación. Registra tu domicilio actual y adjunta un comprobante.", "help"));
        const review = this.element("p", "", "help"); review.setAttribute("role", "status");
        const save = async (body, button) => {
            if (button.disabled || !this.isCurrent(generation)) return;
            button.disabled = true; this.progress?.update({ activeStep: 1, title: "Guardando domicilio", state: "loading" });
            try { await this.post("domicile", body); if (this.isCurrent(generation)) await this.refreshExpedient(generation); }
            catch (error) { if (this.isCurrent(generation)) { review.textContent = sessionErrorMessage(error); this.progress?.update({ activeStep: 1, title: "Confirma tu domicilio" }); } }
            finally { button.disabled = false; }
        };
        const showAddress = () => {
            if (!this.isCurrent(generation)) return;
            const form = this.element("form", "", "pld-flow__panel");
            form.append(this.element("h2", "Registra tu domicilio actual"), this.element("p", "Adjunta un recibo domiciliado o estado de cuenta con antigüedad no mayor a tres meses, u otro comprobante permitido. PDF, JPG o PNG de hasta 4 MB.", "help"));
            const controls = {};
            for (const [key, label] of [["street", "Calle"], ["exteriorNumber", "Número exterior"], ["interiorNumber", "Número interior (opcional)"], ["neighborhood", "Colonia"], ["postalCode", "Código postal"], ["municipality", "Municipio o alcaldía"], ["city", "Ciudad o población"], ["state", "Estado"], ["country", "País"]]) {
                const wrapper = this.element("label", label, "pld-domicile-field"); const input = this.element("input"); input.type = "text"; input.required = key !== "interiorNumber"; input.maxLength = 150; input.oninput = () => { input.value = input.value.toLocaleUpperCase("es-MX"); }; wrapper.append(input); form.append(wrapper); controls[key] = input;
            }
            const fileWrapper = this.element("label", "Comprobante de domicilio", "pld-domicile-field"); const file = this.element("input"); file.type = "file"; file.required = true; file.accept = "application/pdf,image/jpeg,image/png"; fileWrapper.append(file);
            const submit = this.button("Guardar domicilio y comprobante", () => {}); submit.type = "submit";
            form.append(fileWrapper, submit, this.button("Volver", () => this.showDomicile(generation, domicile), true), review);
            form.onsubmit = async event => {
                event.preventDefault(); if (!form.reportValidity() || submit.disabled || !this.isCurrent(generation)) return;
                const selected = file.files?.[0];
                if (!selected || !selected.size || selected.size > 4 * 1024 * 1024 || !["application/pdf", "image/jpeg", "image/png"].includes(selected.type)) { review.textContent = "Selecciona un comprobante válido de hasta 4 MB."; return; }
                submit.disabled = true;
                try {
                    const contentBase64 = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(",")[1]); reader.onerror = () => reject(new Error("No fue posible leer el archivo.")); reader.readAsDataURL(selected); });
                    const address = Object.fromEntries(Object.entries(controls).map(([key, control]) => [key, control.value.trim()]));
                    submit.disabled = false; await save({ matchesIne: false, address, mimeType: selected.type, contentBase64 }, submit);
                } catch (error) { review.textContent = sessionErrorMessage(error); } finally { submit.disabled = false; }
            };
            this.container.replaceChildren(form);
        };
        if (domicile?.status === "rejected") panel.append(this.element("p", "Tu comprobante anterior requiere corrección. Adjunta uno nuevo.", "help"));
        const choices = this.element("div", "", "pld-flow__actions");
        if (domicile?.ineAddress && domicile.status !== "rejected") { const yes = this.button("Sí, es mi domicilio", () => save({ matchesIne: true }, yes)); choices.append(yes); }
        choices.append(this.button(domicile?.ineAddress ? "No, cambió mi domicilio" : "Registrar domicilio", showAddress, Boolean(domicile?.ineAddress)));
        panel.append(choices, review); this.container.replaceChildren(panel);
        this.progress?.update({ activeStep: 1, title: "Confirma tu domicilio" });
    }

    showContinue(generation, summary) {
        if (summary.withdrawalPld?.fiscalDeferred) this.container.append(this.element("p", "La consulta SAT queda pendiente para el siguiente retiro. No se ha marcado tu RFC como verificado.", "help"));
        const button = this.button("Continuar retiro", async () => {
            if (button.disabled || !this.isCurrent(generation)) return;
            button.disabled = true;
            button.textContent = "Comprobando los requisitos...";
            try {
                const latest = await this.request("expedient");
                if (!this.isCurrent(generation)) return;
                if (latest.withdrawalPld?.ready === true) {
                    // La API valida otra vez las evidencias y autoriza la cuenta seleccionada.
                    await this.onReady(this.clabe);
                } else await this.showSummary(latest, generation);
            } catch (error) {
                if (this.isCurrent(generation)) this.container.append(this.element("p", sessionErrorMessage(error), "help"));
            } finally {
                button.textContent = "Continuar retiro";
                if (this.isCurrent(generation)) button.disabled = false;
            }
        });
        const update = value => { button.disabled = value.withdrawalPld?.ready !== true; };
        update(summary);
        this.container.append(button);
        return update;
    }
}
