import { describeProviderMessage, describeUnstartedBankValidation } from "../utils/describeProviderMessage.js";
import { Popup } from "../components/Popup.js";
import SessionProgress from "../components/SessionProgress.js";
import ResetDemoTests, { renderResetConfirmation } from "../components/ResetDemoTests.js";
import { isCalendarDate, parseDisplayDate, todayCalendarDate, formatDisplayDate } from "../utils/CalendarDate.js";
import ScenarioLabApi from "./ScenarioLabApi.js";
import ScenarioLabRisk from "./ScenarioLabRisk.js";

/**
 * Popup de pruebas del Demo. NO configura proveedores, umbrales ni reglas:
 * toda la configuración permanece en Backoffice. Las decisiones se obtienen
 * de PerfectFlow API. No se crean respuestas ficticias en JavaScript.
 */
export default class ScenarioLabView {
    constructor({ CLIENT_API_URL, sessionContext, demoConfig, selectScenario, saveScenario, isOperating, afterReset, afterResetAll, onCashier, onKyc, onOpenLivenessSession, onOpenIdentitySession, request }) {
        this.api = new ScenarioLabApi({
            baseUrl: CLIENT_API_URL, sessionContext,
            scenarioId: demoConfig?.scenarioId, request,
        });
        this.selectScenario = selectScenario;
        this.saveScenario = saveScenario;
        this.isOperating = isOperating;
        this.afterReset = afterReset;
        this.afterResetAll = afterResetAll;
        this.onCashier = onCashier;
        this.onKyc = onKyc;
        this.onOpenLivenessSession = onOpenLivenessSession;
        this.onOpenIdentitySession = onOpenIdentitySession;
        this.demoConfig = demoConfig || {};
        this.tab = "cashier";
        this.identityCapture = {};
        this.fields = {};
        this.history = [];
        this.busy = false;
        this.lastTrackingCode = null;
        this.disabled = false;
        this.risk = new ScenarioLabRisk(this);
    }

    /** Crea un nodo sin concatenar HTML ni introducir contenido externo. */
    element = (tag, className = "", content = "") => {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (content !== null && content !== undefined) node.textContent = String(content);
        return node;
    };

    /** Agrega opciones y establece un valor inicial para cada control. */
    field = (container, key, label, options = {}) => {
        const wrapper = this.element("label", "scenario-field");
        wrapper.append(this.element("span", "scenario-field__label", label));
        const input = document.createElement(options.items ? "select" : "input");
        input.name = key;
        input.className = "scenario-field__input";
        if (options.items) {
            for (const item of options.items) {
                const option = document.createElement("option");
                option.value = item.value;
                option.textContent = item.label;
                input.append(option);
            }
        } else {
            input.type = options.type || "text";
            if (input.type === "number") {
                input.step = options.integer ? "1" : "any";
            }
            if (options.placeholder) input.placeholder = options.placeholder;
            if (options.pattern) input.pattern = options.pattern;
            if (options.inputMode) input.inputMode = options.inputMode;
            if (options.maxLength) input.maxLength = options.maxLength;
            if (options.autocomplete) input.autocomplete = options.autocomplete;
            if (options.title) input.title = options.title;
        }
        if (!options.items || options.value != null) input.value = options.value ?? "";
        if (options.required) input.required = true;
        if (options.readOnly) input.readOnly = true;
        wrapper.append(input);
        container.append(wrapper);
        this.fields[key] = input;
        return input;
    };

    /** Muestra un bloque de campos y permite colapsar los grupos más extensos. */
    group = (title, collapsed = false) => {
        const details = this.element("details", "scenario-lab__group");
        details.open = !collapsed;
        details.append(this.element("summary", "scenario-lab__group-title", title));
        const fields = this.element("div", "scenario-lab__fields");
        details.append(fields);
        this.formFields.append(details);
        return fields;
    };

    /** Presenta las secciones dentro del Popup existente. */
    render = () => {
        if (this.disabled) return;
        if (this.popup?.overlay.isConnected) {
            this.popup.modal.querySelector("button")?.focus();
            return;
        }
        this.popup = new Popup({
            eyebrow: "PERFECTFLOW · DEMO",
            title: "Laboratorio de escenarios",
            subtitle: "Elige los datos de prueba del cajero y revisa qué respondió PerfectFlow.",
        });
        this.popup.modal.classList.add("scenario-lab");

        const content = this.element("div", "scenario-lab__container");
        this.contextPanel = this.element("div", "scenario-lab__context");
        content.append(this.contextPanel);

        this.tabs = this.element("div", "scenario-lab__tabs");
        this.tabs.setAttribute("role", "tablist");
        const items = [
            ["cashier", "Escenario del cajero"],
            ["risk-tests", "Pruebas de riesgo"],
            ["identity", "Identidad"],
            ["withdrawal", "Retiro"],
            ["trace", "Seguimiento"],
            ["services-sessions", "Servicios y sesiones"],
        ];
        for (const [id, title] of items) {
            const button = this.element("button", "scenario-lab__tab", title);
            button.type = "button";
            button.setAttribute("role", "tab");
            button.dataset.tab = id;
            button.addEventListener("click", () => {
                if (this.busy) return;
                this.tab = id;
                this.renderTab();
            });
            this.tabs.append(button);
        }
        content.append(this.tabs);

        const layout = this.element("div", "scenario-lab__layout");
        const left = this.element("section", "scenario-lab__pane");
        const right = this.element("section", "scenario-lab__pane scenario-lab__pane--response");
        this.formHeading = this.element("h3", "scenario-lab__subtitle", "Prepara la prueba");
        left.append(this.formHeading);
        this.form = this.element("form", "scenario-lab__form");
        this.form.addEventListener("submit", async event => {
            event.preventDefault();
            if (this.tab === "cashier") await this.applyCapturedScenario();
            else if (this.tab === "identity") this.startIdentityVerification();
            else if (this.tab === "withdrawal") this.openWithdrawalCashier();
            else if (this.tab === "risk-tests" || this.tab === "trace") await this.execute();
        });
        this.formFields = this.element("div", "scenario-lab__form-fields");
        this.formButtons = this.element("div", "scenario-lab__buttons");
        this.executeButton = this.element("button", "scenario-lab__primary", "Ejecutar con API");
        this.executeButton.type = "submit";
        this.batchButton = this.element("button", "scenario-lab__secondary", "Evaluar todos los ejemplos");
        this.batchButton.type = "button";
        this.batchButton.addEventListener("click", this.risk.executeBatch);
        this.formButtons.append(this.executeButton, this.batchButton);
        this.form.append(this.formFields, this.formButtons);
        left.append(this.form);

        this.plan = this.element("section", "scenario-lab__plan");
        this.resultHeading = this.element("h3", "scenario-lab__subtitle", "Qué pasó en tu prueba");
        this.meta = this.element("p", "scenario-lab__meta");
        this.meta.setAttribute("role", "status");
        this.progressPanel = this.element("div", "scenario-lab__progress");
        if (this.requestProgress?.element) this.progressPanel.append(this.requestProgress.element);
        this.response = this.element("div", "scenario-lab__journey");
        this.summary = this.element("div", "scenario-lab__summary");
        this.historyPanel = this.element("div", "scenario-lab__history");
        right.append(this.plan, this.resultHeading, this.progressPanel, this.meta, this.response, this.summary, this.historyPanel);
        layout.append(left, right);
        content.append(layout);
        this.notice = this.element("p", "scenario-lab__notice");
        this.notice.setAttribute("role", "status");
        content.append(this.notice);
        this.popup.setBody([content]).open();
        this.renderScenarioContext();
        this.renderTab();
    };

