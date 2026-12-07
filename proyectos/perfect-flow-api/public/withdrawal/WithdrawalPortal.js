import { mergeFields } from "../shared/recordFields.js";
import { sessionBankName, sessionMessage } from "../shared/sessionMessage.js";
import { accountIssue, accountStatus } from "../shared/accountMessages.js";
import { SessionProgress } from "../shared/SessionProgress.js";
import WithdrawalPldFlow from "./WithdrawalPldFlow.js";
import WithdrawalIdentityCheckFlow from "./WithdrawalIdentityCheckFlow.js";
import SessionCompletion from "../shared/SessionCompletion.js";

/** WithdrawalPortal: conserva el estado de esta pantalla y vincula sus eventos una sola vez. */
export default class WithdrawalPortal {
    // PERFECT FLOW
    // Portal de retiro.
    content = document.querySelector("#content");
    message = document.querySelector("#message");
    pendingWithdrawalReview = document.querySelector("#pendingWithdrawalReview");
    reviewButton = document.querySelector("#checkWithdrawalReview");
    constructor({ sessionId = window.location.pathname.split("/").pop(), request = (...args) => fetch(...args) } = {}) {
        this.sessionId = sessionId;
        this.send = request;
    }
    refreshTimer = null;
    refreshVersion = 0;
    progress = new SessionProgress(["Abrir sesión", "Confirmar cuenta", "Resultado de la solicitud"]);
    completion = new SessionCompletion();

    /**
     * Realiza la solicitud HTTP y procesa su respuesta con el contrato existente.
     */
    request = async (path, options = {}) => {
        try {
            const response = await this.send(path, Object.assign({ signal: AbortSignal.timeout(20000) }, options));
            let data = {};
            try {
                data = await response.json();
            } catch (error) {
                data = {};
            }
            data.message = sessionMessage(data.message);
            if (!data.message) {
                data.message = "No fue posible completar la solicitud.";
            }
            return data;
        } catch (error) {
            return {
                scenario: "server_error",
                message: "No fue posible completar la solicitud.",
            };
        }
    };

    /**
     * Consulta el estado actual de la sesión por el endpoint existente.
     */
    getState = () => {
        return this.request(`/withdrawal-api/${this.sessionId}/state`);
    };

