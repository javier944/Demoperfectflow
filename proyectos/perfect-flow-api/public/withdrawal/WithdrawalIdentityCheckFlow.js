import DocumentCapture from "../shared/DocumentCapture.js";
import { mountInternalLivenessCapture } from "../shared/InternalLivenessCapture.js";
import LivenessDeviceChoice, { isLikelyMobileDevice, normalizeHandoffUrl } from "../shared/LivenessDeviceChoice.js";
import { loadLivenessDetector } from "./AwsIdentityCapture.js";
import { sessionMessage } from "../shared/sessionMessage.js";

const serviceLabels = {
    ine_ocr_front: "Frente del INE",
    ine_ocr_back: "Reverso del INE",
    face_liveness: "Prueba de vida",
    face_comparison: "Comparación facial",
    ine_nominal: "Consulta ante el INE",
    curp_renapo: "Consulta CURP"
};
const serviceStatuses = {
    waiting: { marker: "○", label: "Sin iniciar" },
    processing: { marker: "◷", label: "En curso" },
    received: { marker: "!", label: "Resultado recibido · requiere revisión" },
    completed: { marker: "✓", label: "Registrada" },
    unavailable: { marker: "!", label: "No disponible" },
    unknown: { marker: "○", label: "Pendiente" }
};
const reviewDescriptions = {
    DOCUMENT_NAME_UNREADABLE: "No pudimos leer completos los nombres y apellidos de la identificación. Esto no significa que tu nombre sea distinto. El comercio debe revisar la lectura.",
    NAME_REVIEW: "No pudimos confirmar el nombre leído con el perfil y el titular. Tu retiro sigue pendiente de revisión.",
    BIRTH_DATE_REVIEW: "No pudimos confirmar la fecha de nacimiento. Tu retiro sigue pendiente de revisión.",
    CURP_REVIEW: "No pudimos confirmar la CURP. Tu retiro sigue pendiente de revisión.",
    RFC_REVIEW: "No pudimos confirmar los datos fiscales. Tu retiro sigue pendiente de revisión.",
    DOCUMENT_EXPIRY_REVIEW: "No pudimos confirmar la vigencia de la identificación. El comercio debe revisar la evidencia.",
    DOCUMENT_BACK_REVIEW: "No pudimos confirmar la lectura completa del reverso. Esto no significa que tu identidad sea distinta. El comercio debe revisar la evidencia.",
    DOCUMENT_SIDES_REVIEW: "Los datos leídos en el frente y reverso no coinciden. El comercio debe revisar la identificación antes de autorizar el retiro.",
    NAME_REVIEW_EVIDENCE_READY: "Los documentos se recibieron correctamente. Falta confirmar que la cuenta bancaria pertenece al titular antes de autorizar el retiro.",
    IDENTITY_CORRECTION_PENDING_REVIEW: "Recibimos tu identificación y registramos la propuesta de corrección de datos. El comercio debe revisarla antes de autorizar el retiro.",
    IDENTITY_CORRECTION_REJECTED: "La propuesta de actualización de datos no pudo autorizarse. Tu retiro permanece detenido; comunícate con el comercio.",
    ACCOUNT_CORROBORATION_REQUIRED: "La cuenta bancaria necesita una comprobación adicional de titularidad antes de autorizar el retiro.",
    DEMO_SIMULATION_NOT_ELIGIBLE: "La lectura de tu identificación se guardó. Para completar la verificación real de identidad y actualizar tus datos faltan las comprobaciones oficiales de INE y CURP, biometría y titularidad bancaria.",
    OFFICIAL_VALIDATION_REQUIRED: "Recibimos tu identificación. Para confirmar la corrección de tus datos necesitamos comprobar el INE y la CURP de manera oficial.",
    OFFICIAL_CITIZEN_DATA_INCONCLUSIVE: "La comprobación oficial no confirmó todos los datos necesarios para actualizar tu identidad. El retiro sigue pendiente.",
    OFFICIAL_CORROBORATION_INCOMPLETE: "Falta evidencia oficial para actualizar tus datos. El retiro todavía no está autorizado.",
    BANK_HOLDER_CORROBORATION_REQUIRED: "La lectura de tu identificación no sustituye la comprobación bancaria. Necesitamos confirmar la titularidad de la cuenta antes de continuar.",
    DOCUMENT_BACK_EVIDENCE_REQUIRED: "Falta una comprobación suficiente del reverso de la identificación. El comercio debe revisar la evidencia.",
    DOCUMENT_OCR_VALIDATION_FAILED: "Recibimos tu identificación, pero no pudimos confirmar automáticamente todas las validaciones del frente y reverso (CURP y MRZ). El comercio debe revisarla.",
    REQUIRED_CHECKS_INCOMPLETE: "Todavía faltan comprobaciones necesarias para confirmar tu identidad y autorizar el retiro.",
    VERIFIED_RFC_CONFLICT_REVIEW: "El RFC previamente comprobado requiere revisión antes de actualizar la identidad.",
    BANK_FISCAL_CONFLICT_REVIEW: "Los datos fiscales bancarios requieren revisión antes de autorizar el retiro.",
    PLD_CURP_CONFLICT_REVIEW: "Los datos de identidad previamente comprobados requieren revisión antes de actualizar el expediente.",
    IDENTITY_REVIEW_PLAN_CHANGED: "Las comprobaciones disponibles cambiaron durante la sesión. El comercio debe revisar la evidencia registrada; no repitas las fotografías.",
    PROVIDER_RESULT_UNCERTAIN: "No pudimos confirmar el resultado de la comprobación. Consulta el estado antes de repetir la captura."
};
const documentSides = [
    { service: "ine_ocr_front", side: "front", key: "frontImage", label: "Frente del INE" },
    { service: "ine_ocr_back", side: "back", key: "backImage", label: "Reverso del INE" }
];
const identityIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