    /** Limpia solo los controles del popup; nunca modifica una política. */
    renderTab = () => {
        this.formFields.replaceChildren();
        this.fields = {};
        this.plan.replaceChildren();
        this.progressPanel.hidden = this.requestProgressTab !== this.tab;
        this.renderJourney(this.visibleResult());
        this.renderHistory();
        for (const button of this.tabs.children) {
            button.setAttribute("aria-selected", button.dataset.tab === this.tab ? "true" : "false");
        }
        this.formHeading.textContent = this.tab === "cashier" ? "Elige los datos del cajero" : this.tab === "services-sessions" ? "Servicios individuales y sesiones compuestas" : "Prepara la prueba";
        this.formButtons.hidden = this.tab === "cashier" || this.tab === "services-sessions";
        if (!this.busy) this.setNotice("");
        this.batchButton.hidden = this.tab !== "risk-tests";
        this.submitLabel = {
            "risk-tests": "Evaluar con la API",
            withdrawal: "Abrir cajero para retirar",
            identity: "Mandar a verificar",
            trace: "Consultar seguimiento",
        }[this.tab] || "Enviar a PerfectFlow";
        this.setBusy(this.busy);
        switch (this.tab) {
            case "cashier": return this.renderCashier();
            case "services-sessions": return this.renderServicesAndSessions();
            case "risk-tests": return this.risk.renderTests();
            case "identity": return this.renderIdentity();
            case "withdrawal": return this.renderWithdrawal();
            case "trace": return this.renderTrace();
            default: return;
        }
    };

