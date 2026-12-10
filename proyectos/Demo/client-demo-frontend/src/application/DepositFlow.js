import { describeProviderMessage, describeUnstartedBankValidation } from "../utils/describeProviderMessage.js";
import { bindCashierSubmit } from "../components/CashierForm.js";
import { Popup } from "../components/Popup.js";
import SessionProgress from "../components/SessionProgress.js";

const pendingBankStatuses = new Set(["pending", "initiating", "processing", "in_progress", "under_review"]);
const bankValidationWaitMs = 5 * 60_000;
/**
 * Presenta depósitos, sus referencias y el seguimiento de validate sin convertir un timeout en otro POST.
 * @param {Object} options URL del backend y acciones explícitas del flujo.
 */
export default class DepositFlow {
    constructor({ setOperationText, CLIENT_API_URL, showAlert, api, getScenario, onResult, onVerification, onWithdrawal }) {
        this.setOperationText = setOperationText;
        this.CLIENT_API_URL = CLIENT_API_URL;
        this.showAlert = showAlert;
        this.api = api;
        this.getScenario = getScenario;
        this.onResult = onResult;
        this.onVerification = onVerification;
        this.onWithdrawal = onWithdrawal;
        // El seguimiento consulta el estado de la validación original, nunca crea otra.
        // La referencia y la evidencia del depósito se conservan durante cada actualización.
        this.depositStatusPoll = null;
        this.depositStatusGeneration = 0;
        this.retryRequestBody = null;
        this.retryDeposit = null;
        this.FINAL_BANK_STATUSES = new Set([
            "verified",
            "rejected",
            "review",
            "error",
            "cancelled",
            "canceled",
            "expired",
        ]);
    }
    /** Presenta el avance sin iniciar solicitudes adicionales. */
    openProgress = () => {
        this.clearProgress();
        const popup = new Popup({ eyebrow: "PERFECTFLOW · SEGUIMIENTO", title: "Procesando tu operación", subtitle: "Los avances reflejan las respuestas recibidas." });
        popup.modal.classList.add("deposit-progress");
        const panel = document.createElement("div");
        const progress = new SessionProgress({
            heading: "Seguimiento del depósito",
            steps: ["Registro del depósito", "Revisión de los datos bancarios", "Resultado de PerfectFlow"],
        });
        progress.render(panel);
        const recorded = document.createElement("section");
        recorded.className = "session-complete";
        recorded.hidden = true;
        recorded.setAttribute("role", "status");
        const mark = document.createElement("span");
        mark.className = "session-complete__mark";
        mark.textContent = "✓";
        mark.setAttribute("aria-hidden", "true");
        const title = document.createElement("strong");
        title.className = "session-complete__title";
        title.textContent = "El depósito se registró correctamente.";
        const detail = document.createElement("p");
        detail.className = "session-complete__message";
        recorded.append(mark, title, detail);
        panel.append(recorded);
        const close = document.createElement("button");
        close.type = "button";
        close.className = "deposit-progress__close";
        close.textContent = "Ocultar seguimiento";
        close.addEventListener("click", () => popup.close());
        // El reintento es una acción explícita del cliente; no reenvía el depósito.
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "deposit-progress__retry";
        retry.textContent = "Intentar validar nuevamente";
        retry.hidden = true;
        retry.addEventListener("click", this.retryAccountValidation);
        const verify = document.createElement("button");
        verify.type = "button";
        verify.className = "button button--secondary";
        verify.textContent = "Ver validación en una sesión";
        verify.hidden = true;
        verify.onclick = () => {
            const trackingCode = this.progressParts?.trackingCode;
            if (!trackingCode || this.depositInFlight) return;
            popup.close();
            this.onVerification?.(trackingCode);
        };
        const withdraw = document.createElement("button");
        withdraw.type = "button";
        withdraw.className = "button button--primary";
        withdraw.textContent = "Continuar al retiro";
        withdraw.hidden = true;
        withdraw.onclick = () => {
            if (withdraw.hidden || this.depositInFlight || this.progressPopup !== popup) return;
            popup.close();
            this.onWithdrawal?.();
        };
        popup.setBody([panel]).setFooter([withdraw, verify, retry, close]).open();
        this.progressPopup = popup;
        this.progressParts = { progress, recorded, detail, retry, verify, withdraw };
        this.updateProgress("sending", "Solicitando el registro al backend del comercio.");
    };
    clearProgress() {
        window.clearTimeout(this.progressCloseTimer);
        this.progressCloseTimer = null;
        this.progressPopup?.close();
        this.progressPopup = null;
        this.progressParts = null;
        this.followupButton?.remove();
        this.followupButton = null;
        this.receiptPresented = false;
    }