    /**
     * Envía la cuenta capturada al flujo de verificación del portal.
     */
    verifyClabe = (clabe) => {
        return this.request(`/withdrawal-api/${this.sessionId}/verify-clabe`, {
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
     * Envía la selección de cuenta al servidor para que determine su elegibilidad.
     */
    selectAccount = (clabe) => {
        return this.request(`/withdrawal-api/${this.sessionId}/select-account`, {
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
     * Envía la confirmación de identidad por el endpoint existente.
     */
    confirmIdentity = (clabe, fields) => {
        return this.request(`/withdrawal-api/${this.sessionId}/confirm-identity`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
            },
            body: JSON.stringify(
                mergeFields([
                    {
                        clabe,
                    },
                    fields,
                ]),
            ),
        });
    };

    // El RFC calculado es una propuesta, no evidencia fiscal externa.
    // Solicitamos aceptación expresa únicamente cuando KYC y el procesador
    // de pagos no proporcionaron un RFC confiable.
    /**
     * Construye el formulario de confirmación de datos de identidad.
     */
    renderIdentityForm = (account, errorMessage = "") => {
        this.cancelRefresh();
        this.progress.update({ activeStep: 1, title: "Confirma tu identidad" });
        this.content.replaceChildren();
        this.message.textContent =
            errorMessage ||
            "Para continuar, revisa el RFC calculado con tus datos y confirma si te pertenece.";
        const form = document.createElement("form");
        form.className = "identity-form";
        const heading = document.createElement("h2");
        heading.textContent = "Confirma tu RFC";
        form.append(heading);
        const description = document.createElement("p");
        description.className = "help";
        description.textContent =
            "Este RFC es un cálculo con tus datos de identidad; no equivale a una validación ante el SAT.";
        form.append(description);
        const label = document.createElement("label");
        label.htmlFor = "calculatedRfc";
        label.textContent = "RFC calculado";
        const input = document.createElement("input");
        input.id = "calculatedRfc";
        input.name = "rfc";
        input.value = account.rfc || "";
        input.readOnly = true;
        input.required = true;
        label.append(input);
        form.append(label);
        const acceptLabel = document.createElement("label");
        acceptLabel.className = "rfc-confirmation";
        const check = document.createElement("input");
        check.type = "checkbox";
        check.required = true;
        const confirmationText = document.createElement("span");
        confirmationText.textContent = "Sí, confirmo que este RFC me pertenece.";
        acceptLabel.append(check, confirmationText);
        form.append(acceptLabel);
        const button = document.createElement("button");
        button.type = "submit";
        button.textContent = "Confirmar RFC y continuar";
        form.append(button);
        const reject = document.createElement("button");
        reject.type = "button";
        reject.className = "secondary-button";
        reject.textContent = "No es mi RFC";
        reject.addEventListener("click", () => { if (!button.disabled && !this.ended) this.renderCapturedRfcForm(account); });
        form.append(reject);
        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            if (this.ended || button.disabled || !check.checked || !input.value) {
                return;
            }
            form.inert = true;
            button.disabled = reject.disabled = true;
            this.progress.update({ activeStep: 1, title: "Confirmando tu RFC", state: "loading" });
            const data = await this.confirmIdentity(account.clabe, {
                rfc: input.value.trim(),
                confirmed: true,
            });
            if (this.ended) return;
            if (data.success === true && data.scenario === "identity_confirmed") {
                return this.continueSelectedAccount(account);
            }
            if (data.code === "RFC_CORRECTION_REQUIRED") return this.renderCapturedRfcForm(account);
            this.message.textContent = data.message || "No se pudo guardar la confirmación.";
            this.progress.update({ activeStep: 1, title: "No pudimos confirmar tu RFC", state: "error" });
            form.inert = false;
            button.disabled = reject.disabled = false;
            button.focus();
        });
        this.content.append(form);
        input.focus();
    };

    /**
     * Crea un elemento de texto con el contenido recibido.
     */
    /** El cliente puede capturar el RFC correcto y solicitar el cotejo SAT. */
    renderCapturedRfcForm = account => {
        this.cancelRefresh();
        this.content.replaceChildren();
        this.progress.update({ activeStep: 1, title: "Valida tu RFC" });
        this.message.textContent = "Captura tu RFC personal tal como aparece registrado ante el SAT.";
        const form = document.createElement("form");
        form.className = "identity-form";
        const heading = document.createElement("h2");
        heading.textContent = "Validar mi RFC";
        form.append(heading);
        const label = document.createElement("label");
        label.textContent = "RFC de 13 caracteres";
        const input = document.createElement("input");
        input.id = "capturedRfc";
        input.name = "rfc";
        input.maxLength = 13;
        input.required = true;
        input.autocomplete = "off";
        input.pattern = "[A-Za-zÑñ&]{4}[0-9]{6}[A-Za-z0-9]{3}";
        input.addEventListener("input", () => { input.value = input.value.toUpperCase(); });
        label.htmlFor = input.id; label.append(input);
        form.append(label);
        const submit = document.createElement("button");
        submit.type = "submit"; submit.textContent = "Validar RFC ante el SAT";
        form.append(submit);
        const back = document.createElement("button");
        back.type = "button"; back.className = "secondary-button"; back.textContent = "Volver";
        back.addEventListener("click", () => { if (!submit.disabled && !this.ended) this.renderIdentityForm(account); });
        form.append(back);
        form.addEventListener("submit", async event => {
            event.preventDefault();
            if (this.ended || submit.disabled || !form.reportValidity()) return;
            form.inert = true; submit.disabled = back.disabled = true;
            this.progress.update({ activeStep: 1, title: "Validando tu RFC", state: "loading" });
            const data = await this.request(`/withdrawal-api/${this.sessionId}/validate-rfc`, {
                signal: AbortSignal.timeout(45000),
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ clabe: account.clabe, rfc: input.value.trim().toUpperCase() })
            });
            if (this.ended) return;
            if (data.success === true && data.code === "RFC_SAT_VERIFIED" && data.satVerified === true) {
                return this.continueSelectedAccount(account);
            }
            if (data.code === "RFC_PROVIDER_DEFERRED") return this.showDeferredFiscal(data.message);
            this.message.textContent = data.message || "No se pudo validar tu RFC.";
            this.progress.update({ activeStep: 1, title: "No se confirmó tu RFC", state: "error" });
            form.inert = false; submit.disabled = back.disabled = false; input.focus();
        });
        this.content.append(form);
        input.focus();
    };
    /** Conserva la cuenta elegida y permite que la API decida si falta identidad, PLD o autorizar. */
    continueSelectedAccount = async account => {
        if (this.ended || this.accountSelectionPending) return;
        this.accountSelectionPending = true;
        this.cancelRefresh();
        this.content.replaceChildren();
        this.message.textContent = "Comprobando la cuenta elegida.";
        this.progress.update({ activeStep: 1, title: "Comprobando la cuenta y los requisitos", state: "loading" });
        let result;
        try {
            result = await this.selectAccount(account.clabe);
        } finally {
            this.accountSelectionPending = false;
        }
        if (this.ended) return;
        if (result.scenario === "identity_required") {
            this.identityCheckFlow?.cancel();
            this.pldFlow?.cancel();
            if (result.code === "RFC_PROVIDER_DEFERRED") return this.showDeferredFiscal(result.message);
            if (result.deferredRfc === true) return this.validateSavedFiscalRfc(account);
            return this.renderIdentityForm(mergeFields([account, { rfc: result.rfc || account.rfc }]), result.message);
        }
        return this.render(result);
    };