    renderServicesAndSessions = async () => {
        const container = this.element("div", "scenario-lab__capabilities");
        const status = this.element("p", "scenario-lab__meta", "Consultando capacidades reales de Perfect Flow API para el comercio activo...");
        const refreshBtn = this.element("button", "scenario-lab__secondary", "Actualizar capacidades");
        refreshBtn.type = "button";
        const sessionsBox = this.element("div", "scenario-lab__cap-group");
        const activeSessionBox = this.element("div", "scenario-lab__cap-group");
        const servicesBox = this.element("div", "scenario-lab__cap-group");
        container.append(status, refreshBtn, sessionsBox, activeSessionBox, servicesBox);
        this.formFields.append(container);

        const customerId = this.demoConfig?.websiteUsernameId || "default";
        const storageKey = `pf_demo_id_sess_${customerId}`;
        const formatDateEs = iso => {
            if (!iso) return "";
            const d = new Date(iso);
            if (!Number.isFinite(d.getTime())) return "";
            const dd = String(d.getDate()).padStart(2, "0");
            const mm = String(d.getMonth() + 1).padStart(2, "0");
            const hh = String(d.getHours()).padStart(2, "0");
            const mi = String(d.getMinutes()).padStart(2, "0");
            return `${dd}/${mm}/${d.getFullYear()} ${hh}:${mi}`;
        };
        const statusLabel = st => ({
            open: "Abierta", in_progress: "En progreso", completed: "Completada",
            review: "En revisión", rejected: "No aprobada", expired: "Expirada",
            closed: "Cerrada", pending: "Pendiente", unavailable: "No disponible", not_applicable: "No aplica"
        }[st] || st);

        let activeSession = null;
        let activePortalHost = null;
        let activePortalFrame = null;
        let activePortalOrigin = null;
        let draftIdempotencyKey = `demo-id-sess-${Date.now()}`;

        const renderActiveIdentitySession = session => {
            activeSession = session;
            activeSessionBox.replaceChildren();
            if (!session?.sessionId) return;

            const card = this.element("article", "scenario-lab__cap-card");
            card.dataset.identitySessionId = session.sessionId;
            card.append(
                this.element("h4", "", `Sesión compuesta activa (${statusLabel(session.status)})`),
                this.element("p", "scenario-lab__meta",
                    `ID: ${session.sessionId} · Política v${session.policyVersion ?? 0} · Cobro: ${session.billingMode || "per_service"} · Expira: ${formatDateEs(session.expiresAtUtc)} · Sin expediente PLD`),
                this.element("p", "scenario-lab__meta",
                    session.nextStep
                        ? `Siguiente paso: ${session.nextStep.serviceId} (${statusLabel(session.nextStep.status)})`
                        : "Sin pasos pendientes.")
            );

            const stepsList = this.element("ul", "scenario-lab__meta");
            for (const step of session.steps || []) {
                const li = this.element("li", "", `${step.serviceId}: ${statusLabel(step.status)}${step.reusedFromOperationId ? " (reutilizado)" : ""}`);
                stepsList.append(li);
            }
            card.append(stepsList);

            if (session.outcomeSummary) {
                card.append(this.element("p", "scenario-lab__meta",
                    `Resultado final: ${statusLabel(session.outcomeSummary.status || session.status)} · ${session.outcomeSummary.corroborationNote || ""}`));
            }

            const actions = this.element("div", "scenario-lab__cap-actions");
            const isOpen = ["open", "in_progress"].includes(session.status);

            if (isOpen && session.portalUrl) {
                const openPortalBtn = this.element("button", "scenario-lab__secondary", "Abrir flujo en Perfect Flow");
                openPortalBtn.type = "button";
                openPortalBtn.addEventListener("click", () => {
                    if (this.onOpenIdentitySession) {
                        this.popup?.close();
                        void this.onOpenIdentitySession(session);
                        return;
                    }
                    if (!activePortalHost) return;
                    activePortalHost.replaceChildren();
                    const frame = document.createElement("iframe");
                    frame.src = session.portalUrl;
                    frame.title = "Portal de verificación de identidad Perfect Flow";
                    frame.allow = "camera";
                    frame.style.width = "100%";
                    frame.style.minHeight = "600px";
                    frame.style.border = "1px solid rgba(148, 163, 184, 0.25)";
                    frame.style.borderRadius = "14px";
                    frame.style.background = "#0b1220";
                    activePortalFrame = frame;
                    try { activePortalOrigin = new URL(session.portalUrl, window.location.origin).origin; } catch { activePortalOrigin = null; }
                    activePortalHost.append(frame);
                });
                actions.append(openPortalBtn);
            }

            const checkBtn = this.element("button", "scenario-lab__secondary", "Consultar estado");
            checkBtn.type = "button";
            checkBtn.addEventListener("click", async () => {
                checkBtn.disabled = true;
                try {
                    const fetched = await this.api.call(`/client-api/identity-sessions/${encodeURIComponent(session.sessionId)}`, { method: "GET" });
                    if (fetched?.data) {
                        renderActiveIdentitySession(fetched.data);
                        this.setNotice(`Estado actualizado: ${statusLabel(fetched.data.status)}.`);
                    }
                } catch (err) {
                    this.setNotice(err.message || "No fue posible consultar el estado de la sesión.");
                } finally {
                    checkBtn.disabled = false;
                }
            });
            actions.append(checkBtn);

            if (isOpen) {
                const closeBtn = this.element("button", "scenario-lab__secondary", "Cerrar sesión");
                closeBtn.type = "button";
                closeBtn.addEventListener("click", async () => {
                    closeBtn.disabled = true;
                    try {
                        const closed = await this.api.call(`/client-api/identity-sessions/${encodeURIComponent(session.sessionId)}/close`, { method: "POST", body: {} });
                        if (closed?.data) {
                            try { sessionStorage.removeItem(storageKey); } catch { /* noop */ }
                            renderActiveIdentitySession(closed.data);
                            this.setNotice(`Sesión cerrada: ${statusLabel(closed.data.status)}.`);
                        }
                    } catch (err) {
                        this.setNotice(err.message || "No fue posible cerrar la sesión.");
                    } finally {
                        closeBtn.disabled = false;
                    }
                });
                actions.append(closeBtn);
            } else {
                const resetBtn = this.element("button", "scenario-lab__secondary", "Preparar nueva sesión");
                resetBtn.type = "button";
                resetBtn.addEventListener("click", () => {
                    try { sessionStorage.removeItem(storageKey); } catch { /* noop */ }
                    draftIdempotencyKey = `demo-id-sess-${Date.now()}`;
                    renderActiveIdentitySession(null);
                });
                actions.append(resetBtn);
            }

            activePortalHost = this.element("div", "scenario-lab__portal-host");
            card.append(actions, activePortalHost);
            activeSessionBox.append(card);
        };

        // Escucha notificaciones del portal Perfect Flow y reconsulta siempre la API autoritativa.
        if (this._identitySessionMsgHandler) {
            window.removeEventListener("message", this._identitySessionMsgHandler);
        }
        this._identitySessionMsgHandler = async event => {
            if (!activePortalOrigin || event.origin !== activePortalOrigin) return;
            if (!activePortalFrame || event.source !== activePortalFrame.contentWindow) return;
            const msg = event?.data;
            if (msg?.source !== "perfect-flow-identity-session" || !activeSession || msg.sessionId !== activeSession.sessionId) return;
            try {
                const fetched = await this.api.call(`/client-api/identity-sessions/${encodeURIComponent(activeSession.sessionId)}`, { method: "GET" });
                if (fetched?.data) {
                    renderActiveIdentitySession(fetched.data);
                    this.setNotice(`Resultado confirmado desde Perfect Flow: ${statusLabel(fetched.data.status)}.`);
                }
            } catch { /* conserva el estado anterior */ }
        };
        window.addEventListener("message", this._identitySessionMsgHandler);

        const loadCaps = async () => {
            refreshBtn.disabled = true;
            status.textContent = "Consultando capacidades reales de Perfect Flow API...";
            sessionsBox.replaceChildren();
            servicesBox.replaceChildren();
            try {
                const res = await this.api.call("/client-api/capabilities", { method: "GET" });
                const data = res?.data || res || {};
                if (data.success !== true || data.capabilitiesStatus !== "available") {
                    throw new Error(data.message || "No fue posible confirmar las capacidades del comercio.");
                }
                status.textContent = `Política comercial versión ${data.commercialPolicyVersion ?? 0} · Los servicios deshabilitados o sin cobertura no se simulan ni se presentan como utilizables.`;
                sessionsBox.append(this.element("h4", "", "Sesiones compuestas"));
                for (const sess of data.sessions || []) {
                    const card = this.element("article", "scenario-lab__cap-card");
                    const usable = sess.contracted !== false && sess.enabled === true && sess.coverageStatus !== "incomplete";
                    const badge = !sess.enabled
                        ? "Deshabilitada / no contratada"
                        : sess.coverageStatus === "incomplete"
                            ? "Cobertura incompleta (no utilizable)"
                            : `Habilitada (${sess.coverageStatus || "complete"})`;
                    card.append(
                        this.element("strong", "", `${sess.label} — ${badge}`),
                        this.element("p", "scenario-lab__meta", `Obligatorios: ${(sess.requiredServices || []).join(", ") || "ninguno"} · ${sess.createsPldExpedient ? "Crea expediente PLD" : "Sin expediente PLD automático"}`)
                    );
                    if (Array.isArray(sess.warnings) && sess.warnings.length > 0) {
                        card.append(this.element("p", "scenario-lab__meta", `Advertencias: ${sess.warnings.join(" | ")}`));
                    }

                    if (sess.id === "identity_verification") {
                        const enabledIds = Array.isArray(sess.requiredServices) ? sess.requiredServices : [];
                        const selectedSet = new Set(enabledIds);
                        if (enabledIds.length > 0) {
                            const picker = this.element("div", "scenario-lab__cap-picker");
                            for (const sid of enabledIds) {
                                const lbl = document.createElement("label");
                                const chk = document.createElement("input");
                                chk.type = "checkbox";
                                chk.checked = true;
                                chk.disabled = !usable;
                                chk.addEventListener("change", () => {
                                    if (chk.checked) selectedSet.add(sid);
                                    else selectedSet.delete(sid);
                                    draftIdempotencyKey = `demo-id-sess-${Date.now()}`;
                                });
                                lbl.append(chk, ` ${sid}`);
                                picker.append(lbl);
                            }
                            card.append(picker);
                        }
                        const btn = this.element("button", "scenario-lab__secondary", "Crear y abrir sesión compuesta de identidad");
                        btn.type = "button";
                        btn.disabled = !usable;
                        btn.addEventListener("click", async () => {
                            const chosen = [...selectedSet];
                            if (chosen.length === 0) {
                                this.setNotice("Selecciona al menos un servicio habilitado para iniciar la sesión.");
                                return;
                            }
                            btn.disabled = true;
                            try {
                                const created = await this.api.call("/client-api/identity-sessions", {
                                    method: "POST",
                                    headers: { "Idempotency-Key": draftIdempotencyKey },
                                    body: { requiredServices: chosen }
                                });
                                if (created?.data?.sessionId) {
                                    try { sessionStorage.setItem(storageKey, created.data.sessionId); } catch { /* noop */ }
                                    renderActiveIdentitySession(created.data);
                                    this.setNotice(`Sesión compuesta creada: ${created.data.sessionId} (${statusLabel(created.data.status)}).`);
                                } else {
                                    this.setNotice(created?.message || "Respuesta recibida de Perfect Flow.");
                                }
                            } catch (err) {
                                this.setNotice(err.message || "No fue posible crear la sesión compuesta.");
                            } finally {
                                btn.disabled = !usable;
                            }
                        });
                        card.append(btn);
                    } else if (sess.id === "account_verification") {
                        const btn = this.element("button", "scenario-lab__secondary", "Probar verificación de cuenta");
                        btn.type = "button";
                        btn.disabled = !usable;
                        btn.addEventListener("click", () => { this.tab = "cashier"; this.renderTab(); });
                        card.append(btn);
                    } else if (sess.id === "withdrawal" || sess.id === "pld_expedient") {
                        const btn = this.element("button", "scenario-lab__secondary", sess.id === "pld_expedient" ? "Probar flujo PLD en retiro" : "Probar sesión de retiro");
                        btn.type = "button";
                        btn.disabled = !usable;
                        btn.addEventListener("click", () => { this.tab = "withdrawal"; this.renderTab(); });
                        card.append(btn);
                    }
                    sessionsBox.append(card);
                }
                servicesBox.append(this.element("h4", "", "Servicios individuales"));
                for (const svc of data.services || []) {
                    servicesBox.append(this.element("p", "scenario-lab__meta",
                        `${svc.label}: ${svc.integrated === false ? "Integración pendiente" : svc.enabled ? `Habilitado (${svc.observedStatus || "local"})` : "No habilitado"}`));
                    if (svc.id === "face_liveness" && svc.enabled === true && this.onOpenLivenessSession) {
                        const livenessBtn = this.element("button", "scenario-lab__secondary", "Abrir prueba de vida en Perfect Flow");
                        livenessBtn.type = "button";
                        livenessBtn.addEventListener("click", () => {
                            this.popup?.close();
                            void this.onOpenLivenessSession();
                        });
                        servicesBox.append(livenessBtn);
                    }
                }

                // Reanudar automáticamente una sesión compuesta previamente abierta al recargar la página.
                let persistedId = null;
                try { persistedId = sessionStorage.getItem(storageKey); } catch { /* noop */ }
                if (persistedId) {
                    try {
                        const resumed = await this.api.call(`/client-api/identity-sessions/${encodeURIComponent(persistedId)}`, { method: "GET" });
                        if (resumed?.data?.sessionId) {
                            renderActiveIdentitySession(resumed.data);
                        }
                    } catch {
                        try { sessionStorage.removeItem(storageKey); } catch { /* noop */ }
                    }
                }
            } catch (error) {
                status.textContent = error.message || "No fue posible consultar capacidades. No se simulan servicios.";
            } finally {
                refreshBtn.disabled = false;
            }
        };
        refreshBtn.addEventListener("click", () => void loadCaps());
        await loadCaps();
    };

