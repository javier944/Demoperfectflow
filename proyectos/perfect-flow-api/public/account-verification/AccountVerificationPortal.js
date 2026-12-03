import { mergeFields } from "../shared/recordFields.js";
import { sessionBankName, sessionMessage } from "../shared/sessionMessage.js";
import { accountStatus, accountIssue, isBankValidationTimeout } from "../shared/accountMessages.js";
import { BankAccountSelect } from "./BankAccountSelect.js";
import { SessionProgress } from "../shared/SessionProgress.js";
import SessionCompletion from "../shared/SessionCompletion.js";

const bankTimeoutTitle = "Terminó el plazo de verificación";

// Perfect Flow | Portal de verificación bancaria.
// Este portal NO selecciona cuentas para retiro ni confirma RFC.
// Sus únicas operaciones públicas son consultar la sesión e iniciar una verificación.

/** AccountVerificationPortal: conserva el estado de esta pantalla y vincula sus eventos una sola vez. */
export default class AccountVerificationPortal {
    // Perfect Flow | Portal de verificación bancaria.
    // Este portal NO selecciona cuentas para retiro ni confirma RFC.
    // Sus únicas operaciones públicas son consultar la sesión e iniciar una verificación.
    content = document.querySelector("#content");
    message = document.querySelector("#message");
    constructor({ sessionId = window.location.pathname.split("/").filter(Boolean).pop(), request = (...args) => fetch(...args) } = {}) {
        this.sessionId = sessionId;
        this.send = request;
    }
    get API_BASE() { return `/account-verification-api/${encodeURIComponent(this.sessionId || "")}`; }
    POLL_INTERVAL_MS = 5000;
    refreshTimer = null;
    sendingVerification = false;
    refreshing = false;
    submittedClabe = null;
    progress = new SessionProgress(["Abrir sesión", "Verificar cuenta", "Resultado bancario"]);
    completion = new SessionCompletion();

    /**
     * La API devuelve un contrato JSON con `scenario` y, a veces, un código HTTP
     * distinto de 200. Conservamos ambos para mostrar los errores correctamente.
     */
    request = async (path, options = {}) => {
        try {
            const response = await this.send(
                path,
                mergeFields([
                    {
                        signal: AbortSignal.timeout(options.method === "POST" ? 30000 : 12000),
                        credentials: "same-origin",
                        cache: "no-store",
                    },
                    options,
                ]),
            );
            const result = await response.json();
            if (!result || typeof result !== "object" || typeof result.scenario !== "string") {
                return {
                    ok: false,
                    scenario: "server_error",
                    message:
                        "La respuesta no permite confirmar el estado. Consulta la sesión; no repitas la operación.",
                };
            }
            return mergeFields([
                result,
                {
                    ok: response.ok,
                    message:
                        sessionMessage(result.message) ||
                        (response.ok
                            ? "Solicitud completada."
                            : "No fue posible completar la solicitud."),
                    scenario: result.scenario || (response.ok ? "unknown" : "server_error"),
                },
            ]);
        } catch {
            return {
                ok: false,
                scenario: "server_error",
                message:
                    "No se pudo conectar con Perfect Flow. Comprueba tu conexión e intenta consultar nuevamente.",
            };
        }
    };

    /**
     * Consulta el estado actual de la sesión por el endpoint existente.
     */
    getState = () => {
        return this.request(`${this.API_BASE}/state`);
    };