    /** Conserva un acceso al mismo seguimiento después de cerrar el recibo. */
    showDepositReceipt(message) {
        if (!this.progressParts) return;
        const { progress, recorded, detail } = this.progressParts;
        progress.setBusy(false);
        if (progress.element) progress.element.hidden = true;
        recorded.hidden = false;
        detail.textContent = message;
        if (this.receiptPresented) return;
        this.receiptPresented = true;
        const notice = document.getElementById("operationNotice");
        if (notice) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "button button--secondary";
            button.textContent = "Ver seguimiento del depósito";
            button.onclick = () => {
                if (this.depositInFlight || this.progressPopup?.overlay.isConnected) return;
                window.clearTimeout(this.progressCloseTimer);
                this.progressCloseTimer = null;
                this.progressPopup?.open();
            };
            notice.after(button);
            this.followupButton = button;
        }
        const popup = this.progressPopup;
        this.progressCloseTimer = window.setTimeout(() => {
            this.progressCloseTimer = null;
            if (this.progressPopup === popup) popup?.closeSlow();
        }, 3000);
    }

    /** Actualiza el estado con datos observados, nunca con resultados supuestos. */
    updateProgress = (phase, message, recorded = false) => {
        if (!this.progressParts) return;
        const { progress } = this.progressParts;
        if (this.receiptPresented) {
            this.progressParts.detail.textContent = describeProviderMessage(message);
            return;
        }
        if (!this.progressPopup?.overlay.isConnected) return;
        const waiting = phase === "sending" || phase === "pending";
        const current = phase === "complete" ? 3 : phase === "pending" || recorded ? 1 : 0;
        progress.update(current, describeProviderMessage(message) || "Consulta el estado de la operación.", { showCurrent: waiting });
        progress.setBusy(waiting);
    };
    /** Distingue un depósito registrado de una validación terminada. */
    showProgressResult = (result, failed = false) => {
        const validation = result?.validation || result;
        const status = this.getValidationStatus(result);
        const message = describeUnstartedBankValidation(result) ||
            validation?.errorMessage || validation?.message || result?.message || "Consulta el resultado en el laboratorio.";
        const recorded = result?.deposit?.status === "recorded" || result?.deposit?.alreadyRegistered === true;
        const prefix = recorded ? "El depósito se registró correctamente. " : "";
        const errorCode = validation?.errorCode || result?.errorCode || validation?.code || result?.code;
        const errorCategory = validation?.errorCategory || result?.errorCategory;
        const errorTerminal = status === "error" ||
            errorCategory === "time_out" ||
            ["BANK_VALIDATION_TIMEOUT_5M", "BANK_VALIDATION_TIMEOUT_10M", "PROVIDER_ERROR"].includes(errorCode);
        if (recorded) {
            const bankStatus = status === "review" && !failed && !errorTerminal && !validation?.reconciliationRequired && !result?.reconciliationRequired ? "Cuenta en revisión. " :
                pendingBankStatuses.has(status) ? "Validación bancaria pendiente. " :
                errorTerminal || failed || validation?.reconciliationRequired || result?.reconciliationRequired ? "Estado bancario por revisar. " :
                "Resultado bancario: ";
            this.showDepositReceipt(bankStatus + describeProviderMessage(message));
        } else if (pendingBankStatuses.has(status)) {
            this.updateProgress("pending", message + " Se consulta el mismo intento, sin reenviarlo.");
        } else if (errorTerminal || failed) {
            this.updateProgress("failed", prefix + message, Boolean(prefix));
        } else if (validation?.reconciliationRequired || result?.reconciliationRequired) {
            this.updateProgress("uncertain", prefix + message + " Se conserva el intento para conciliación.", Boolean(prefix));
        } else {
            this.updateProgress("complete", prefix + message);
        }
        // Solamente la API habilita el reintento; nunca se deduce de un HTTP 502.
        if (this.progressParts?.verify) {
            this.progressParts.trackingCode = validation?.trackingCode || result?.trackingCode;
            this.progressParts.verify.hidden = !this.onVerification || !this.progressParts.trackingCode;
        }
        if (this.progressParts?.withdraw) {
            const review = status === "review" && validation?.success === true && validation?.canWithdraw === false &&
                (validation?.code === "ACCOUNT_IDENTITY_REVIEW" || validation?.bankEvidenceConfirmed === true) && validation?.simulation !== true;
            this.progressParts.withdraw.textContent = review ? "Continuar a revisión del retiro" : "Continuar al retiro";
            this.progressParts.withdraw.hidden = !this.onWithdrawal || !recorded || (status !== "verified" && !review) ||
                failed || errorTerminal || Boolean(validation?.reconciliationRequired || result?.reconciliationRequired) ||
                ["validation_reconciliation_required", "validation_uncertain", "validation_error"].includes(result?.operationStage);
        }
        if (this.progressParts?.retry) {
            this.progressParts.retry.hidden = !(validation?.retryAllowed === true &&
                errorTerminal && this.retryRequestBody?.confirmedData === false &&
                this.retryDeposit);
        }
    };
    /** Guarda el body original para revalidar sin registrar un nuevo depósito. */
    rememberRetryContext = result => {
        if (result?.perfectFlowRequest?.confirmedData === false &&
            result?.perfectFlowRequest?.transactionId && result?.deposit?.status === "recorded") {
            if (this.retryRequestBody?.transactionId !== result.perfectFlowRequest.transactionId) {
                this.retryScenarioHeaders = this.api.demoHeaders?.();
            }
            this.retryRequestBody = { ...result.perfectFlowRequest };
            this.retryDeposit = result.deposit;
        }
    };
    /** Genera una intención NUEVA solo tras el clic explícito; conserva el depósito. */
    retryAccountValidation = async () => {
        if (this.depositInFlight || !this.retryRequestBody || !this.retryDeposit) return;
        this.depositInFlight = true;
        const button = this.progressParts?.retry;
        if (button) { button.hidden = true; button.disabled = true; }
        this.stopDepositValidationWatch();
        this.updateProgress("sending", "Creando otro intento de validación sobre el mismo depósito. No se registrará otro depósito.");
        const retryRequestId = globalThis.crypto?.randomUUID?.() ||
            `retry_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        try {
            const validation = await this.api.retryBankValidation(this.retryRequestBody, retryRequestId, this.retryScenarioHeaders);
            const result = { validation, deposit: this.retryDeposit,
                perfectFlowRequest: this.retryRequestBody, message: validation.message };
            this.rememberRetryContext(result);
            this.renderDepositActivity(result);
            this.showProgressResult(result);
            this.watchDepositValidation(result);
        } catch (error) {
            const validation = error.result || { status: "error", message: error.message };
            const result = { validation, deposit: this.retryDeposit,
                perfectFlowRequest: this.retryRequestBody, message: validation.message || error.message };
            this.rememberRetryContext(result);
            this.renderDepositActivity(result, { failed: true });
            this.showProgressResult(result, !pendingBankStatuses.has(this.getValidationStatus(result)));
            this.watchDepositValidation(result);
        } finally {
            this.depositInFlight = false;
            if (button) button.disabled = false;
        }
    };
    /** Refleja cada etapa sin deducir aprobaciones que la API no confirmó. */
    renderDepositActivity = (result, { processing = false, failed = false } = {}) => {
        if (processing) {
            this.setOperationText("operationNotice", "Registrando tu depósito…");
            return;
        }
        if (result) this.onResult?.(result);
        const deposit = result?.deposit;
        let prefix = "";
        if (deposit?.status === "recorded" || deposit?.alreadyRegistered) {
            prefix = "El depósito se registró correctamente. ";
        }
        const fallback = failed
            ? "Consulta el resultado antes de repetir."
            : "Operación actualizada.";
        const message = describeUnstartedBankValidation(result) ||
            result?.validation?.errorMessage || result?.errorMessage ||
            result?.validation?.message || result?.message || fallback;
        this.setOperationText("operationNotice", prefix + message);
    };
    /**
     * Detiene el seguimiento de lectura de la validación anterior.
     */
    stopDepositValidationWatch = () => {
        this.depositStatusGeneration += 1;
        if (this.depositStatusPoll !== null) {
            window.clearTimeout(this.depositStatusPoll);
        }
        this.depositStatusPoll = null;
    };
    /**
     * Extrae el estado de la respuesta de validación para su presentación.
     */
    getValidationStatus = (result) => {
        return String(result?.validation?.status || result?.status || "")
            .trim()
            .toLowerCase();
    };
    /**
     * Consulta la validación existente y actualiza el depósito sin repetir el POST bancario.
     */
    watchDepositValidation = (result) => {
        this.stopDepositValidationWatch();
        const trackingCode = result?.validation?.trackingCode || result?.trackingCode;
        const statusInicial = this.getValidationStatus(result);
        if (!pendingBankStatuses.has(statusInicial)) {
            return;
        }
        const recorded = result?.deposit?.status === "recorded" || result?.deposit?.alreadyRegistered === true;
        const noticePrefix = recorded ? "El depósito se registró correctamente. " : "";
        if (!trackingCode) {
            const notice = "La validación permanece pendiente, pero Perfect Flow no devolvió un trackingCode para consultarla. Conserva la referencia del depósito y revisa su conciliación.";
            this.setOperationText("operationNotice", noticePrefix + notice);
            this.updateProgress("uncertain", notice, recorded);
            return;
        }
        const generation = this.depositStatusGeneration;
        const reportedStart = Date.parse(result?.validation?.validationStartedAt ||
            result?.validationStartedAt || "");
        const startedAt = Number.isFinite(reportedStart) && reportedStart <= Date.now() &&
            reportedStart > Date.now() - 24 * 60 * 60_000 ? reportedStart : Date.now();
        let errors = 0;
        let latest = result;
        /**
         * Consulta el estado de la operación existente y programa el seguimiento que corresponde al resultado.
         */
        const query = async () => {
            if (generation !== this.depositStatusGeneration) {
                return;
            }
            const clientLimitReached = Date.now() - startedAt >= bankValidationWaitMs;
            if (clientLimitReached) {
                // El límite visual termina la espera; la API decide si el timeout quedó confirmado.
                const notice = "Finalizaron los cinco minutos de espera. Consultando el estado final de la misma validación.";
                this.setOperationText("operationNotice", noticePrefix + notice);
                this.updateProgress("uncertain", notice, recorded);
            }
            let finished = clientLimitReached;
            let definitiveNotice;
            const controller = new AbortController();
            const queryTimeout = window.setTimeout(() => controller.abort(), 12000);
            try {
                const response = await (this.api?.request || fetch)(
                    `${this.CLIENT_API_URL}/client-api/accounts/validation/${encodeURIComponent(trackingCode)}`,
                    {
                        cache: "no-store",
                        headers: this.api?.demoHeaders?.(),
                        signal: controller.signal,
                    },
                );
                const body = await response.json();
                if (!body || typeof body !== "object" || body instanceof Array) {
                    throw new Error("Respuesta de seguimiento no válida");
                }
                if (!response.ok) {
                    if ([401, 403, 404, 409, 410].includes(response.status)) {
                        finished = true;
                        definitiveNotice = body.message || "PerfectFlow rechazó la consulta de seguimiento.";
                    }
                    throw new Error(body.message || `HTTP ${response.status}`);
                }
                if (generation !== this.depositStatusGeneration) {
                    return;
                }
                errors = 0;
                const validation = body.validation || body;
                const currentStatus = this.getValidationStatus(body);
                latest = {
                    ...latest,
                    success: body.success ?? latest.success,
                    status: currentStatus || latest.status,
                    message: body.message || latest.message,
                    validation: {
                        ...latest.validation,
                        ...validation,
                        status: currentStatus || latest.validation?.status,
                    },
                    operationStage: "validation_responded",
                };
                this.renderDepositActivity(latest);
                this.showProgressResult(latest);
                finished = clientLimitReached || this.FINAL_BANK_STATUSES.has(currentStatus);
                if (clientLimitReached && !this.FINAL_BANK_STATUSES.has(currentStatus)) {
                    const notice = "La espera de cinco minutos terminó. PerfectFlow aún no confirma el resultado. Conserva la referencia para consultar la misma validación.";
                    this.setOperationText("operationNotice", noticePrefix + notice);
                    this.updateProgress("uncertain", notice, recorded);
                }
            } catch {
                if (generation !== this.depositStatusGeneration) {
                    return;
                }
                errors += 1;
                const notice = definitiveNotice || (finished
                    ? "No pudimos confirmar el resultado de la validación. Conserva la referencia del depósito para consultar el mismo intento."
                    : "No se pudo consultar el estado. Volveremos a consultar sin repetir el depósito.");
                this.setOperationText("operationNotice", noticePrefix + notice);
                this.updateProgress(finished ? "uncertain" : "pending", notice, recorded);
            } finally {
                window.clearTimeout(queryTimeout);
                if (generation === this.depositStatusGeneration && finished) this.depositStatusPoll = null;
                if (generation === this.depositStatusGeneration && !finished) {
                    // Los errores temporales no abandonan una operación bancaria pendiente.
                    const remaining = bankValidationWaitMs - (Date.now() - startedAt);
                    const delay = Math.min(5000 * Math.max(1, errors), 30000, Math.max(0, remaining));
                    this.depositStatusPoll = window.setTimeout(query, delay);
                }
            }
        };
        // No esperar cinco segundos para la primera consulta de estado.
        this.depositStatusPoll = window.setTimeout(query, 0);
    };
    /**
     * Envía los datos de demostración al flujo de depósito del backend.
     */
    simulateProviderDeposit = async ({ confirmedData, amount, parentPopup, button }) => {
        if (!Number.isFinite(amount) || amount < 0.01) {
            this.showAlert(
                "Monto inválido",
                "Ingresa un monto de depósito mayor o igual a 0.01.",
                "warning",
            );
            return;
        }
        if (button.disabled || this.depositInFlight) {
            return;
        }
        this.depositInFlight = true;
        this.stopDepositValidationWatch();
        this.retryRequestBody = null;
        this.retryDeposit = null;
        button.disabled = true;
        button.textContent = "Procesando depósito...";
        this.renderDepositActivity(null, {
            processing: true,
        });
        parentPopup.close();
        this.openProgress();
        try {
            const result = await this.api.simulateDeposit({
                amount,
                confirmedData,
            });
            this.rememberRetryContext(result);
            this.renderDepositActivity(result);
            this.showProgressResult(result);
            this.watchDepositValidation(result);
        } catch (error) {
            console.error("DEMO_DEPOSIT_ERROR", error.message);
            const result = error.result || {
                message: error.message,
                code: "UPSTREAM_UNAVAILABLE",
            };
            this.rememberRetryContext(result);
            this.renderDepositActivity(result, { failed: true });
            this.showProgressResult(result, !pendingBankStatuses.has(this.getValidationStatus(result)));
            this.watchDepositValidation(result);
        } finally {
            this.depositInFlight = false;
            button.disabled = false;
        }
    };
    // ========================================================
    // DEPÓSITOS
    // ========================================================
    /**
     * Construye y abre el formulario de depósito con sus acciones y resultados existentes.
     */
    openDepositInfo = (sharedPopup) => {
        if (this.depositInFlight) {
            if (sharedPopup) sharedPopup.body.textContent = "Procesando tu depósito…";
            return;
        }
        const popup =
            sharedPopup ||
            new Popup({
                eyebrow: "CAJERO",
                title: "Realiza un depósito",
            });
        const template = document.getElementById("cashierDepositForm");
        const form = template.content.firstElementChild.cloneNode(true);
        const amountInput = form.elements.namedItem("amount");
        const scenario = this.getScenario?.();
        const note = document.createElement("p");
        note.className = "cashier-scenario";
        note.dataset.confirmed = String(scenario?.confirmedData === true);
        note.textContent = scenario?.confirmedData
            ? "El procesador confirma que los datos bancarios son auténticos."
            : "PerfectFlow consultará la cuenta porque el procesador no confirma sus datos.";
        form.querySelector("button[type=submit]").before(note);
        const submit = form.querySelector("button[type=submit]");
        popup.setBody([form]);
        if (!sharedPopup) popup.open();
        bindCashierSubmit(form, amountInput, submit, (button) => this.simulateProviderDeposit({
            amount: Number(amountInput.value),
            confirmedData: scenario?.confirmedData === true,
            parentPopup: popup,
            button,
        }));
    };
}