    renderScenarioContext = () => {
        const { customerName, websiteUsernameId, paymentProcessor, clabeLast4 } = this.demoConfig;
        const account = clabeLast4 ? "CLABE terminada en " + clabeLast4 : "Cuenta sin datos";
        this.contextPanel.replaceChildren(
            this.element("strong", "", customerName || "Cliente de demostración"),
            this.element("span", "", [websiteUsernameId, paymentProcessor ? "Procesador configurado" : null, account].filter(Boolean).join(" · ")),
        );
    };

    renderCashier = () => {
        this.scenarioFieldsDirty = false;
        this.scenarioSubmitButton = null;
        const scenarios = this.demoConfig.scenarios || [];
        const currentPreset = this.demoConfig.scenarioPresetId || this.demoConfig.scenarioId;
        const selected = this.field(this.formFields, "cashierScenario", "Modo de operación", {
            value: currentPreset,
            items: scenarios.map(({ id, label, confirmedData, exampleConfirmedData }) => ({
                value: id,
                label: typeof (exampleConfirmedData ?? confirmedData) === "boolean"
                    ? (exampleConfirmedData ?? confirmedData) ? "Confirma los datos bancarios" : "No confirma los datos bancarios"
                    : label,
            })),
        });
        selected.disabled = scenarios.length < 2;
        this.renderDepositPlan(this.demoConfig);
        if (this.demoConfig.customScenario) {
            this.formFields.append(this.element("p", "scenario-lab__hint",
                "Usas un escenario con datos capturados. Para editarlos, vuelve a ingresar la CLABE y los campos opcionales."));
        }
        selected.addEventListener("change", () => this.changeScenario(selected));

        const defaults = this.demoConfig.scenarioDefaults || this.demoConfig;
        const data = this.demoConfig.profileConfigured === false ? { ...defaults,
            websiteUsernameId: defaults.websiteUsernameId || "pf-lab-bank-validation",
            customerName: defaults.customerName || "DANIEL RIVERA MORALES",
            email: defaults.email || "jugador.demo@example.test", phone: defaults.phone || "+12025550123"
        } : defaults;
        if (this.saveScenario && currentPreset) {
            const section = this.element("fieldset", "scenario-lab__group scenario-lab__capture");
            section.append(this.element("legend", "scenario-lab__group-title",
                "Datos que se enviarán a PerfectFlow"));
            const captured = this.element("div", "scenario-lab__fields");
            section.append(captured);
            this.formFields.append(section);
            captured.addEventListener("input", () => { this.scenarioFieldsDirty = true; });
            this.field(captured, "websiteUsernameId", "ID del cliente en el comercio", {
                value: data.websiteUsernameId, required: true, readOnly: Boolean(this.demoConfig.websiteUsernameId),
                title: "Identificador del cliente de prueba; una vez registrado se conserva su historial.", autocomplete: "off",
            });
            this.field(captured, "customerName", "Nombre completo del cliente", {
                value: data.customerName, required: true, maxLength: 200, autocomplete: "off",
            });
            this.field(captured, "paymentProcessor", "Procesador de pagos", {
                value: data.paymentProcessor, required: true, maxLength: 100, pattern: "[A-Za-z0-9._:\\-]+", autocomplete: "off",
            });
            this.field(captured, "beneficiaryName", "Titular de la cuenta", {
                value: data.beneficiaryName, required: true, maxLength: 200, autocomplete: "off",
            });
            this.field(captured, "clabe", "CLABE interbancaria (18 dígitos)", {
                value: data.clabe, required: true, maxLength: 18, pattern: "[0-9]{18}", inputMode: "numeric",
                title: "Escribe los 18 dígitos de la CLABE.", autocomplete: "off",
            });
            this.field(captured, "bankRfc", "RFC del titular (opcional)", {
                value: data.bankRfc, maxLength: 13, pattern: "[A-Za-zÑñ&]{3,4}[0-9]{6}[A-Za-z0-9]{3}",
                title: "El RFC debe tener 12 o 13 caracteres.", autocomplete: "off",
            });
            this.field(captured, "email", "Correo del cliente", {
                value: data.email, type: "email", required: true, maxLength: 254, autocomplete: "off",
            });
            this.field(captured, "phone", "Teléfono del cliente (incluye clave de país)", { value: data.phone, type: "tel", required: true, maxLength: 16, pattern: "[+]?[0-9]{7,15}", title: "Escribe entre 7 y 15 dígitos; puedes incluir + al inicio.", autocomplete: "off" });
            this.scenarioSubmitButton = this.element("button", "scenario-lab__primary", "Aplicar datos capturados");
            this.scenarioSubmitButton.type = "submit";
            this.scenarioSubmitButton.disabled = this.demoConfig.apiConfigured === false;
            this.formFields.append(this.scenarioSubmitButton);
            this.captureNotice = this.element("p", "scenario-lab__meta");
            this.captureNotice.setAttribute("role", "status");
            this.captureNotice.hidden = true;
            this.formFields.append(this.captureNotice);
        }
        if (this.demoConfig.customScenario && this.demoConfig.restoreScenarioId) {
            const restore = this.element("button", "scenario-lab__secondary", "Restaurar datos predefinidos");
            restore.type = "button";
            restore.addEventListener("click", () => this.changeScenario(selected, this.demoConfig.restoreScenarioId));
            this.formFields.append(restore);
        }

        const actions = this.element("div", "scenario-lab__buttons");
        const cashier = this.element("button", "scenario-lab__primary", "Abrir cajero con estos datos");
        cashier.type = "button";
        cashier.disabled = this.demoConfig.apiConfigured === false;
        cashier.addEventListener("click", async () => {
            if (this.busy) return;
            if (this.scenarioSubmitButton && (!this.demoConfig.customScenario || this.scenarioFieldsDirty) &&
                !this.form.reportValidity()) return;
            if (this.scenarioFieldsDirty || this.demoConfig.profileConfigured === false) {
                if (!await this.applyCapturedScenario()) return;
            }
            this.popup.close();
            this.onCashier?.({ operation: "deposit" });
        });
        actions.append(cashier);
        this.formFields.append(actions);

        const reset = this.element("button", "scenario-lab__secondary scenario-lab__reset-client-trigger", "Reiniciar datos del cliente demo");
        reset.type = "button";
        reset.disabled = this.demoConfig.apiConfigured === false;
        reset.addEventListener("click", () => this.confirmReset(reset));
        actions.append(reset);

        if (this.afterResetAll) {
            const resetAll = new ResetDemoTests({
                request: this.api.request,
                onReset: this.finishResetAll,
                isOperating: () => this.busy || this.isOperating?.(),
            });
            resetAll.render(actions);
        }
    };