/** Comprobaciones unitarias dentro del retiro. La API decide el siguiente paso y la autorización. */
export default class WithdrawalIdentityCheckFlow {
    constructor({ sessionId, container, send = (...args) => fetch(...args), progress, onReady, onReload,
        loadDetector = loadLivenessDetector,
        mountInternalLiveness = mountInternalLivenessCapture,
        documentCaptureFactory = options => new DocumentCapture(options),
        isMobileDevice = () => isLikelyMobileDevice(),
        createQr = null,
        handoffPollMs = 2500,
        cameraSupported = () => globalThis.isSecureContext && Boolean(globalThis.navigator?.mediaDevices?.getUserMedia) }) {
        Object.assign(this, {
            sessionId, container, send, progress, onReady, onReload, loadDetector,
            mountInternalLiveness, documentCaptureFactory, isMobileDevice, createQr, handoffPollMs, cameraSupported
        });
        this.generation = 0;
        this.preferLaptopLiveness = false;
        this.handoffChoice = null;
        this.handoffTimer = null;
    }

    element(tag, text = "", className = "") {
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

    current(generation) {
        return this.generation === generation && Boolean(this.controller && !this.controller.signal.aborted);
    }

    stopLivenessHandoff() {
        clearTimeout(this.handoffTimer);
        this.handoffTimer = null;
        this.handoffChoice?.destroy();
        this.handoffChoice = null;
    }

    releaseCapture() {
        this.stopLivenessHandoff();
        this.documentCapture?.destroy();
        this.documentCapture = null;
        this.image = null;
        this.originalImage = null;
        const unmount = this.unmount;
        this.unmount = null;
        this.releaseCredentials?.();
        this.releaseCredentials = null;
        clearTimeout(this.timer);
        this.timer = null;
        unmount?.();
    }

    cancel() {
        this.generation++;
        this.controller?.abort();
        this.controller = null;
        this.releaseCapture();
        this.busy = false;
        this.continuing = false;
        this.livenessStarted = false;
        this.preferLaptopLiveness = false;
        this.lastState = null;
        this.container.classList.remove("withdrawal-identity-check");
    }

    async request(action, body) {
        const timeout = AbortSignal.timeout(90000);
        const signal = this.controller ? AbortSignal.any([this.controller.signal, timeout]) : timeout;
        const response = await this.send(`/withdrawal-api/${encodeURIComponent(this.sessionId)}/identity-check/${action}`, {
            signal, cache: "no-store", method: body === undefined ? "GET" : "POST",
            ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
        });
        const result = await response.json();
        if (!response.ok || result?.success !== true || !result.data) {
            const error = new Error(sessionMessage(result?.message) || "No fue posible confirmar la comprobación.");
            error.status = response.status;
            throw error;
        }
        return result.data;
    }

    setProgress(title, state = "ready") {
        this.progress?.update({ activeStep: 1, title, state });
    }

    panel(title, description, warning = false) {
        this.releaseCapture();
        const panel = this.element("section", "", "pld-flow__panel" + (warning ? " pld-flow__panel--warning" : ""));
        panel.append(this.element("span", "IDENTIDAD DEL RETIRO", "pld-flow__eyebrow"),
            this.element("h2", title));
        if (description) panel.append(this.element("p", description, "help"));
        this.container.replaceChildren(panel);
        return panel;
    }

    // La pantalla principal conserva el paso actual, pero el único indicador animado
    // queda en la tarjeta visible de identidad, incluso si se desplazó en el celular.
    showLoading(message, { description = "Consulta en curso. Mantente en esta sesión.", state = this.lastState, activeService = null, loadingLabel = null } = {}) {
        this.setProgress("Comprobación en curso");
        const panel = this.panel(message, description);
        const loader = this.element("div", "", "pf-loading-card withdrawal-identity-check__loader");
        loader.setAttribute("role", "status");
        loader.setAttribute("aria-busy", "true");
        loader.setAttribute("aria-live", "polite");
        loader.setAttribute("aria-atomic", "true");
        loader.append(this.element("strong", loadingLabel || (activeService ? "Esperando respuesta de la comprobación" : "Consultando Perfect Flow")),
            this.element("span", "No repitas el envío ni cierres la sesión."));
        panel.append(loader);
        this.appendChecklist(panel, state, activeService);
        // Al confirmar desde un móvil, la cámara puede haber dejado el scroll lejos de la cabecera.
        loader.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }

    appendDocumentReadings(panel, state) {
        const readings = state?.documentReadings;
        if (readings?.status !== "read_not_confirmed" || (!readings.front && !readings.back)) return;
        const section = this.element("section", "", "withdrawal-identity-check__readings");
        section.setAttribute("aria-label", "Datos leídos del INE");
        section.append(this.element("h3", "Datos leídos de tu INE"),
            this.element("p", "Lectura del documento sin confirmar. No acredita la identidad ni autoriza el retiro.", "withdrawal-identity-check__readings-note"));
        const valueText = value => typeof value === "string" && value.trim() ? value : "No leído";
        const birthDate = value => {
            const parts = typeof value === "string" && /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
            return parts ? parts[3] + "/" + parts[2] + "/" + parts[1] : null;
        };
        const mask = value => typeof value === "string" && /^•••• [A-Z0-9]{4}$/.test(value) ? value : null;
        const appendSide = (title, rows) => {
            section.append(this.element("h4", title, "withdrawal-identity-check__readings-side"));
            const list = this.element("dl", "", "withdrawal-identity-check__readings-list");
            for (const [label, value, missing] of rows) {
                const item = this.element("div", "", "withdrawal-identity-check__readings-row");
                item.append(this.element("dt", label), this.element("dd", valueText(value) === "No leído" && missing ? missing : valueText(value)));
                list.append(item);
            }
            section.append(list);
        };
        if (readings.front) appendSide("Frente", [
            ["Nombre(s)", readings.front.nombres],
            ["Apellido paterno", readings.front.apellidoPaterno],
            ["Apellido materno", readings.front.apellidoMaterno],
            ["Fecha de nacimiento", birthDate(readings.front.fechaNacimiento)],
            ["Vigencia", /^\d{4}$/.test(readings.front.vigencia || "") ? readings.front.vigencia : null, "No leída"],
            ["CURP", mask(readings.front.curp), "No leída"]
        ]);
        if (readings.back) appendSide("Reverso", [
            ["CIC", mask(readings.back.cic)],
            ["Identificador ciudadano", mask(readings.back.idCiudadano)]
        ]);
        const ocrData = state?.ocrData || readings.ocrData;
        if (ocrData) {
            const summaryRows = [];
            if (typeof ocrData.rfcRecalculado === "string" && /^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/.test(ocrData.rfcRecalculado)) {
                summaryRows.push(["RFC recalculado", ocrData.rfcRecalculado]);
            }
            const validaciones = ocrData.validaciones && typeof ocrData.validaciones === "object" ? ocrData.validaciones : null;
            if (typeof validaciones?.curpCheckDigit === "boolean") {
                summaryRows.push(["Validación CURP", validaciones.curpCheckDigit ? "Válida" : "Revisar"]);
            }
            if (typeof validaciones?.mrzCheckDigits === "boolean") {
                summaryRows.push(["Validación MRZ", validaciones.mrzCheckDigits ? "Válida" : "Revisar"]);
            }
            if (typeof validaciones?.cruceFrenteReverso === "boolean") {
                summaryRows.push(["Cruce frente y reverso", validaciones.cruceFrenteReverso ? "Coincide" : "Revisar"]);
            }
            if (Array.isArray(ocrData.camposConInconsistencia) && ocrData.camposConInconsistencia.length) {
                summaryRows.push(["Campos con diferencia", ocrData.camposConInconsistencia.join(", ")]);
            }
            if (summaryRows.length) appendSide("Resumen de cálculo", summaryRows);
        }
        panel.append(section);
    }

    appendChecklist(panel, state, activeService = null, { includeReadings = true } = {}) {
        if (includeReadings) this.appendDocumentReadings(panel, state);
        const completed = new Set(Array.isArray(state?.completed) ? state.completed : []);
        const pending = new Set(Array.isArray(state?.pending) ? state.pending : []);
        const observed = new Map((Array.isArray(state?.serviceProgress) ? state.serviceProgress : [])
            .filter(item => Object.hasOwn(serviceLabels, item?.serviceId))
            .map(item => [item.serviceId, item]));
        const ids = Object.keys(serviceLabels).filter(id => completed.has(id) || pending.has(id) || observed.has(id) || activeService === id);
        if (!ids.length) return;
        const list = this.element("ul", "", "withdrawal-identity-check__steps");
        list.setAttribute("aria-label", "Comprobaciones del retiro");
        for (const id of ids) {
            const row = this.element("li", "", "withdrawal-identity-check__step");
            const progress = observed.get(id);
            const done = completed.has(id) && !pending.has(id);
            // La operación solicitada localmente está en curso, no necesariamente el proveedor.
            // Para todo lo demás usamos únicamente el último estado recibido del servidor.
            const status = activeService === id && !done ? "processing" : Object.hasOwn(serviceStatuses, progress?.state)
                ? progress.state : done ? "completed" : "unknown";
            const { marker, label: reportedLabel } = serviceStatuses[status];
            const label = status === "received" && state?.status === "pending"
                ? state.processing === true ? "Resultado recibido · comprobando" : "Resultado recibido" : reportedLabel;
            row.dataset.state = status === "completed" ? "complete" : status;
            const icon = this.element("span", marker, "withdrawal-identity-check__marker");
            icon.setAttribute("aria-hidden", "true");
            const service = this.element("span", serviceLabels[id], "withdrawal-identity-check__step-service");
            row.append(icon, service, this.element("span", label, "withdrawal-identity-check__step-label"));
            list.append(row);
        }
        panel.append(list);
    }

    consent(panel, text, onChange) {
        const label = this.element("label", "", "rfc-confirmation withdrawal-identity-check__consent");
        const input = this.element("input");
        input.type = "checkbox";
        input.required = true;
        input.onchange = onChange;
        label.append(input, this.element("span", text));
        panel.append(label);
        return input;
    }

    async start(data) {
        this.cancel();
        this.controller = new AbortController();
        this.clabe = data.clabe;
        this.nameReviewOnly = data.identityCheck?.nameReviewOnly === true;
        this.lastState = data.identityCheck || null;
        this.container.classList.add("withdrawal-identity-check");
        await this.check(this.generation);
    }

    async check(generation, result = false, polls = 0, livenessPayload = null) {
        if (!this.current(generation) || this.busy || this.continuing) return;
        this.busy = true;
        this.showLoading(result ? "Consultando resultado de la prueba de vida" : "Consultando el estado de identidad", {
            description: result ? "Consultamos el resultado de la misma captura en vivo." : "Estamos consultando el último estado de esta sesión, sin repetir comprobaciones.",
            activeService: result ? "face_liveness" : null
        });
        try {
            const state = await this.request(result ? "liveness/result" : "state", result ? (livenessPayload || {}) : undefined);
            if (!this.current(generation)) return;
            this.busy = false;
            this.lastState = state;
            if (result && state?.status === "pending" && state?.nextStep === "processing" && state.livenessStarted === true && polls < 3) {
                this.showLoading("Resultado de prueba de vida pendiente", {
                    description: "La respuesta aún está pendiente. Volveremos a consultar esta captura, sin iniciar otra.",
                    state, activeService: "face_liveness"
                });
                this.timer = setTimeout(() => this.check(generation, true, polls + 1), 3200);
                return;
            }
            await this.renderState(state, generation, polls);
        } catch (error) {
            if (!this.current(generation)) return;
            this.busy = false;
            if ([403, 404, 409, 410].includes(error.status)) {
                this.setProgress("Vuelve a comprobar tu retiro", "error");
                const panel = this.panel("Consulta tu retiro", "La sesión debe volver a comprobarse. No envíes imágenes ni inicies otra captura.", true);
                panel.append(this.button("Consultar retiro", () => this.onReload?.(), true));
                return;
            }
            this.showPending(generation, "No se pudo confirmar el estado", "Consulta la misma sesión. No repitas la captura ni vuelvas a enviar imágenes.");
        } finally {
            if (this.current(generation)) this.busy = false;
        }
    }

    async renderState(state, generation, polls = 0) {
        if (!this.current(generation)) return;
        this.lastState = state;
        this.livenessStarted = state?.livenessStarted === true;
        const correctedReady = state?.correctionStatus === "applied" && state?.nameReviewOnly !== true &&
            state?.ready === true && state?.status === "verified" && Boolean(state?.clabe);
        if (correctedReady) {
            this.nameReviewOnly = false;
            this.clabe = state.clabe;
        }
        const ready = this.nameReviewOnly !== true && state?.nameReviewOnly !== true && state?.ready === true && ["verified", "not_required"].includes(state.status) &&
            Array.isArray(state.pending) && state.pending.length === 0 && Array.isArray(state.completed);
        if (ready && this.continuing) return;
        if (ready && this.clabe) {
            if (this.lastReadyAccount === this.clabe) {
                this.setProgress("Comprobación registrada", "ready");
                const panel = this.panel("Comprobación registrada", "La evidencia está disponible. Consulta la autorización de tu retiro sin repetir las capturas.");
                panel.append(this.button("Continuar retiro", async () => {
                    if (!this.current(generation) || this.continuing) return;
                    this.continuing = true;
                    this.showLoading("Comprobando requisitos del retiro");
                    try { await this.onReady(this.clabe); }
                    catch { if (this.current(generation)) { this.continuing = false; this.renderState(state, generation); } }
                }));
                return;
            }
            this.lastReadyAccount = this.clabe;
            // Ni el OCR ni un callback de cámara autorizan un retiro: revalidamos en select-account.
            this.continuing = true;
            this.showLoading(state.required === false ? "Comprobando requisitos del retiro" : "Comprobaciones completadas. Continuando el retiro");
            try { await this.onReady(this.clabe); }
            catch {
                if (!this.current(generation)) return;
                this.continuing = false;
                this.showPending(generation, "Consulta tu retiro", "La comprobación está registrada. Consulta la solicitud antes de continuar.");
            }
            return;
        }
        if (state?.ready === false) this.lastReadyAccount = null;
        if (!Array.isArray(state?.pending) || !Array.isArray(state?.completed)) {
            return this.showPending(generation, "Estado sin confirmar", "Consulta la sesión de retiro antes de continuar.");
        }
        if (state.status === "review" || (state.nextStep === "review" && state.status !== "unavailable")) {
            const evidenceReady = state.nameReviewOnly === true && state.pending.length === 0 && state.completed.length > 0 && state.reviewReason === "NAME_REVIEW_EVIDENCE_READY" && (!state.nextAction || state.nextAction === "MERCHANT_REVIEW");
            const verificationPending = ["COMPLETE_REAL_IDENTITY", "VERIFY_OFFICIAL_IDENTITY"].includes(state.nextAction) || ["DEMO_SIMULATION_NOT_ELIGIBLE", "OFFICIAL_VALIDATION_REQUIRED", "OFFICIAL_CITIZEN_DATA_INCONCLUSIVE", "OFFICIAL_CORROBORATION_INCOMPLETE"].includes(state.reviewReason);
            const bankPending = state.nextAction === "VERIFY_BANK_ACCOUNT" || ["BANK_HOLDER_CORROBORATION_REQUIRED", "ACCOUNT_CORROBORATION_REQUIRED"].includes(state.reviewReason);
            const legacyBankPending = state.realBankConfirmationRequired === true && state.realEnrollmentRequired === true;
            const accountPendingAfterCorrection = state.correctionStatus === "applied" && state.reviewReason === "ACCOUNT_CORROBORATION_REQUIRED";
            const correctionPending = state.reviewReason === "IDENTITY_CORRECTION_PENDING_REVIEW";
            this.setProgress(accountPendingAfterCorrection ? "Datos actualizados · cuenta en revisión" : evidenceReady ? "Evidencia registrada" : correctionPending ? "Actualización en revisión" : "La identidad requiere revisión", "waiting");
            const explanation = accountPendingAfterCorrection ? "Actualizamos tus datos con evidencia oficial, pero necesitamos confirmar la titularidad bancaria antes de autorizar el retiro."
                : legacyBankPending ? "Guardamos la lectura de tu identificación. Primero necesitamos confirmar la cuenta bancaria con evidencia independiente; después podremos completar la verificación real de identidad y actualizar tus datos."
                : evidenceReady
                ? "Los documentos se recibieron correctamente. Falta confirmar que la cuenta bancaria pertenece al titular antes de autorizar el retiro."
                : reviewDescriptions[state.reviewReason] || "No se confirmó la coincidencia o la evidencia requerida. El retiro no se ha autorizado. Comunícate con el comercio.";
            const heading = accountPendingAfterCorrection ? "Datos actualizados · cuenta en revisión"
                : legacyBankPending ? "Confirmación bancaria pendiente"
                : verificationPending ? "Comprobación oficial pendiente"
                : bankPending ? "Confirmación bancaria pendiente"
                : evidenceReady ? "Documentos recibidos"
                : correctionPending ? "Actualización en revisión" : "Tu identidad requiere revisión";
            const panel = this.panel(heading, explanation, true);
            this.appendDocumentReadings(panel, state);
            const note = accountPendingAfterCorrection ? "No necesitas repetir tus fotos. Tu retiro requiere confirmar la cuenta bancaria antes de autorizar."
                : legacyBankPending ? "Evita repetir las fotografías o solicitar más comprobaciones hasta que el comercio confirme la titularidad bancaria."
                : verificationPending ? "La lectura documental está registrada. El comercio debe completar la comprobación oficial; evita repetir las mismas fotografías."
                : bankPending ? "Tu retiro seguirá pendiente hasta que se confirme la cuenta bancaria. No vuelvas a enviar las fotografías de esta sesión."
                : evidenceReady ? "No necesitas tomar otras fotos. Tu retiro sigue pendiente de revisión del comercio."
                : correctionPending ? "No necesitas repetir tus fotos. Consulta el estado cuando el comercio resuelva la revisión."
                : "No hay una comprobación automática en curso. Consulta el estado si necesitas actualizar el resultado.";
            panel.append(this.element("p", note, "withdrawal-identity-check__status-note"));
            this.appendChecklist(panel, state, null, { includeReadings: false });
            panel.append(this.button("Consultar estado", () => this.check(generation), true));
            return;
        }
        if (state.status === "unavailable") {
            this.setProgress("Comprobación no disponible", "error");
            const panel = this.panel("No pudimos confirmar la identidad", "La operación requiere comprobación antes de continuar. Consulta el estado o contacta al comercio; no repitas la captura.", true);
            this.appendDocumentReadings(panel, state);
            this.appendChecklist(panel, state, null, { includeReadings: false });
            panel.append(this.button("Consultar estado", () => this.check(generation), true));
            return;
        }
        if (state.status === "pending" && state.processing === true && polls < 3) {
            this.showLoading("Comprobación en proceso", {
                description: "El último estado confirma una operación en curso. Volveremos a consultar esta sesión sin enviar otra comprobación.",
                state, loadingLabel: "Esperando respuesta de la comprobación"
            });
            this.timer = setTimeout(() => this.check(generation, false, polls + 1), 3000);
            return;
        }
        if (state.status === "pending" && state.processing === true) {
            return this.showPending(generation, "Resultado pendiente", "El último estado confirmado indica una operación en curso. Consulta el estado de esta misma sesión, sin repetir las capturas.", false, state);
        }
        if (state.status === "pending" && state.nextStep === "document") {
            const side = documentSides.find(item => state.pending.includes(item.service));
            if (side) return this.showDocument(state, side, generation);
        }
        if (state.status === "pending" && state.nextStep === "liveness" && !this.livenessStarted && state.pending.includes("face_liveness")) {
            return this.showLiveness(state, generation);
        }
        this.showPending(generation, "Resultado pendiente", state.processing === true
            ? "El último estado confirmado indica una operación en curso. Consulta el estado de esta misma sesión, sin repetir las capturas."
            : "Aún no hay un resultado confirmado. Consulta el estado de esta sesión antes de continuar.", this.livenessStarted, state);
    }

    unconfirmedAttempt(serviceId) {
        const state = this.lastState;
        if (!state) return state;
        return { ...state, serviceProgress: (Array.isArray(state.serviceProgress) ? state.serviceProgress : [])
            .map(item => item.serviceId === serviceId && item.state === "waiting" ? { ...item, state: "unknown" } : item) };
    }
    showPending(generation, title, message, result = false, state = this.lastState) {
        if (!this.current(generation)) return;
        this.setProgress(title, "waiting");
        const panel = this.panel(title, message);
        if (state) this.appendChecklist(panel, state);
        panel.append(this.button("Consultar estado", () => this.check(generation, result), true));
    }

    showDocument(state, side, generation) {
        this.setProgress("Captura tu identificación");
        const panel = this.panel(side.label, "Toma o sube una imagen de tu INE completo y legible. Compararemos los datos con el titular registrado de tu cuenta.");
        this.appendDocumentReadings(panel, state);
        const host = this.element("div", "", "aws-liveness__documents");
        panel.append(host);
        const confirm = this.button("Comprobar " + (side.side === "front" ? "frente" : "reverso"), () => this.submitDocument(side, generation, consent, confirm));
        const update = () => { confirm.disabled = this.busy || !this.image || !consent.checked; };
        const consentText = state.realEnrollmentIncluded === true
            ? "Autorizo la lectura de mi identificación, las comprobaciones oficiales de INE y CURP y la verificación biométrica para actualizar mi identidad en este retiro."
            : "Autorizo procesar los datos de mi identificación para comprobar la identidad de este retiro.";
        const consent = this.consent(panel, consentText, update);
        panel.append(confirm);
        this.appendChecklist(panel, state, null, { includeReadings: false });
        const back = this.button("Cancelar captura", () => this.showPending(generation, "Verificación pendiente", "La captura quedó sin enviar. Puedes consultar esta sesión cuando tengas tu identificación."), true);
        panel.append(back);
        this.documentCapture = this.documentCaptureFactory({
            sides: [{ key: side.key, label: side.label }], allowFile: true,
            isCurrent: () => this.current(generation) && !this.busy,
            onChange: (images, originals = {}) => {
                if (this.current(generation) && !this.busy) {
                    this.image = images[side.key] || null;
                    this.originalImage = this.image ? originals[side.key] || null : null;
                    update();
                    if (this.image) confirm.scrollIntoView?.({ block: "nearest", inline: "nearest" });
                }
            }
        });
        this.documentCapture.render(host);
        update();
    }

    async submitDocument(side, generation, consent, button) {
        if (!this.current(generation) || this.busy || !consent.checked || !this.image || button.disabled) return;
        this.busy = true;
        const body = { side: side.side, image: this.image, consent: true,
            ...(this.originalImage ? { originalImage: this.originalImage } : {}) };
        this.showLoading("Comprobando " + (side.side === "front" ? "el frente" : "el reverso") + " del INE", {
            description: "Perfect Flow está leyendo los datos del documento.",
            activeService: side.service
        });
        try {
            const state = await this.request("document", body);
            if (!this.current(generation)) return;
            this.busy = false;
            await this.renderState(state, generation);
        } catch {
            if (this.current(generation)) this.showPending(generation, "Resultado documental pendiente", "No se confirmó la respuesta. Consulta esta misma sesión antes de volver a fotografiar el INE.", false, this.unconfirmedAttempt(side.service));
        } finally {
            body.image = null;
            if (body.originalImage) body.originalImage = null;
            if (this.current(generation)) this.busy = false;
        }
    }

    resolveLivenessHandoffUrl(state) {
        if (!this.sessionId) return null;
        const candidateOrigin = normalizeHandoffUrl(state?.mobileOrigin)
            ? new URL(state.mobileOrigin).origin
            : normalizeHandoffUrl(globalThis.location?.origin)
                ? new URL(globalThis.location.origin).origin
                : null;
        if (!candidateOrigin) return null;
        return normalizeHandoffUrl(`${candidateOrigin}/withdrawal/${encodeURIComponent(this.sessionId)}`);
    }

    startLivenessHandoffPoll(generation) {
        clearTimeout(this.handoffTimer);
        const poll = async () => {
            if (!this.current(generation) || this.preferLaptopLiveness || this.busy || this.continuing || !this.handoffChoice) {
                return;
            }
            try {
                const fresh = await this.request("state");
                if (!this.current(generation) || this.preferLaptopLiveness || !this.handoffChoice) return;
                this.lastState = fresh;
                const stillWaitingOnSameStep =
                    fresh?.status === "pending" &&
                    fresh?.ready !== true &&
                    fresh?.nextStep === "liveness" &&
                    Array.isArray(fresh?.pending) &&
                    fresh.pending.includes("face_liveness");
                if (!stillWaitingOnSameStep) {
                    this.stopLivenessHandoff();
                    await this.renderState(fresh, generation);
                    return;
                }
                if (fresh.livenessStarted === true || fresh.processing === true) {
                    this.handoffChoice.updateStatus("Detectamos tu prueba de vida en curso desde tu celular. Esperando confirmación...");
                }
            } catch {
                // Reintentar silenciosamente mientras el usuario completa la prueba desde su celular.
            }
            if (this.current(generation) && !this.preferLaptopLiveness && !this.busy && !this.continuing && this.handoffChoice) {
                this.handoffTimer = setTimeout(poll, this.handoffPollMs);
            }
        };
        this.handoffTimer = setTimeout(poll, this.handoffPollMs);
    }

    showLiveness(state, generation) {
        const handoffUrl = this.resolveLivenessHandoffUrl(state);
        if (handoffUrl && !this.isMobileDevice() && !this.preferLaptopLiveness) {
            this.setProgress("Continúa en tu celular");
            const panel = this.panel("Prueba de vida", "Escanea el código QR con tu celular para realizar la prueba de vida o elige continuar en tu laptop.");
            const host = this.element("div", "", "withdrawal-identity-check__handoff");
            panel.append(host);
            this.handoffChoice = new LivenessDeviceChoice({
                handoffUrl,
                ...(this.createQr ? { createQr: this.createQr } : {}),
                onContinueLaptop: () => {
                    if (!this.current(generation)) return;
                    this.preferLaptopLiveness = true;
                    this.stopLivenessHandoff();
                    this.showLiveness(this.lastState || state, generation);
                }
            });
            this.handoffChoice.render(host);
            this.appendChecklist(panel, state);
            panel.append(this.button("Cancelar captura", () => this.showPending(generation, "Verificación pendiente", "Todavía no se inició la captura en vivo. Puedes consultar la sesión cuando estés listo."), true));
            this.startLivenessHandoffPoll(generation);
            return;
        }
        this.setProgress("Prepara tu prueba de vida");
        const panel = this.panel("Prueba de vida", "Sigue las instrucciones de la cámara en tiempo real. No se permiten selfies ni fotografías cargadas.");
        if (state?.livenessMode !== "guided") {
            panel.append(this.element("p", "La prueba puede mostrar destellos de colores. Si tú o alguien de tu familia tiene antecedentes de fotosensibilidad, toma precauciones o cancela.", "help"));
        }
        const startButton = this.button("Iniciar prueba de vida", () => this.startLiveness(generation, consent, startButton));
        const consent = this.consent(panel, "Autorizo la captura biométrica en vivo para comprobar mi identidad en este retiro.", () => { startButton.disabled = !consent.checked || this.busy; });
        startButton.disabled = true;
        panel.append(startButton);
        if (handoffUrl && !this.isMobileDevice()) {
            panel.append(this.button("Continuar en mi celular (código QR)", () => {
                if (!this.current(generation)) return;
                this.preferLaptopLiveness = false;
                this.showLiveness(this.lastState || state, generation);
            }, true));
        }
        this.appendChecklist(panel, state);
        panel.append(this.button("Cancelar captura", () => this.showPending(generation, "Verificación pendiente", "Todavía no se inició la captura en vivo. Puedes consultar la sesión cuando estés listo."), true));
    }

    validateAuthorization(data) {
        const capture = data?.awsLiveness;
        const credentials = data?.credentials;
        const expiry = Date.parse(capture?.expiresAt);
        const expiration = Date.parse(credentials?.expiration);
        if (!identityIdPattern.test(capture?.sessionId || "") || !/^[a-z]{2}-[a-z-]+-\d$/.test(capture?.region || "") ||
            !Number.isFinite(expiry) || expiry <= Date.now() + 5000 || !Number.isFinite(expiration) || expiration <= expiry ||
            !["accessKeyId", "secretAccessKey", "sessionToken"].every(key => typeof credentials?.[key] === "string" && credentials[key])) {
            throw new Error("No se confirmó la autorización de captura.");
        }
        return { capture, expiry, credentials: {
            accessKeyId: credentials.accessKeyId, secretAccessKey: credentials.secretAccessKey,
            sessionToken: credentials.sessionToken, expiration: new Date(expiration)
        } };
    }

    validateInternalAuthorization(data) {
        const internal = data?.internalLiveness;
        const expiry = Date.parse(internal?.expiresAt);
        if (!identityIdPattern.test(internal?.sessionId || "") ||
            typeof internal?.challengeToken !== "string" || !/^[a-f0-9]{64}$/.test(internal.challengeToken) ||
            !Array.isArray(internal?.steps) || internal.steps.length < 2 ||
            !Number.isFinite(expiry) || expiry <= Date.now() + 5000) {
            throw new Error("No se confirmó la autorización de prueba de vida.");
        }
        return { internal, expiry };
    }

    async startLiveness(generation, consent, button) {
        if (!this.current(generation) || this.busy || this.livenessStarted || !consent.checked || button.disabled) return;
        if (!this.cameraSupported()) {
            return this.showPending(generation, "Necesitas una cámara disponible", "Abre la sesión desde tu teléfono en un navegador seguro y permite la cámara.");
        }
        this.busy = true;
        const guidedMode = this.lastState?.livenessMode === "guided";
        this.showLoading("Preparando la captura en vivo", {
            description: "Preparamos el servicio de prueba de vida. La captura aún no ha comenzado.",
            activeService: "face_liveness"
        });
        try {
            let detector = null;
            if (!guidedMode) {
                detector = await this.loadDetector();
                if (!this.current(generation)) return;
            }
            // Preparar el detector antes de abrir una nueva autorización facturable.
            this.livenessStarted = true;
            this.showLoading("Solicitando la captura en vivo", {
                description: "Esperamos la autorización para abrir la cámara de esta sesión.",
                activeService: "face_liveness"
            });
            const response = await this.request("liveness/start", { consent: true });
            if (!this.current(generation)) return;
            this.busy = false;
            if (response?.status === "review" || response?.status === "unavailable" || response?.ready === true ||
                (response?.processing === true && !response?.awsLiveness && !response?.internalLiveness)) {
                return await this.renderState(response, generation);
            }
            if (response?.internalLiveness) {
                const authorization = this.validateInternalAuthorization(response);
                this.lastState = response;
                this.mountGuidedLiveness(authorization, generation);
                return;
            }
            if (!detector) {
                detector = await this.loadDetector();
                if (!this.current(generation)) return;
            }
            const authorization = this.validateAuthorization(response);
            this.lastState = response;
            response.credentials = undefined;
            this.mountLiveness(detector, authorization, generation);
        } catch {
            if (this.current(generation)) this.showPending(generation, "Captura sin confirmar", this.livenessStarted
                ? "Consulta el resultado de la sesión existente. No abras otra captura."
                : "No se inició la prueba de vida. Consulta el estado para continuar.", false, this.livenessStarted ? this.unconfirmedAttempt("face_liveness") : this.lastState);
        } finally {
            if (this.current(generation)) this.busy = false;
        }
    }

    mountGuidedLiveness({ internal, expiry }, generation) {
        this.setProgress("Completa tu prueba de vida", "waiting");
        const panel = this.panel("Prueba de vida", "Sigue cada movimiento guiado en tiempo real frente a tu cámara.");
        const host = this.element("div", "", "aws-liveness__detector");
        panel.append(host);
        let finished = false;
        const finish = (payload) => {
            if (finished || !this.current(generation)) return;
            finished = true;
            if (payload) void this.check(generation, true, 0, payload);
            else this.showPending(generation, "Captura interrumpida", "Consulta el resultado de esta captura antes de solicitar otra.", true);
        };
        panel.append(this.button("Cancelar captura", () => finish(null), true));
        const unmount = this.mountInternalLiveness(host, {
            challengeToken: internal.challengeToken,
            steps: internal.steps,
            expiresAt: expiry,
            onComplete: payload => finish(payload),
            onCancel: () => finish(null),
            onError: () => finish(null)
        });
        if (finished || !this.current(generation)) unmount?.();
        else {
            this.unmount = unmount;
            this.timer = setTimeout(() => finish(null), Math.max(0, expiry - Date.now()));
        }
    }

    mountLiveness(detector, { capture, expiry, credentials: temporary }, generation) {
        this.setProgress("Completa tu prueba de vida", "waiting");
        const panel = this.panel("Prueba de vida", "Contesta el desafío oficial en tiempo real.");
        const host = this.element("div", "", "aws-liveness__detector");
        panel.append(host);
        let credentials = temporary;
        let finished = false;
        this.releaseCredentials = () => { credentials = null; };
        const finish = (completed) => {
            if (finished || !this.current(generation)) return;
            finished = true;
            if (completed) void this.check(generation, true);
            else this.showPending(generation, "Captura interrumpida", "Consulta el resultado de esta captura antes de solicitar otra.", true);
        };
        panel.append(this.button("Cancelar captura", () => finish(false), true));
        const unmount = detector.mount(host, {
            sessionId: capture.sessionId, region: capture.region,
            credentialProvider: async () => {
                if (!credentials || !this.current(generation) || Date.now() >= expiry) throw new Error("Captura vencida.");
                return credentials;
            },
            onAnalysisComplete: () => finish(true), onUserCancel: () => finish(false), onError: () => finish(false)
        });
        if (finished || !this.current(generation)) unmount?.();
        else {
            this.unmount = unmount;
            this.timer = setTimeout(() => finish(false), Math.max(0, expiry - Date.now()));
        }
    }
}