    showDeferredFiscal = message => {
        this.cancelRefresh();
        this.content.replaceChildren();
        this.message.textContent = message || "Tu consulta fiscal quedó pendiente para el siguiente retiro.";
        this.progress.update({ activeStep: 1, title: "Validación fiscal pendiente", state: "waiting" });
    };

    /** Recupera el RFC anteriormente capturado sólo para una nueva sesión. */
    validateSavedFiscalRfc = async account => {
        if (this.ended || this.fiscalRequestPending) return;
        this.fiscalRequestPending = true;
        this.content.replaceChildren();
        this.progress.update({ activeStep: 1, title: "Consultando RFC pendiente", state: "loading" });
        let data;
        try {
            data = await this.request("/withdrawal-api/" + this.sessionId + "/validate-rfc", {
                signal: AbortSignal.timeout(45000), method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ clabe: account.clabe })
            });
        } finally { this.fiscalRequestPending = false; }
        if (this.ended) return;
        if (data?.success && data.satVerified === true) return this.continueSelectedAccount(account);
        if (data?.code === "RFC_PROVIDER_DEFERRED") return this.showDeferredFiscal(data.message);
        if (data?.code === "RFC_CORRECTION_REQUIRED" || data?.code === "RFC_VALIDATION_REVIEW" || data?.code === "RFC_DATE_MISMATCH") {
            this.renderCapturedRfcForm(account);
            this.message.textContent = data.message;
            return;
        }
        this.showDeferredFiscal(data?.message);
    };

    createText = (text, className = "") => {
        const paragraph = document.createElement("p");
        paragraph.textContent = text || "";
        if (className) {
            paragraph.className = className;
        }
        return paragraph;
    };

    /**
     * Presenta el mensaje correspondiente al estado de la operación.
     */
    showMessage = (data) => {
        this.content.replaceChildren();
        this.message.textContent = data.message || "";
    };

    /**
     * Consulta el estado actual y actualiza la interfaz del portal.
     */
    cancelRefresh = () => {
        window.clearTimeout(this.refreshTimer);
        this.refreshVersion += 1;
    };

    refreshState = () => {
        this.cancelRefresh();
        const version = this.refreshVersion;
        this.refreshTimer = window.setTimeout(async () => {
            const data = await this.getState();
            if (version === this.refreshVersion) this.render(data);
        }, 5000);
    };

    /** Consulta la revisión con el botón o el temporizador, una solicitud a la vez. */
    checkWithdrawalReview = async (event) => {
        if (this.ended || this.pendingWithdrawalReview.hidden || this.reviewButton.disabled) return;
        this.cancelRefresh();
        if (event) {
            this.progress.update({ activeStep: 2, title: "Consultando el estado de tu solicitud", state: "loading" });
        }
        this.reviewButton.disabled = true;
        try {
            this.render(await this.getState());
        } finally {
            this.reviewButton.disabled = false;
        }
    };

    /**
     * Construye la tarjeta del proceso que todavía está pendiente.
     */
    renderPendingCard = (verification) => {
        const card = document.createElement("div");
        card.className = "pending";
        card.append(
            this.createText(`CLABE •••• ${String(verification?.clabe || "").slice(-4)}`),
            this.createText("Verificación bancaria en proceso", "help"),
        );
        return card;
    };

    /**
     * Presenta el formulario o resultado relacionado con la CLABE.
     */
    renderClabe = (data, showCancel = false) => {
        this.cancelRefresh();
        this.progress.update({ activeStep: 1, title: "Agrega una cuenta a tu nombre" });
        this.showMessage(data);
        const field = document.createElement("form");
        field.className = "field";
        const label = document.createElement("label");
        label.htmlFor = "clabe";
        label.textContent = "CLABE interbancaria";
        const input = document.createElement("input");
        input.id = "clabe";
        input.type = "text";
        input.inputMode = "numeric";
        input.maxLength = 18;
        input.placeholder = "18 dígitos";
        input.autocomplete = "off";
        input.required = true;
        input.pattern = "[0-9]{18}";
        const button = document.createElement("button");
        button.type = "submit";
        button.textContent = "Verificar cuenta";
        field.addEventListener("submit", async (event) => {
            event.preventDefault();
            field.inert = true;
            button.disabled = true;
            this.progress.update({ activeStep: 1, title: "Enviando tu cuenta a verificación", state: "loading" });
            this.render(await this.verifyClabe(input.value.trim()));
        });
        field.append(label, input, button);
        this.content.append(field);
        if (showCancel) {
            const cancel = document.createElement("button");
            cancel.type = "button";
            cancel.className = "secondary-button";
            cancel.textContent = "Cancelar";
            cancel.addEventListener("click", async () => {
                cancel.disabled = true;
                field.inert = true;
                this.progress.update({ activeStep: 1, title: "Consultando tus cuentas", state: "loading" });
                this.render(await this.getState());
            });
            field.append(cancel);
            input.focus();
        }
    };

    /**
     * Presenta el estado pendiente y las acciones permitidas de seguimiento.
     */
    renderPending = (data) => {
        this.showMessage(data);
        const pendingVerifications = data.pendingVerifications || [];
        if (pendingVerifications.length > 0) {
            for (const verification of pendingVerifications) {
                this.content.append(this.renderPendingCard(verification));
            }
        }
        const refresh = document.createElement("button");
        refresh.type = "button";
        refresh.className = "secondary-button";
        refresh.textContent = "Actualizar estado";
        refresh.addEventListener("click", async () => {
            refresh.disabled = true;
            this.cancelRefresh();
            this.progress.update({ activeStep: 1, title: "Consultando el estado de la cuenta", state: "loading" });
            this.render(await this.getState());
        });
        this.content.append(refresh);
        this.refreshState();
    };

    /**
     * Construye la lista de cuentas que devuelve el servidor.
     */
    renderAccounts = (data) => {
        this.showMessage(data);
        const accounts = data.accounts || [];
        const pendingVerifications = data.pendingVerifications || [];
        const select = document.createElement("select");
        const card = document.createElement("div");
        select.className = "account-select";
        card.className = "card";
        select.id = "withdrawalAccount";
        const label = document.createElement("label");
        label.htmlFor = select.id;
        label.textContent = "Cuenta para recibir tu retiro";
        for (let index = 0; index < accounts.length; index += 1) {
            const account = accounts[index];
            const option = document.createElement("option");
            option.value = index;
            option.textContent = `${sessionBankName(account.bankName) || "Cuenta verificada"} · •••• ${account.clabe.slice(-4)} · Verificada`;
            select.append(option);
        }

        /**
         * Muestra el resultado de la selección sin omitir la autorización del servidor.
         */
        const showSelectedAccount = () => {
            const account = accounts[Number(select.value)];
            if (!account) {
                return card.replaceChildren();
            }
            card.replaceChildren(
                this.createText(account.beneficiaryName),
                this.createText(sessionBankName(account.bankName), "help"),
                this.createText(`CLABE •••• ${account.clabe.slice(-4)}`, "help"),
                this.createText(`RFC: ${account.rfc || "No disponible"}`, "help"),
                this.createText(
                    account.requiresIdentityConfirmation
                        ? "RFC calculado: requiere tu confirmación"
                        : account.matchRfc === true
                          ? "RFC compatible con KYC"
                          : "Cuenta verificada",
                    "verified-label",
                ),
            );
        };
        const useButton = document.createElement("button");
        useButton.type = "button";
        useButton.textContent = "Usar esta cuenta";
        useButton.addEventListener("click", async () => {
            const account = accounts[Number(select.value)];
            if (this.ended || useButton.disabled || !account) return;
            useButton.disabled = true;
            select.disabled = true;
            anotherButton.disabled = true;
            return this.continueSelectedAccount(account);
        });
        select.addEventListener("change", showSelectedAccount);
        if (accounts.length > 0) {
            showSelectedAccount();
            this.content.append(label, select, card, useButton);
        }
        for (const verification of pendingVerifications) {
            this.content.append(this.renderPendingCard(verification));
        }
        const anotherButton = document.createElement("button");
        anotherButton.type = "button";
        anotherButton.className = "secondary-button";
        anotherButton.textContent = "Verificar otra cuenta";
        anotherButton.addEventListener("click", () => {
            this.renderClabe(
                {
                    message: "Ingresa otra CLABE para verificarla y usarla en tu retiro.",
                },
                true,
            );
        });
        this.content.append(anotherButton);
        if (pendingVerifications.length > 0) {
            this.refreshState();
        }
    };

    /** Presenta solo la confirmación final; el comercio consulta el resultado autenticado. */
    renderApproved = (data) => {
        if (data.success !== true || !data.account) {
            this.progress.update({ activeStep: 2, title: "Consulta el estado de tu solicitud", state: "error" });
            this.showMessage(data);
            return;
        }
        this.showMessage({ message: "" });
        this.progress.update({ activeStep: 2, title: "Solicitud de retiro autorizada", state: "complete" });
        this.completion.render(this.content, {
            message: "La autorización se registró correctamente en Perfect Flow. Todavía no confirma un pago. Puedes cerrar esta ventana.",
        });
        this.completion.notifyParent();
    };

    /**
     * Presenta la identidad que requiere revisión sin aprobarla desde el navegador.
     */
    renderIdentityReview = (data) => {
        const reviews = data.reviews || [];
        const pendingReview = reviews.some(item => item.status === "review");
        this.showMessage({ message: pendingReview
            ? "Una cuenta en revisión no está rechazada. El comercio necesita confirmar los datos antes de autorizar el retiro."
            : "Para cuidar tu dinero, solo puedes retirar a una cuenta a tu nombre." });
        for (const item of reviews) {
            const card = document.createElement("div");
            card.className = "card";
            card.append(
                this.createText(`CLABE •••• ${item.clabeLast4 || "????"}`),
                this.createText(accountStatus(item.status)),
                this.createText(accountIssue(item), "help"),
            );
            if (item.canCollectIdentityEvidence === true && item.reviewVerificationId) {
                const reviewButton = document.createElement("button");
                reviewButton.type = "button";
                reviewButton.textContent = "Confirmar identidad para revisión";
                const note = this.createText("Usaremos las comprobaciones disponibles en esta misma sesión. El retiro requiere confirmación del comercio si la diferencia no se resuelve automáticamente.", "help");
                reviewButton.addEventListener("click", async () => {
                    if (this.ended || this.accountSelectionPending) return;
                    this.accountSelectionPending = true;
                    reviewButton.disabled = true;
                    try {
                        const result = await this.request(`/withdrawal-api/${this.sessionId}/name-review/start`, {
                            method: "POST", headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ verificationId: item.reviewVerificationId })
                        });
                        if (this.ended) return;
                        if (result.scenario === "identity_check_required") this.render(result);
                        else this.showMessage(result);
                    } finally {
                        this.accountSelectionPending = false;
                        reviewButton.disabled = false;
                    }
                });
                card.append(note, reviewButton);
            }
            this.content.append(card);
        }
        if (pendingReview) {
            const refreshReview = document.createElement("button");
            refreshReview.type = "button";
            refreshReview.textContent = "Consultar revisión";
            if (reviews.some(item => item.canCollectIdentityEvidence === true && item.reviewVerificationId)) {
                refreshReview.className = "secondary-button";
            }
            refreshReview.addEventListener("click", async () => {
                if (this.ended || this.accountSelectionPending) return;
                this.accountSelectionPending = refreshReview.disabled = true;
                try {
                    const state = await this.getState();
                    if (!this.ended) this.render(state);
                } finally {
                    this.accountSelectionPending = refreshReview.disabled = false;
                }
            });
            this.content.append(refreshReview);
        }
        const anotherButton = document.createElement("button");
        anotherButton.type = "button";
        anotherButton.textContent = pendingReview ? "Validar otra cuenta (opcional)" : "Validar una cuenta a mi nombre";
        if (pendingReview) anotherButton.className = "secondary-button";
        anotherButton.addEventListener("click", () =>
            this.renderClabe(
                {
                    message: "Ingresa la CLABE de una cuenta a tu nombre para validarla.",
                },
                true,
            ),
        );
        this.content.append(anotherButton);
    };

    /** Verificación adicional, sin salir de la sesión de la cuenta elegida. */
    renderIdentityCheck = (data) => {
        this.cancelRefresh();
        this.showMessage(data);
        if (!this.identityCheckFlow) this.identityCheckFlow = new WithdrawalIdentityCheckFlow({
            sessionId: this.sessionId,
            container: this.content,
            send: this.send,
            progress: this.progress,
            onReady: clabe => this.continueSelectedAccount({ clabe }),
            onReload: async () => { if (!this.ended) this.render(await this.getState()); }
        });
        return this.identityCheckFlow.start(data);
    };

    /** El expediente se completa dentro del portal, con la cuenta ya seleccionada. */
    renderPld = (data) => {
        this.cancelRefresh();
        this.showMessage(data);
        if (!this.pldFlow) this.pldFlow = new WithdrawalPldFlow({
            sessionId: this.sessionId,
            container: this.content,
            send: this.send,
            progress: this.progress,
            onReady: (clabe) => this.continueSelectedAccount({ clabe }),
            onReload: async () => { if (!this.ended) this.render(await this.getState()); },
        });
        return this.pldFlow.start(data);
    };

    /**
     * Monta o actualiza los elementos del componente con los datos recibidos.
     */
    render = (data) => {
        if (this.ended) return;
        this.cancelRefresh();
        if (data.scenario !== "pld_required") this.pldFlow?.cancel();
        if (data.scenario !== "identity_check_required") this.identityCheckFlow?.cancel();
        const pendingReview = data.scenario === "customer_service" && data.status === "review";
        this.pendingWithdrawalReview.hidden = !pendingReview;
        this.message.hidden = pendingReview;
        if (data.scenario === "customer_service" && data.status === "completed" && data.success === true) {
            this.showMessage({ message: "" });
            this.progress.update({ activeStep: 2, title: "Retiro completado", state: "complete" });
            this.completion.render(this.content, { message: "El comercio informó el resultado financiero de tu retiro. Puedes cerrar esta ventana." });
            this.completion.notifyParent();
            return;
        }
        if (pendingReview) {
            this.progress.update({ activeStep: 2, title: "Esperando la decisión del comercio", state: "waiting" });
            this.showMessage(data);
            this.refreshTimer = window.setTimeout(this.checkWithdrawalReview, 5000);
            return;
        }
        if (data.scenario === "identity_check_required") return this.renderIdentityCheck(data);
        if (data.scenario === "pld_required") return this.renderPld(data);
        if (data.scenario === "request_clabe") {
            return this.renderClabe(data);
        }
        if (data.scenario === "verification_pending") {
            this.progress.update({
                activeStep: 1,
                title: "Verificación bancaria en proceso",
                detail: "La pantalla se actualizará al consultar el estado.",
                state: "waiting",
            });
            return this.renderPending(data);
        }
        if (data.scenario === "select_account") {
            this.progress.update({ activeStep: 1, title: "Selecciona la cuenta para tu retiro" });
            return this.renderAccounts(data);
        }
        if (data.scenario === "identity_review") {
            const pendingReview = (data.reviews || []).some(item => item.status === "review");
            this.progress.update({ activeStep: 1,
                title: pendingReview ? "Tu cuenta requiere revisión" : "Tu cuenta no está disponible para retirar",
                state: pendingReview ? "waiting" : "error" });
            return this.renderIdentityReview(data);
        }
        if (data.scenario === "approved") {
            // El éxito se confirma en renderApproved con la respuesta del servidor.
            return this.renderApproved(data);
        }
        this.progress.update({
            activeStep: this.progress.activeStep,
            title: data.scenario === "expired" ? "La sesión ya no está disponible" : "Consulta el estado de tu solicitud",
            state: "error",
        });
        this.showMessage(data);
    };

    /**
     * Inicializa el portal y solicita su estado inicial.
     */
    start = async () => {
        if (this.started) return;
        this.started = true;
        this.progress.render(document.querySelector("#sessionProgress"));
        this.progress.update({ activeStep: 0, title: "Abriendo la sesión de retiro", state: "loading" });
        this.message.textContent = "Consultando tu sesión...";
        this.reviewButton.addEventListener("click", this.checkWithdrawalReview);
        // El cierre se limita a esta dirección de portal y conserva el resultado bancario.
        window.addEventListener("pagehide", () => {
            this.ended = true;
            this.cancelRefresh();
            this.pldFlow?.cancel();
            this.identityCheckFlow?.cancel();
            void this.send("/withdrawal-api/" + encodeURIComponent(this.sessionId) + "/close", {
                method: "POST", keepalive: true,
            }).catch(() => {});
        }, { once: true });
        if (!this.sessionId) {
            this.progress.update({ activeStep: 0, title: "La sesión no está disponible", state: "error" });
            this.showMessage({
                message: "No fue posible completar la solicitud.",
            });
            return;
        }
        this.render(await this.getState());
    };
}