    useConfig(config) {
        const clientChanged = (config.customerContext || config.websiteUsernameId) !==
            (this.demoConfig.customerContext || this.demoConfig.websiteUsernameId);
        if (clientChanged) {
            this.identityCapture = {};
            this.clearHistory();
        }
        this.demoConfig = config;
        this.api.scenarioId = config.scenarioId;
        this.api.sessionContext = config.sessionContext;
        this.renderScenarioContext();
    }

    changeScenario = async (select, selectionId) => {
        if (this.busy || !this.selectScenario) return;
        this.setBusy(true);
        select.disabled = true;
        const mode = this.demoConfig.scenarios?.find(scenario => scenario.id === select.value);
        this.renderDepositPlan(mode || this.demoConfig);
        this.setNotice("Consultando los datos del escenario…");
        try {
            const config = await this.selectScenario(selectionId || mode?.selectionId || select.value);
            this.useConfig(config);
            this.renderTab();
            this.fields.cashierScenario.focus();
            this.setNotice("El escenario cambió. El cliente y su historial se conservan.");
        } catch (error) {
            select.value = this.demoConfig.scenarioPresetId || this.demoConfig.scenarioId || "";
            this.renderDepositPlan(this.demoConfig);
            this.setNotice(error.message);
        } finally {
            select.disabled = false;
            this.setBusy(false);
        }
    };

    applyCapturedScenario = async () => {
        if (this.busy || !this.saveScenario || !this.scenarioSubmitButton) return false;
        const values = { scenarioId: this.fields.cashierScenario.value };
        for (const key of [
            "websiteUsernameId", "customerName", "paymentProcessor", "beneficiaryName", "clabe", "bankRfc", "email", "phone",
        ]) values[key] = this.fields[key].value.trim();
        this.setBusy(true);
        this.scenarioSubmitButton.disabled = true;
        this.captureNotice.hidden = false;
        this.captureNotice.textContent = "Aplicando los datos al cajero…";
        try {
            const config = await this.saveScenario(values);
            this.useConfig(config);
            this.scenarioFieldsDirty = false;
            this.captureNotice.textContent = "Datos aplicados al cliente activo. Su historial se conserva.";
            return true;
        } catch (error) {
            this.captureNotice.textContent = describeProviderMessage(error.message);
            return false;
        } finally {
            this.setBusy(false);
            this.scenarioSubmitButton.disabled = false;
        }
    };

    finishResetAll = async (data) => {
        this.identityCapture = {};
        this.clearHistory();
        this.setBusy(true);
        try {
            const config = await this.afterResetAll();
            this.useConfig(config);
            this.renderTab();
            const scope = data?.scope;
            this.setNotice(scope === "registered_test_users" || scope === "merchant_operational"
                ? "PerfectFlow confirmó el reinicio y se restauró el escenario inicial."
                : "Se borraron los datos de pruebas y se restauró el escenario inicial.");
        } catch (error) {
            this.popup?.close();
            throw error;
        } finally {
            this.setBusy(false);
        }
    };