    /**
     * Envía la cuenta capturada al flujo de verificación del portal.
     */
    verifyClabe = (clabe) => {
        return this.request(`${this.API_BASE}/verify-clabe`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                clabe,
            }),
        });
    };

    /**
     * Crea y configura el elemento DOM solicitado.
     */
    createElement = (tag, text, className) => {
        const node = document.createElement(tag);
        if (text !== undefined && text !== null) {
            node.textContent = String(text);
        }
        if (className) {
            node.className = className;
        }
        return node;
    };

    /**
     * Devuelve la CLABE enmascarada para su presentación.
     */
    maskedClabe = (clabe) => {
        return `•••• ${String(clabe || "").slice(-4)}`;
    };

    /**
     * Cancela el temporizador de actualización que mantiene el módulo.
     */
    clearTimer = () => {
        if (this.refreshTimer !== null) {
            window.clearTimeout(this.refreshTimer);
        }
        this.refreshTimer = null;
    };

    /**
     * Programa la actualización del estado del portal.
     */
    scheduleRefresh = () => {
        this.clearTimer();
        this.refreshTimer = window.setTimeout(this.refreshState, this.POLL_INTERVAL_MS);
    };

    /**
     * Presenta el mensaje correspondiente al estado de la operación.
     */
    showMessage = (text, clearContent = true) => {
        this.message.textContent = text || "";
        if (clearContent) {
            this.content.replaceChildren();
        }
    };

    /**
     * Añade la acción de consultar nuevamente el estado, sin recrear la operación.
     */
    addRefreshButton = () => {
        const button = this.createElement("button", "Actualizar estado", "secondary-button");
        button.type = "button";
        button.addEventListener("click", () => {
            if (this.sendingVerification || this.refreshing) return;
            button.disabled = true;
            this.progress.update({
                activeStep: this.progress.activeStep,
                title: "Consultando el estado de la cuenta",
                state: "loading",
            });
            this.refreshState();
        });
        this.content.append(button);
    };

    /**
     * Prepara la descripción visible de la cuenta y su estado.
     */
    accountDescription = (account) => {
        const card = this.createElement("article", null, "card");
        card.append(
            this.createElement(
                "h2",
                account.beneficiaryName || account.customerName || "Titular no disponible",
            ),
            this.createElement("p", `CLABE ${this.maskedClabe(account.clabe)}`, "help"),
            this.createElement("p", sessionBankName(account.bankName) || "Banco no informado", "help"),
            this.createElement(
                "p",
                accountStatus(account.verificationStatus),
                "help",
            ),
        );
        if (account.rfc) {
            card.append(this.createElement("p", `RFC: ${account.rfc}`, "help"));
        }
        if (["calculated", "customer_confirmed_unverified"].includes(account.rfcSource)) {
            card.append(
                this.createElement(
                    "p",
                    account.rfcSource === "customer_confirmed_unverified"
                        ? "RFC calculado y confirmado por el cliente. Sin coincidencia fiscal externa ni validación ante el SAT."
                        : "RFC calculado; no equivale a una validación ante el SAT.",
                    "help",
                ),
            );
        }
        if (account.requiresIdentityConfirmation) {
            card.append(
                this.createElement(
                    "p",
                    "Esta cuenta requiere confirmación de identidad. Esta pantalla no autoriza retiros ni permite confirmar el RFC. Completa ese proceso por el canal habilitado por Perfect Flow.",
                    "help",
                ),
            );
        } else if (account.eligibilityCode && account.eligibilityCode !== "AUTHORIZED") {
            card.append(
                this.createElement("p", accountIssue(account), "help"),
            );
        } else if (account.canWithdraw === true) {
            card.append(
                this.createElement(
                    "p",
                    "Cuenta elegible según la evaluación actual. Un retiro requiere su propia sesión y reevaluación.",
                    "verified-label",
                ),
            );
        } else {
            card.append(
                this.createElement(
                    "p",
                    "Cuenta registrada, pero no autorizada para retirar.",
                    "help",
                ),
            );
        }
        return card;
    };

    /**
     * Añade a la vista el mensaje de una operación todavía pendiente.
     */
    appendPending = (items) => {
        for (const verification of items || []) {
            const row = this.createElement("div", null, "pending");
            row.append(
                this.createElement(
                    "span",
                    `Verificación en proceso · CLABE ${this.maskedClabe(verification.clabe)}`,
                ),
            );
            this.content.append(row);
        }
    };

    /**
     * Presenta el formulario de CLABE y conecta su envío con la validación existente.
     */
    showClabeForm = ({ allowBack = false, notice = "", inline = false } = {}) => {
        if (!inline) {
            this.clearTimer();
            this.showMessage(notice || "Ingresa la CLABE que deseas verificar.");
        } else {
            this.content.append(this.createElement("h2", "Verificar otra cuenta bancaria"));
            this.content.append(
                this.createElement("p", notice || "Ingresa la CLABE que deseas verificar.", "help"),
            );
        }
        const form = this.createElement("form", null, "field");
        const label = this.createElement("label", "CLABE interbancaria (18 dígitos)");
        label.htmlFor = "verification-clabe";
        const input = this.createElement("input");
        input.id = "verification-clabe";
        input.name = "clabe";
        input.type = "text";
        input.inputMode = "numeric";
        input.autocomplete = "off";
        input.maxLength = 18;
        input.required = true;
        input.pattern = "[0-9]{18}";
        input.placeholder = "18 dígitos";
        const button = this.createElement("button", "Iniciar verificación bancaria");
        button.type = "submit";
        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            const clabe = input.value.trim();
            if (!/^\d{18}$/.test(clabe)) {
                this.message.textContent = "La CLABE debe contener exactamente 18 números.";
                return;
            }
            if (this.sendingVerification || this.refreshing) {
                return;
            }
            this.clearTimer();
            this.sendingVerification = true;
            this.submittedClabe = clabe;
            form.inert = true;
            button.disabled = true;
            this.progress.update({
                activeStep: 1,
                title: "Enviando tu cuenta a verificación",
                state: "loading",
            });

            // Consulta el estado antes de permitir otro envío.
            const result = await this.verifyClabe(clabe);
            if (this.ended) return;
            this.progress.update({
                activeStep: 1,
                title: "Consultando el estado de la verificación",
                state: "loading",
            });
            const latest = await this.getState();
            this.sendingVerification = false;
            if (this.ended) return;
            if (result.ok) {
                this.render(latest);
                return;
            }
            // Una respuesta fallida no convierte automáticamente una cuenta histórica en un resultado nuevo.
            const stillPending = latest.ok && (latest.scenario === "verification_pending" ||
                latest.pendingVerifications?.some(account => account.clabe === clabe));
            if (latest.status !== "verified" && !stillPending) this.submittedClabe = null;
            if (latest.ok && ["verification_pending", "accounts"].includes(latest.scenario)) {
                this.render(latest);
                return;
            }
            this.progress.update({ activeStep: 1, title: "Consulta el estado antes de reintentar", state: "error" });
            this.message.textContent = result.message;
            this.renderAttempts(latest);
            form.inert = false;
            this.addRefreshButton();
        });
        form.append(label, input, button);
        this.content.append(form);
        if (allowBack) {
            this.addRefreshButton();
        }
    };

    /**
     * Construye la lista de cuentas que devuelve el servidor.
     */
    renderAccounts = (data) => {
        this.showMessage(data.message);
        const accounts = data.accounts || [];
        if (accounts.length) {
            this.content.append(this.createElement("h2", "Cuentas bancarias registradas"));
            const detail = this.createElement("div", null, "card");

            /**
             * Muestra los datos de la cuenta seleccionada en la interfaz.
             */
            const showSelected = (account) => {
                detail.replaceChildren();
                if (!account) {
                    return;
                }
                detail.append(
                    this.createElement(
                        "p",
                        account.beneficiaryName || account.customerName || "Titular no disponible",
                    ),
                );
                detail.append(
                    this.createElement("p", `CLABE ${this.maskedClabe(account.clabe)}`, "help"),
                );
                detail.append(
                    this.createElement(
                        "p",
                        accountStatus(account.verificationStatus),
                        "help",
                    ),
                );
                if (account.rfcSource === "customer_confirmed_unverified") {
                    detail.append(
                        this.createElement(
                            "p",
                            "RFC calculado y confirmado por el cliente. Sin coincidencia fiscal externa ni validación ante el SAT.",
                            "help",
                        ),
                    );
                } else if (account.rfcSource === "calculated") {
                    detail.append(
                        this.createElement(
                            "p",
                            "RFC calculado: falta confirmación; no está verificado ante el SAT.",
                            "help",
                        ),
                    );
                }
                if (account.requiresIdentityConfirmation) {
                    detail.append(
                        this.createElement(
                            "p",
                        "La identidad requiere una revisión adicional.",
                            "help",
                        ),
                    );
                }
            };
            const selector = new BankAccountSelect(accounts, showSelected);
            this.content.append(selector.render(), detail);
            showSelected(selector.selected());
        }
        this.appendPending(data.pendingVerifications);
        // Permitir otra cuenta sin cerrar y reabrir la sesión.
        if (!(data.pendingVerifications || []).length) {
            this.showClabeForm({
                inline: true,
                notice: "Ingresa otra CLABE si necesitas validarla.",
            });
        } else {
            this.scheduleRefresh();
        }
    };

    /**
     * Presenta el estado pendiente y las acciones permitidas de seguimiento.
     */
    renderPending = (data) => {
        this.showMessage(data.message || "La verificación está en proceso.");
        this.appendPending(data.pendingVerifications);
        this.addRefreshButton();
        this.scheduleRefresh();
    };

    /** Presenta el resultado nuevo sin repetir el nombre, la CLABE ni el RFC en el cierre. */
    renderVerified = (data = {}) => {
        this.showMessage("");
        this.progress.update({ activeStep: 2, title: data.simulation ? "Validación de prueba finalizada" : "Verificación bancaria finalizada", state: "complete" });
        this.completion.render(this.content, {
            title: data.simulation ? "Resultado de la prueba registrado" : "Datos enviados correctamente",
            message: data.simulation ? data.message : "El resultado se registró en Perfect Flow. Un retiro requiere su propia sesión. Puedes cerrar esta ventana.",
        });
        this.completion.notifyParent();
    };

    renderLinkedValidation = (data, timedOut) => {
        const pending = ["pending", "initiating"].includes(data.status);
        const passed = data.status === "verified" && data.ok === true && data.success === true && data.reconciliationRequired !== true;
        if (passed) return this.renderVerified(data);
        const resultTitle = timedOut ? bankTimeoutTitle : "Resultado de la verificación";
        this.progress.update({
            activeStep: pending ? 1 : 2,
            title: data.simulation ? "Validación de prueba" : pending ? "Verificación bancaria en proceso" : resultTitle,
            state: pending || data.status === "review" ? "waiting" : "error",
        });
        this.showMessage(data.message);
        this.addRefreshButton();
        if (pending) this.scheduleRefresh();
    };

    /**
     * Monta o actualiza los elementos del componente con los datos recibidos.
     */
    render = (data) => {
        if (this.ended) return;
        this.clearTimer();
        this.renderAttempts(data);
        const timedOut = data.status === "error" && isBankValidationTimeout(data.errorCode || data.code, data.errorCategory);
        switch (data.scenario) {
            case "linked_validation":
                return this.renderLinkedValidation(data, timedOut);
            case "request_clabe":
                this.progress.update({ activeStep: 1, title: "Agrega tu cuenta bancaria" });
                return this.showClabeForm({ notice: data.message });
            case "accounts": {
                const verified = this.submittedClabe && data.ok === true && data.success === true &&
                    (!data.status || data.status === "verified") && data.reconciliationRequired !== true &&
                    !data.pendingVerifications?.some(account => account.clabe === this.submittedClabe) &&
                    data.accounts?.some(account => account.clabe === this.submittedClabe && account.verificationStatus === "verified");
                if (timedOut) {
                    this.progress.update({ activeStep: 2, title: bankTimeoutTitle, state: "error" });
                } else if (verified) {
                    return this.renderVerified(data);
                } else if (data.pendingVerifications?.length > 0) {
                    this.progress.update({ activeStep: 1, title: "Verificación bancaria en proceso", state: "waiting" });
                } else {
                    this.progress.update({ activeStep: 1, title: "Consulta o agrega una cuenta" });
                }
                return this.renderAccounts(data);
            }
            case "verification_pending":
                this.progress.update({
                    activeStep: 1,
                    title: "Verificación bancaria en proceso",
                    detail: "La pantalla se actualizará al consultar el estado.",
                    state: "waiting",
                });
                return this.renderPending(data);
            case "customer_service":
                this.progress.update({
                    activeStep: data.status === "review" ? 2 : 1,
                    title: "Tu cuenta requiere atención",
                    state: "waiting",
                });
                this.showMessage(data.message);
                return;
            case "rejected":
                this.progress.update({ activeStep: 2, title: "La cuenta no pudo verificarse", state: "error" });
                this.showMessage(data.message);
                return;
            case "expired":
                this.progress.update({ activeStep: this.progress.activeStep, title: "La sesión ya no está disponible", state: "error" });
                this.showMessage(data.message);
                return;
            default:
                this.progress.update({
                    activeStep: timedOut ? 2 : this.progress.activeStep,
                    title: timedOut ? bankTimeoutTitle : "Consulta el estado de tu verificación",
                    state: "error",
                });
                this.showMessage(data.message || "No fue posible consultar la sesión.");
                this.addRefreshButton();
        }
    };

    renderAttempts = (data) => {
        if (!Number.isInteger(data.bankAttempts)) return;
        let attempts = document.querySelector("#bankAttempts");
        if (!attempts) {
            attempts = this.createElement("p");
            attempts.id = "bankAttempts";
            this.message.after(attempts);
        }
        attempts.textContent = `Comprobaciones de este usuario en los últimos 30 minutos: ${data.bankAttempts} de ${data.maximumAttempts}. Los errores de formato o configuración no consumen intentos.`;
    };

    /**
     * Consulta el estado actual y actualiza la interfaz del portal.
     */
    refreshState = async () => {
        if (this.ended || this.sendingVerification || this.refreshing) return;
        this.clearTimer();
        this.refreshing = true;
        try {
            this.render(await this.getState());
        } finally {
            this.refreshing = false;
        }
    };

    /** Cierra el portal y detiene la consulta sin alterar la verificación bancaria. */
    closeSession = () => {
        if (this.ended) return;
        this.ended = true;
        this.clearTimer();
        if (this.sessionId) {
            void this.send(this.API_BASE + "/close", { method: "POST", keepalive: true }).catch(() => {});
        }
    };

    /** Monta los controles y solicita el estado inicial. */
    start() {
        if (this.started) return;
        this.started = true;
        const cashierNavigation = new URLSearchParams(window.location.search).get("from") === "cashier";
        if (cashierNavigation && document.referrer && window.parent === window && window.history.length > 1) {
            const back = document.querySelector("#returnToCashier");
            back.hidden = false;
            back.addEventListener("click", () => {
                if (this.ended) return;
                back.disabled = true;
                this.closeSession();
                document.querySelector(".portal")?.classList.add("is-closing");
                const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
                window.setTimeout(() => window.history.back(), reducedMotion ? 0 : 1500);
            });
            window.addEventListener("pageshow", (event) => {
                if (event.persisted) window.location.reload();
            });
        }
        window.addEventListener("pagehide", this.closeSession, { once: true });
        this.progress.render(document.querySelector("#sessionProgress"));
        this.progress.update({ activeStep: 0, title: "Abriendo la sesión bancaria", state: "loading" });
        this.showMessage("Consultando tu sesión...");
        if (!this.sessionId) {
            this.progress.update({ activeStep: 0, title: "La sesión no está disponible", state: "error" });
            this.showMessage("No pudimos identificar la sesión. Abre una nueva desde el comercio.");
            return;
        }
        this.refreshState();
    }
}
