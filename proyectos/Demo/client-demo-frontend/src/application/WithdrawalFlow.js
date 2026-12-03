import { describeProviderMessage } from "../utils/describeProviderMessage.js";
import SessionDialog from "../components/SessionDialog.js";
import { bindCashierSubmit, showMethodPicker } from "../components/CashierForm.js";
import { Popup } from "../components/Popup.js";
/**
 * Presenta el portal de retiro y detiene su seguimiento al cerrarlo o abandonar la página.
 * @param {Object} options URL del backend y acciones explícitas del flujo.
 */
export default class WithdrawalFlow {
    constructor({ CLIENT_API_URL, WEBSITE_USERNAME_ID, getSafeExternalUrl, showAlert, api, createDialog, onResult }) {
        this.CLIENT_API_URL = CLIENT_API_URL;
        this.WEBSITE_USERNAME_ID = WEBSITE_USERNAME_ID;
        this.getSafeExternalUrl = getSafeExternalUrl;
        this.showAlert = showAlert;
        this.api = api;
        this.onResult = onResult;
        this.createDialog = createDialog || ((url) => {
            const dialog = new SessionDialog("Sesión de retiro");
            if (url !== "about:blank") dialog.navigate(url);
            return dialog;
        });
        // Un solo retiro, una sola ventana y un solo seguimiento por pestaña.
        // El navegador presenta el portal; Perfect Flow conserva todas las decisiones.
        this.withdrawalStorageKey = `perfectFlow.withdrawal:${this.CLIENT_API_URL}:${this.WEBSITE_USERNAME_ID}`;
        this.withdrawalPopup = null;
        this.withdrawalSession = null;
        this.withdrawalPoll = null;
        this.withdrawalPopupName = `perfectFlowWithdrawal_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        // La trazabilidad del retiro utiliza las respuestas que YA recibe el Demo.
        // No añade consultas, sesiones ni decisiones bancarias.
        this.clearWithdrawalEvidence();
    }

    clearWithdrawalEvidence() {
        this.withdrawalEvidence = {
            request: null,
            creation: null,
            status: null,
            error: null,
        };
    }
    // ========================================================
    // RETIRO
    // ========================================================
    /**
     * Abre la ventana del portal dentro del gesto del usuario y valida su dirección.
     */
    openPerfectFlowPopup = (url, { allowBlank = false, name = "perfectFlow" } = {}) => {
        const safeUrl =
            allowBlank && url === "about:blank" ? "about:blank" : this.getSafeExternalUrl(url);
        if (!safeUrl) {
            throw new Error("La dirección del portal no es válida.");
        }
        return this.createDialog(safeUrl, name);
    };
    /** Cierra únicamente la sesión de este diálogo. Un resultado financiero confirmado permanece en la API. */
    notifyClosure = (session) => {
        if (!session?.sessionId || !this.api.closePortalSession) return;
        void this.api.closePortalSession("withdrawals/session", session.sessionId, session.portalKey)
            .catch((error) => this.showWithdrawalStatus(error.message));
    };
    dismissWithdrawal = () => {
        const popup = this.withdrawalPopup;
        this.withdrawalPopup = null;
        this.stopWithdrawalPolling();
        this.notifyClosure(this.withdrawalSession);
        this.withdrawalSession = null;
        const button = document.querySelector("#cashierButton") || document.querySelector("#withdrawalButton");
        if (button) {
            button.disabled = false;
            if (popup?.confirmed) button.focus?.();
        }
        if (popup && !popup.closed) popup.close();
    };
    /**
     * Intenta enfocar la ventana sin descartar la sesión cuando el navegador lo impide.
     */
    focusWithdrawalPopup = (popup) => {
        try {
            if (popup && !popup.closed) {
                popup.focus();
            }
        } catch {}
    };
    /**
     * Muestra el estado informado del retiro en la página del Demo.
     */
    showWithdrawalStatus = (text) => {
        const button =
            document.querySelector("#cashierButton") || document.querySelector("#withdrawalButton");
        if (!button) {
            return;
        }
        let status = document.querySelector("#withdrawalStatusMessage");
        if (!status) {
            status = document.createElement("p");
            status.id = "withdrawalStatusMessage";
            status.setAttribute("role", "status");
            status.setAttribute("aria-live", "polite");
            status.className = "cashier-notice";
            button.insertAdjacentElement("afterend", status);
        }
        status.textContent = describeProviderMessage(text);
    };
    /**
     * Presenta el estado de preparación o seguimiento dentro de la ventana disponible.
     */
    showWithdrawalPopupState = (popup, { title, message, loading = false }) => {
        if (popup && !popup.closed) popup.showState({ title, message: describeProviderMessage(message), loading });
    };
    /**
     * Navega la ventana existente hacia el portal de la sesión.
     */
    navigateWithdrawalPopup = (popup, url) => {
        if (!popup || popup.closed || !url) {
            return false;
        }
        try {
            popup.navigate(url);
            this.focusWithdrawalPopup(popup);
            return true;
        } catch {
            this.showWithdrawalStatus("Tu sesión ya está creada. Vuelve a abrirla desde el cajero.");
            return false;
        }
    };
    /** Abre el formulario sin crear sesión. Solo los métodos recibidos de la API son seleccionables. */
    openWithdrawalForm = async (sharedPopup, { amount: initialAmount, currency } = {}) => {
        const popup =
            sharedPopup ||
            new Popup({
                eyebrow: "RETIRO",
                title: "Realiza un retiro",
                subtitle: "Elige el método y el importe de tu retiro.",
            });
        const form = document.createElement("form");
        form.className = "withdrawal-modal-form";
        const status = document.createElement("p");
        status.setAttribute("role", "status");
        status.className = "pf-loading-card";
        status.textContent = "Consultando métodos disponibles…";
        form.append(status);
        popup.setBody([form]);
        if (!sharedPopup) popup.open();
        try {
            const response = await (this.api?.request || fetch)(this.CLIENT_API_URL + "/client-api/capabilities", {
                headers: this.api.demoHeaders?.(),
                signal: AbortSignal.timeout(12000),
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.message);
            const method = document.createElement("select");
            method.setAttribute("aria-label", "Método de retiro");
            method.id = "withdrawalMethod";
            for (const item of data.withdrawalMethods || []) {
                const option = document.createElement("option");
                option.value = item.id;
                option.textContent = item.label;
                method.append(option);
            }
            const label = document.createElement("label");
            label.textContent = currency ? "Monto del retiro (" + currency + ")" : "Monto del retiro";
            const amount = document.createElement("input");
            amount.type = "number";
            amount.min = "0.01";
            amount.required = true;
            amount.step = "0.01";
            amount.placeholder = "Otro monto";
            amount.id = "withdrawalAmount";
            if (Number.isFinite(initialAmount) && initialAmount >= 0.01) amount.value = String(initialAmount);
            label.append(amount);
            const help = document.createElement("p");
            help.className = "form-help";
            help.textContent = "En la sesión elegirás la cuenta que recibirá el retiro.";
            const submit = document.createElement("button");
            submit.type = "submit";
            submit.className = "button button--primary";
            submit.textContent = "Retirar";
            submit.disabled = !method.options.length;
            status.className = "";
            status.textContent = method.options.length
                ? ""
                : "Por el momento no hay métodos de retiro disponibles.";
            form.append(method, label, help, submit);
            showMethodPicker(method);
            form.dataset.action = "Retirar";
            bindCashierSubmit(form, amount, submit, (button) => {
                button.disabled = true;
                void this.openWithdrawalFlow({ currency, amount: Number(amount.value), paymentMethod: method.value });
                popup.close();
            });
        } catch (error) {
            status.className = "";
            status.textContent = describeProviderMessage(error.message) || "No fue posible consultar los métodos de retiro.";
        }
    };
    /** Abre el borrador del monto elegido y vincula sus respuestas al diálogo que lo solicitó. */
    openWithdrawalFlow = async ({ currency, amount, paymentMethod } = {}) => {
        if (this.withdrawalPopup && !this.withdrawalPopup.closed) {
            this.focusWithdrawalPopup(this.withdrawalPopup);
            return;
        }
        if (this.withdrawalPopup) this.dismissWithdrawal();
        // Reservar exactamente una ventana desde el clic. No abrir otra tras un fetch.
        const popup = this.openPerfectFlowPopup("about:blank", {
            allowBlank: true,
            name: this.withdrawalPopupName,
        });
        if (!popup) {
            this.showAlert(
                "Sesión no disponible",
                "Vuelve a abrir el cajero para iniciar tu sesión.",
                "warning",
            );
            return;
        }
        this.withdrawalPopup = popup;
        this.opening = true;
        popup.onDismiss = () => {
            if (this.withdrawalPopup === popup) this.dismissWithdrawal();
        };
        this.clearWithdrawalEvidence();
        this.withdrawalEvidence.request = {
            method: "POST",
            route: "/client-api/withdrawals/session",
            body: {
                websiteUsernameId: this.WEBSITE_USERNAME_ID,
            },
        };
        const requestedAmount = amount ?? document.querySelector("#withdrawalAmount")?.value;
        this.withdrawalEvidence.request.body.paymentMethod =
            paymentMethod || document.querySelector("#withdrawalMethod")?.value || "bank_transfer";
        if (requestedAmount) {
            this.withdrawalEvidence.request.body.withdrawalAmount = Number(requestedAmount);
        }
        if (currency) this.withdrawalEvidence.request.body.currency = currency;
        this.renderWithdrawalActivity();
        const button =
            document.querySelector("#cashierButton") || document.querySelector("#withdrawalButton");
        if (button) {
            button.disabled = true;
        }

        try {
            this.showWithdrawalPopupState(popup, {
                title: "Preparando tu retiro",
                message: "Perfect Flow está comprobando tu identidad y preparando la sesión.",
                loading: true,
            });
            this.showWithdrawalStatus("Preparando la sesión de retiro.");
            // No bloquear aquí con /kyc/status. El resumen ya lo consulta y el backend
            // comprueba KYC antes de crear la sesión. alreadyVerified no autoriza retiros.
            const requestBody = this.withdrawalEvidence.request.body;
            const previousKey = this.lastIntentKey;
            this.lastIntentKey = globalThis.crypto.randomUUID();
            try { window.sessionStorage.setItem(this.withdrawalStorageKey + ":intent", this.lastIntentKey); } catch {}
            const session = await this.api.createWithdrawalSession(
                requestBody.withdrawalAmount,
                requestBody.currency,
                requestBody.paymentMethod,
                this.lastIntentKey, previousKey,
            );
            if (typeof session.sessionId !== "string" || !session.sessionId) {
                throw new Error(
                    "La API no devolvió el identificador de la sesión. No se creará otra automáticamente.",
                );
            }
            if (this.withdrawalPopup !== popup || popup.closed) {
                this.notifyClosure(session);
                return;
            }
            this.withdrawalEvidence.creation = session;
            this.renderWithdrawalActivity();
            this.withdrawalSession = {
                sessionId: session.sessionId,
                portalKey: session.portalKey || null,
                withdrawalUrl: this.getSafeExternalUrl(session.withdrawalUrl),
            };
            this.watchWithdrawalSession(session.sessionId);
            if (!this.withdrawalSession.withdrawalUrl) {
                throw new Error(
                    "La sesión existe, pero la API no devolvió una dirección válida para el portal.",
                );
            }
            
            this.navigateWithdrawalPopup(popup, this.withdrawalSession.withdrawalUrl);
        } catch (error) {
            const rejectedByApi =
                Number.isInteger(error.httpStatus) &&
                error.httpStatus >= 400 &&
                error.httpStatus < 500 &&
                ![408, 409, 425, 429].includes(error.httpStatus);
            if (this.withdrawalPopup !== popup || popup.closed) return;
            const title = rejectedByApi ? "Retiro no iniciado" : "No se pudo completar la apertura";
            this.showWithdrawalPopupState(popup, {
                title,
                message: error.message,
            });
            this.withdrawalEvidence.error = error.message;
            this.renderWithdrawalActivity();
            this.showWithdrawalStatus(error.message);
        } finally {
            this.opening = false;
            if (button && (!this.withdrawalPopup || this.withdrawalPopup === popup)) {
                button.disabled = false;
            }
        }
    };
    /**
     * Actualiza la tarjeta del retiro con la solicitud y la respuesta disponibles.
     */
    renderWithdrawalActivity = () => {
        const { creation, status, error } = this.withdrawalEvidence;
        const message = status?.message || error || creation?.message;
        if (message) this.showWithdrawalStatus(message);
        if (status || creation) this.onResult?.(status || creation);
        else if (error) this.onResult?.({ success: false, message: error });
    };
    // ========================================================
    // CONSULTAR ESTADO DE RETIRO
    // ========================================================
    /**
     * Detiene únicamente el temporizador de consulta de la sesión de retiro.
     */
    stopWithdrawalPolling = () => {
        if (!this.withdrawalPoll) {
            return;
        }
        window.clearTimeout(this.withdrawalPoll.timer);
        this.withdrawalPoll = null;
    };
    /**
     * Comprueba que la aprobación contiene los datos requeridos antes de cerrar el popup.
     */
    hasCompleteWithdrawalApproval = (session) => {
        return session.status === "approved" && session.success !== false && session.canWithdraw === true;
    };
    /**
     * Presenta el resultado confirmado y aplica el cierre de ventana previsto por el flujo.
     */
    applyWithdrawalResult = (sessionId, session) => {
        if (this.withdrawalSession?.sessionId !== sessionId) {
            return false;
        }
        if (session.sessionId && session.sessionId !== sessionId) {
            throw new Error("La respuesta no corresponde a la sesión de retiro consultada.");
        }
        this.withdrawalEvidence.status = session;
        this.withdrawalEvidence.error = null;
        this.renderWithdrawalActivity();
        const status = String(session.status || "").toLowerCase();
        // El portal de PerfectFlow muestra la revisión vigente dentro de la misma sesión.
        if (session.success === true && status === "review") return false;
        const approved = this.hasCompleteWithdrawalApproval(session);
        const terminal = [
            "approved",
            "review",
            "rejected",
            "cancelled",
            "canceled",
            "expired",
            "error",
            "completed",
            "failed",
            "returned",
        ].includes(status);
        if (!approved && !terminal) {
            this.showWithdrawalStatus(session.message || "La verificación del retiro continúa pendiente.");
            return false;
        }
        // El portal de Perfect Flow presenta el resultado en la misma ventana.
        // El comercio solo conserva el resultado y espera que el jugador cierre esa sesion.
        this.stopWithdrawalPolling();
        this.lastIntentKey = null;
        try { window.sessionStorage.removeItem(this.withdrawalStorageKey + ":intent"); } catch {}
        this.withdrawalSession = { ...this.withdrawalSession, ...session, sessionId };
        const message = session.message || (approved ? "Cuenta autorizada por Perfect Flow." :
            status === "completed" ? "Retiro completado." : "La sesión terminó sin autorización de retiro.");
        this.showWithdrawalStatus(message);
        // El comercio ya recibió el resultado autenticado. Solo estados positivos cierran solos.
        if (session.sessionId === sessionId && session.success === true &&
            (approved || status === "completed")) {
            this.withdrawalPopup?.confirmResult?.({
                title: approved ? "Solicitud de retiro autorizada" : "Retiro completado",
                message: approved ? "Datos enviados correctamente. El pago aún depende del resultado financiero del comercio." :
                    "El comercio confirmó el resultado financiero del retiro.",
            });
        }
        return true;
    };
    /**
     * Consulta la misma sesión y conserva los reintentos de lectura y la gestión de respuestas atrasadas.
     */
    watchWithdrawalSession = (sessionId) => {
        // Un segundo clic reutiliza el seguimiento, no crea otro temporizador.
        if (this.withdrawalPoll?.sessionId === sessionId) {
            return;
        }
        this.stopWithdrawalPolling();
        const poll = {
            startedAt: Date.now(),
            sessionId,
            timer: null,
            failures: 0,
        };
        this.withdrawalPoll = poll;
        /**
         * Consulta el estado de la operación existente y programa el seguimiento que corresponde al resultado.
         */
        const query = async () => {
            if (this.withdrawalPoll !== poll || this.withdrawalSession?.sessionId !== sessionId) {
                return;
            }
            try {
                const session = await this.api.getWithdrawalSession(sessionId);
                // Una respuesta antigua no puede cerrar una ventana de un retiro nuevo.
                if (
                    this.withdrawalPoll !== poll ||
                    this.withdrawalSession?.sessionId !== sessionId
                ) {
                    return;
                }
                poll.failures = 0;
                if (this.applyWithdrawalResult(sessionId, session)) {
                    return;
                }
            } catch (error) {
                if (this.withdrawalPoll !== poll) {
                    return;
                }
                this.withdrawalEvidence.error = error.message || "No se pudo consultar la sesión.";
                this.renderWithdrawalActivity();
                poll.failures += 1;
                this.showWithdrawalStatus(error.message || "No se pudo consultar el estado.");
                if (
                    [401, 403, 404, 410].includes(error.httpStatus) ||
                    error.code === "DEMO_CONTEXT_CHANGED"
                ) {
                    this.dismissWithdrawal();
                    return;
                }
            }
            if (this.withdrawalPoll === poll && this.withdrawalSession?.sessionId === sessionId) {
                if (Date.now() - poll.startedAt >= 30 * 60_000) {
                    this.stopWithdrawalPolling();
                    this.showWithdrawalStatus("Seguimiento finalizado. Consulta el resultado dentro del portal de Perfect Flow.");
                    return;
                }
                // Consultas secuenciales: nunca se acumulan aunque el servidor responda lento.
                const delay = Math.min(1500 * 2 ** Math.min(poll.failures, 4), 15000);
                poll.timer = window.setTimeout(query, delay);
            }
        };
        // El estado de la sesión no depende de que la ventana siga abierta.
        void query();
    };
    /** Vincula los eventos una sola vez; repetir el arranque no duplica solicitudes ni temporizadores. */
    start() {
        if (this.started) return;
        this.started = true;
        window.addEventListener("pagehide", this.dismissWithdrawal);
        // Retira referencias locales de versiones anteriores sin reanudar su seguimiento.
        try {
            this.lastIntentKey = window.sessionStorage.getItem(this.withdrawalStorageKey + ":intent");
            window.sessionStorage.removeItem(this.withdrawalStorageKey);
        } catch {}
    }
}