    confirmReset = async (opener = document.activeElement) => {
        if (this.busy) return;
        if (this.isOperating?.()) {
            this.setNotice("Espera a que termine la operación abierta antes de reiniciar.");
            return;
        }
        if (this.resetDialog?.open) return;
        const dialog = this.element("dialog", "scenario-lab__reset");
        dialog.setAttribute("data-pf-session", "true");
        this.resetDialog = dialog;
        dialog.setAttribute("aria-label", "Reiniciar datos del cliente demo");
        const heading = this.element("h3", "", "¿Reiniciar este cliente demo?");
        const detail = this.element("p", "", "");
        const status = this.element("p", "scenario-lab__notice");
        status.setAttribute("role", "status");
        const buttons = this.element("div", "scenario-lab__buttons");
        const cancel = this.element("button", "scenario-lab__secondary", "Volver");
        cancel.type = "button";
        cancel.addEventListener("click", () => dialog.close());
        const confirm = this.element("button", "scenario-lab__primary", "Reiniciar datos");
        confirm.type = "button";
        const path = "demo-lab/public/customer/reset";
        let scopeToken;
        confirm.disabled = true;
        status.textContent = "Consultando el alcance del borrado…";
        confirm.addEventListener("click", async () => {
            if (!scopeToken) return;
            if (this.busy) return;
            this.setBusy(true);
            cancel.disabled = true;
            confirm.disabled = true;
            status.textContent = "Reiniciando los datos del cliente…";
            try {
                const result = await this.api.request({
                    path, method: "POST", body: { confirm: true, scopeToken }, timeoutMs: 65_000,
                });
                if (!result.ok || result.original?.success !== true || result.original.code !== "DEMO_CUSTOMER_RESET") {
                    throw new Error(result.original?.message || result.transportError ||
                        "PerfectFlow no confirmó el reinicio.");
                }
                this.identityCapture = {};
                this.clearHistory();
                const scenarioCleared = result.original.data?.scenarioCleared === true;
                const deletedCount = result.original.data?.deletedCount;
                let message = Number.isInteger(deletedCount)
                    ? `Perfect Flow eliminó ${deletedCount} ${deletedCount === 1 ? "registro" : "registros"} de prueba del cliente.`
                    : "Se borraron los datos de prueba del cliente activo.";
                try {
                    const config = await this.afterReset?.({ scenarioCleared });
                    if (config) this.useConfig(config);
                    if (this.popup?.overlay.isConnected) this.renderTab();
                    this.setNotice("Los datos del cliente de este escenario se reiniciaron.");
                } catch {
                    if (scenarioCleared) this.popup?.close();
                    message += " Recarga la página para empezar otra prueba.";
                    this.setNotice("El reinicio se confirmó. Recarga la página para empezar otra prueba.");
                }
                renderResetConfirmation(dialog, message);
            } catch (error) {
                status.textContent = describeProviderMessage(error.message);
            } finally {
                cancel.disabled = false;
                confirm.disabled = false;
                this.setBusy(false);
            }
        });
        buttons.append(cancel, confirm);
        dialog.append(heading, detail, status, buttons);
        document.body.append(dialog);
        dialog.addEventListener("close", () => {
            dialog.remove();
            const reset = this.popup?.modal?.querySelector(".scenario-lab__reset-client-trigger");
            (opener?.isConnected ? opener : reset)?.focus();
        }, { once: true });
        dialog.addEventListener("cancel", event => { if (this.busy) event.preventDefault(); });
        dialog.showModal();
        const result = await this.api.request({ path, timeoutMs: 15_000 });
        if (!dialog.open) return;
        const scope = result.original?.data;
        if (!result.ok || result.original?.code !== "DEMO_LAB_RESET_SCOPE" || !scope?.scopeToken ||
            !Array.isArray(scope.websiteUsernameIds)) {
            status.textContent = describeProviderMessage(result.original?.message) || "No se pudo consultar el alcance del borrado.";
            return;
        }
        scopeToken = scope.scopeToken;
        detail.textContent = "Base " + scope.database + ", comercio " + scope.clientId +
            ". Se borrarán los datos de prueba de " + scope.websiteUsernameIds.join(", ") + ".";
        status.textContent = "";
        confirm.disabled = false;
    };

    clearHistory = () => {
        this.lastResult = null;
        this.lastRiskResult = null;
        this.lastValidationResult = null;
        this.requestProgress = null;
        this.requestProgressTab = null;
        this.progressPanel?.replaceChildren();
        if (this.progressPanel) this.progressPanel.hidden = true;
        this.history = [];
        this.lastTrackingCode = null;
        if (this.fields.trackingCode) this.fields.trackingCode.value = "";
        this.renderJourney(null);
        this.renderHistory();
    };

    openIdentity = () => {
        if (this.disabled || this.busy) return;
        const alreadyOpen = this.popup?.overlay.isConnected;
        this.tab = "identity";
        if (alreadyOpen) this.renderTab();
        else this.render();
        this.identityNotice.textContent = "Completa los campos obligatorios en Laboratorio → Identidad para iniciar la verificación.";
        this.focusMissingIdentity();
    };

    readIdentity = () => {
        const captured = this.identityCapture.fechaNacimiento;
        const date = isCalendarDate(captured) ? captured : parseDisplayDate(captured);
        return {
            ...this.identityCapture,
            fechaNacimiento: date <= todayCalendarDate() ? date : "",
        };
    };

    focusMissingIdentity() {
        const identity = this.readIdentity();
        const missing = ["nombres", "apellidoPaterno", "fechaNacimiento"]
            .find(key => !identity[key]);
        if (missing) this.fields[missing]?.focus();
        return missing;
    }

    renderIdentity = () => {
        this.identityNotice = this.element("p", "scenario-lab__hint",
            "Captura los datos de prueba que se enviarán a PerfectFlow. La revisión de la INE se simula paso a paso.");
        this.identityNotice.setAttribute("role", "status");
        this.formFields.append(this.identityNotice);
        const fiscal = this.group("Datos de identidad");
        const today = todayCalendarDate();
        if (this.identityCapture.fechaNacimiento === undefined) this.identityCapture.fechaNacimiento = formatDisplayDate(today);
        const fields = [
            ["nombres", "Nombres", { maxLength: 150, mandatory: true }],
            ["apellidoPaterno", "Apellido paterno", { maxLength: 150, mandatory: true }],
            ["apellidoMaterno", "Apellido materno (opcional)", { maxLength: 150 }],
            ["fechaNacimiento", "Fecha de nacimiento", {
                type: "text", mandatory: true, maxLength: 10, inputMode: "numeric", placeholder: "DD/MM/AAAA", title: "Formato DD/MM/AAAA",
            }],
            ["rfc", "RFC personal (opcional)", {
                maxLength: 13, pattern: "[A-Za-zÑñ&]{4}[0-9]{6}[A-Za-z0-9]{3}",
                title: "Escribe los 13 caracteres del RFC personal.",
            }],
        ];
        for (const [key, label, options] of fields) {
            const input = this.field(fiscal, key, label, {
                ...options, value: key === "fechaNacimiento" ? formatDisplayDate(this.identityCapture[key]) : this.identityCapture[key], autocomplete: "off",
            });
            if (options.mandatory) input.setAttribute("aria-required", "true");

            input.addEventListener("input", () => {
                if (key === "fechaNacimiento") {
                    const digits = input.value.replace(/\D/g, "").slice(0, 8);
                    input.value = [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].filter(Boolean).join("/");
                }
                this.identityCapture[key] = input.value.trim();
            });
        }
    };

    startIdentityVerification = () => {
        if (this.busy || this.disabled || this.demoConfig.apiConfigured === false || !this.onKyc) return;
        if (this.isOperating?.()) {
            this.identityNotice.textContent = "Espera a que termine la operación que ya está abierta.";
            return;
        }
        const missing = this.focusMissingIdentity();
        if (missing) {
            this.identityNotice.textContent = missing === "fechaNacimiento"
                ? "Introduce una fecha de nacimiento válida (DD/MM/AAAA)."
                : "Completa nombres, apellido paterno y fecha de nacimiento.";
            return;
        }
        this.popup.close();
        void this.onKyc();
    };

    renderWithdrawal = () => {
        this.formHeading.textContent = "Prepara un retiro para el cajero";
        this.field(this.formFields, "withdrawalAmount", "Monto del retiro (MXN)", {
            type: "number", required: true, placeholder: "Introduce el monto",
        });
        this.fields.withdrawalAmount.min = "0.01";
        this.fields.withdrawalAmount.step = "0.01";
        this.renderPlan("Con el monto de esta prueba, el cajero te permitirá elegir un método disponible. Al confirmar el retiro en el cajero, PerfectFlow creará la sesión y abrirá el portal para elegir la cuenta.");
    };

    openWithdrawalCashier = () => {
        if (this.busy || this.demoConfig.apiConfigured === false || !this.form.reportValidity()) return;
        const withdrawalAmount = Number(this.fields.withdrawalAmount.value);
        if (!Number.isFinite(withdrawalAmount) || withdrawalAmount < 0.01) return;
        this.popup.close();
        this.onCashier?.({ operation: "withdrawal", withdrawalAmount });
    };

    renderTrace = () => {
        this.formHeading.textContent = "Consulta una validación bancaria";
        this.formFields.append(this.element("p", "scenario-lab__hint",
            "Usa el código que devuelve PerfectFlow al iniciar una validación. Si esta prueba generó uno, se carga automáticamente."));
        this.field(this.formFields, "trackingCode", "Código de seguimiento bancario", {
            value: this.lastTrackingCode, required: true, maxLength: 128, autocomplete: "off",
        });
    };

    renderPlan(message) {
        const detail = this.element("p", "scenario-lab__hint", message);
        detail.setAttribute("role", "status");
        this.plan.replaceChildren(this.element("h3", "scenario-lab__subtitle", "Qué hará el cajero"), detail);
    }

    renderDepositPlan = (scenario) => {
        const message = scenario?.confirmedData === true
            ? "Al depositar, el cajero registrará el depósito y enviará a PerfectFlow los datos bancarios que el procesador confirma como auténticos."
            : "Al depositar, el cajero registrará el depósito y solicitará la validación bancaria a PerfectFlow. Si se inicia la validación, su código aparecerá en Seguimiento.";
        this.renderPlan(message);
    };

    visibleResult = () => {
        if (this.tab === "trace") return this.lastValidationResult;
        if (this.tab === "risk-tests") return this.lastRiskResult;
        return this.lastResult;
    };

    /** Devuelve un body apto para las rutas existentes del Demo Backend. */
    buildRequest = () => {
        const value = key => this.fields[key]?.value ?? "";
        if (this.tab === "risk-tests") return this.risk.buildRequest();
        if (this.tab === "trace") {
            const trackingCode = value("trackingCode").trim();
            if (!trackingCode) throw new Error("Escribe un código de seguimiento.");
            return { path: "accounts/validation/" + encodeURIComponent(trackingCode), readOnly: true };
        }
        throw new Error("Escenario no reconocido.");
    };

    /** Estado de espera local. El resultado siempre vendrá de las API. */
    setBusy = value => {
        this.busy = value;
        this.form.setAttribute("aria-busy", String(value));
        this.executeButton.disabled = value || this.demoConfig.apiConfigured === false || this.tab === "identity" && !this.onKyc;
        this.batchButton.disabled = value || this.demoConfig.apiConfigured === false;
        this.executeButton.textContent = value ? "Esperando respuesta…" : this.submitLabel;
    };

    setNotice = message => {
        if (this.notice?.isConnected) this.notice.textContent = describeProviderMessage(message);
    };

    /**
     * Ejecuta una operación explícita. Si no hay respuesta HTTP, NO infiere
     * rechazo o aprobación y no reenvía automáticamente el POST.
     */
    execute = async () => {
        if (this.busy || this.disabled) return;
        let message = "";
        let progress;
        try {
            const request = this.buildRequest();
            this.setBusy(true);
            this.setNotice("");
            progress = new SessionProgress({
                heading: "Avance de la solicitud",
                steps: ["Solicitud iniciada", "Respuesta de PerfectFlow"],
            });
            this.requestProgress = progress;
            this.requestProgressTab = this.tab;
            if (this.progressPanel) this.progressPanel.hidden = false;
            progress.render(this.progressPanel);
            progress.setBusy(true);
            progress.update(1, "Esperando la respuesta de PerfectFlow…");
            const result = await this.api.request(request);
            progress.update(result.httpStatus ? 2 : 1, "", { showCurrent: false });
            this.presentResult(result);
        } catch (error) {
            message = error.message;
        } finally {
            if (message) progress?.update(1, "", { showCurrent: false });
            progress?.setBusy(false);
            this.setBusy(false);
            this.setNotice(message);
        }
    };

    /** Resumen visual que nunca suplanta la respuesta JSON de origen. */
    renderSummary = result => {
        this.summary.replaceChildren();
        const evaluation = result.original?.data?.evaluation || result.original?.risk;
        if (!evaluation || typeof evaluation !== "object") return;
        const items = [
            ["Versión política", result.original?.data?.policyVersion ?? "No disponible"],
            ["Acción", evaluation.actionLabel || evaluation.action || "No disponible"],
            ["Score bruto", evaluation.rawScore ?? evaluation.score ?? "No disponible"],
            ["Score efectivo", evaluation.effectiveScore ?? evaluation.score ?? "No disponible"],
            ["Cobertura", evaluation.coverageLabel || evaluation.status || "No disponible"],
        ];
        for (const [label, value] of items) {
            const item = this.element("div", "scenario-lab__metric");
            item.append(this.element("span", "", label), this.element("strong", "", value));
            this.summary.append(item);
        }
        this.risk.renderEvaluatedRules(this.summary, evaluation);
    };

    describeOperation = (path, method) => {
        if (path?.includes("/demo-lab/deposit/preview")) return "Consultamos un ejemplo de depósito; no se registra una operación.";
        if (path?.includes("/deposits/")) return "Registramos el depósito y enviamos la evidencia bancaria a PerfectFlow.";
        if (path?.includes("/risk/")) return "Consultamos las reglas vigentes con los datos de la prueba.";
        if (path?.endsWith("/withdrawals/session") && method === "POST") return "Pedimos abrir la sesión de retiro de este cliente.";
        if (path?.includes("/withdrawals/")) return "Consultamos el estado de tu retiro con PerfectFlow.";
        if (path?.endsWith("/accounts/verification-session") && method === "POST") return "Pedimos abrir una sesión de verificación bancaria.";
        if (path?.endsWith("/accounts/manual-verification")) return "Solicitamos verificar la CLABE que capturaste.";
        if (path?.includes("/accounts/")) return "Consultamos la verificación de la cuenta en PerfectFlow.";
        if (path?.endsWith("/kyc/simulation/complete")) return "Enviamos los datos capturados a PerfectFlow como una simulación de identidad.";
        if (path?.includes("/kyc/")) return "Consultamos el estado de identidad que guarda PerfectFlow.";
        if (path?.includes("/rfc/")) return "Enviamos los datos de prueba para calcular el RFC.";
        return "Consultamos los datos de prueba en PerfectFlow.";
    };

    renderJourney = result => {
        this.resultHeading.textContent = "Qué pasó en tu prueba";
        this.resultHeading.hidden = !result;
        this.meta.hidden = !result;
        this.response.replaceChildren();
        this.meta.textContent = result ? "Resultado de la última operación" :
            "Abre el cajero o elige una consulta para ver su resultado.";
        if (!result) {
            this.summary.replaceChildren();
            return;
        }

        const data = result.original || {};
        const validation = data.validation || data;
        const deposit = data.deposit;
        const sent = data.perfectFlowRequest || result.request;
        const status = validation.status;
        const depositRecorded = deposit?.status === "recorded";
        const simulation = validation.simulation === true;
        const prefix = depositRecorded ? "El depósito se registró. " : "";
        let outcome = describeUnstartedBankValidation(data) ||
            describeProviderMessage(validation.errorMessage || validation.message || data.message || result.transportError);
        if (!outcome && data.data?.evaluation) outcome = "PerfectFlow devolvió la evaluación de riesgo.";
        if (!outcome) outcome = result.ok ? "PerfectFlow respondió a la consulta." : "La operación requiere revisión.";
        const account = result.path?.includes("/deposits/") && sent && this.demoConfig.clabeLast4
            ? " · Cuenta terminada en " + this.demoConfig.clabeLast4
            : "";
        const evidence = typeof sent?.confirmedData === "boolean"
            ? sent.confirmedData
                ? "El procesador confirmó la autenticidad de los datos bancarios"
                : "Se recibió información bancaria sin confirmación del procesador"
            : "Datos de prueba de " + (this.demoConfig.customerName || "la cuenta");
        let operation = this.describeOperation(result.path, result.method);
        if (result.path?.includes("/deposits/")) {
            if (!depositRecorded) operation = "Solicitamos el registro del depósito a PerfectFlow.";
            else if (simulation) operation = "Registramos el depósito y solicitamos una validación de prueba a PerfectFlow.";
        }
        const rows = [
            ["Información de la prueba", evidence + account],
            ["Qué hicimos", operation],
            ["Resultado", outcome.startsWith(prefix) ? outcome : prefix + outcome],
        ];
        if (validation.trackingCode)
            rows.push(["Código de seguimiento", validation.trackingCode]);
        if (validation.reconciliationRequired || data.reconciliationRequired)
            rows.push(["Siguiente paso", "Consulta el intento antes de volver a enviarlo."]);
        else if (["pending", "processing", "in_progress", "pending_kyc"].includes(status))
            rows.push(["Siguiente paso", "El resultado sigue pendiente. Consulta el seguimiento de la operación."]);
        for (const [label, value] of rows) {
            const row = this.element("div", "scenario-lab__result");
            row.append(this.element("strong", "", label), this.element("p", "", value));
            this.response.append(row);
        }
        this.renderSummary(result);
    };

    /** Mantiene el código que recibió del servidor sin inferirlo de una sesión. */
    rememberOperation = result => {
        if (!result || this.disabled) return;
        const original = result.original;
        const returnedCode = original?.validation?.trackingCode || original?.trackingCode;
        const trackingCode = typeof returnedCode === "string" && returnedCode ? returnedCode : null;
        const recordedDeposit = result.path?.startsWith("/client-api/deposits/") &&
            (original?.deposit?.status === "recorded" || original?.deposit?.alreadyRegistered === true);

        if (recordedDeposit && (!trackingCode || trackingCode !== this.lastTrackingCode)) {
            this.lastValidationResult = null;
        }
        if (trackingCode || recordedDeposit) {
            if (this.tab === "trace" && this.fields.trackingCode &&
                (!this.fields.trackingCode.value || this.fields.trackingCode.value === this.lastTrackingCode)) {
                this.fields.trackingCode.value = trackingCode || "";
            }
            this.lastTrackingCode = trackingCode;
        }
        if (result.path?.startsWith("/client-api/demo-lab/risk/")) this.lastRiskResult = result;
        else this.lastResult = result;
        if (result.path?.startsWith("/client-api/accounts/validation/")) this.lastValidationResult = result;
        if (this.popup?.overlay.isConnected) this.renderJourney(this.visibleResult());
    };

    presentResult = (result, addHistory = true) => {
        if (this.disabled) return;
        this.rememberOperation(result);
        if (addHistory) {
            this.history.unshift({ date: new Date().toLocaleTimeString("es-MX"), path: result.path, method: result.method, ok: result.ok });
            this.history = this.history.slice(0, 12);
            if (this.popup?.overlay.isConnected) this.renderHistory();
        }
    };

    renderHistory = () => {
        this.historyPanel.replaceChildren();
        if (this.tab === "trace") return;
        const items = this.history.filter(entry => entry.path?.includes("/demo-lab/risk/") === (this.tab === "risk-tests"));
        if (!items.length) return;
        this.historyPanel.append(this.element("h4", "", "Pruebas recientes"));
        for (const entry of items.slice(0, 8)) {
            this.historyPanel.append(this.element("p", "", entry.date + " · " +
                this.describeOperation(entry.path, entry.method) + (entry.ok ? "" : " Requiere revisión.")));
        }
    };

    /** El cambio del cliente invalida el laboratorio y su contexto. */
    stop = () => {
        this.disabled = true;
        this.resetDialog?.close();
        this.popup?.close();
    };
}
