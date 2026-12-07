import { describeProviderMessage } from "../utils/describeProviderMessage.js";

export function renderResetConfirmation(dialog, message, titleText = "Borrado confirmado", onClose = () => dialog.close()) {
    const check = document.createElement("span");
    check.className = "identity-success__check";
    check.setAttribute("aria-hidden", "true");
    check.textContent = "✓";

    const title = document.createElement("h3");
    title.textContent = titleText;
    const detail = document.createElement("p");
    detail.textContent = describeProviderMessage(message);

    const accept = document.createElement("button");
    accept.type = "button";
    accept.className = "scenario-lab__primary";
    accept.textContent = "Aceptar";
    accept.addEventListener("click", onClose);

    dialog.className = "scenario-lab__reset scenario-lab__reset--confirmed";
    dialog.setAttribute("aria-label", title.textContent);
    dialog.replaceChildren(check, title, detail, accept);
    accept.focus();
}

/** Confirma y solicita el reinicio general de los datos del laboratorio. */
export default class ResetDemoTests {
    constructor({ request, onReset, isOperating }) {
        this.request = request;
        this.onReset = onReset;
        this.isOperating = isOperating;
        this.path = "demo-lab/public/reset";
        this.confirmation = "REINICIAR PRUEBAS";
    }

    element(tag, className, text = "") {
        const element = document.createElement(tag);
        if (className) element.className = className;
        if (text) element.textContent = text;
        return element;
    }

    render(container) {
        this.container = container;
        this.button = this.element("button", "scenario-lab__secondary scenario-lab__reset-all-trigger", "Borrar todos los datos de prueba");
        this.button.type = "button";
        this.button.addEventListener("click", this.open);
        this.notice = this.element("p", "scenario-lab__notice");
        this.notice.setAttribute("role", "status");
        container.append(this.button, this.notice);
    }

    open = async () => {
        if (this.panel || this.busy) return;
        this.notice.textContent = "";
        if (this.isOperating?.()) {
            this.notice.textContent = "Espera a que termine la operación abierta.";
            return;
        }

        const lab = this.button.closest(".scenario-lab");
        const dialog = this.element("section", "scenario-lab__reset scenario-lab__reset--inline");
        this.panel = dialog;
        this.button.disabled = true;
        const close = () => {
            if (this.panel !== dialog) return;
            this.panel = null;
            dialog.remove();
            this.button.disabled = false;
            const opener = this.button.isConnected ? this.button : lab?.querySelector(".scenario-lab__reset-all-trigger");
            if (opener) { opener.disabled = false; opener.focus(); }
        };
        dialog.setAttribute("aria-label", "Borrar todos los datos de prueba");
        const title = this.element("h3", "", "Confirmar reinicio");
        const detail = this.element("p", "", "Sólo se borrarán los datos de prueba autorizados.");
        const form = this.element("form");
        const label = this.element("label", "scenario-field");
        const confirmation = this.confirmation;
        let scopeToken;
        const instruction = this.element("span", "scenario-field__label", "Escribe " + confirmation);
        label.append(instruction);
        const input = this.element("input", "scenario-field__input");
        input.type = "text";
        input.required = true;
        input.autocomplete = "off";
        input.spellcheck = false;
        input.disabled = true;
        label.append(input);

        const status = this.element("p", "scenario-lab__notice");
        status.setAttribute("role", "status");
        status.textContent = "Consultando el alcance del borrado…";
        const buttons = this.element("div", "scenario-lab__buttons");
        const cancel = this.element("button", "scenario-lab__secondary", "Volver");
        cancel.type = "button";
        cancel.addEventListener("click", close);
        const confirm = this.element("button", "scenario-lab__primary", "Confirmar borrado");
        confirm.type = "submit";
        confirm.disabled = true;
        input.addEventListener("input", () => {
            confirm.disabled = !scopeToken || input.value !== confirmation;
        });
        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            if (!scopeToken || input.value !== confirmation || this.busy) return;
            if (this.isOperating?.()) {
                status.textContent = "Espera a que termine la operación abierta.";
                return;
            }
            this.busy = true;
            confirm.disabled = true;
            cancel.disabled = true;
            input.disabled = true;
            status.textContent = "Reiniciando los datos de prueba…";
            try {
                const result = await this.request({
                    path: this.path, method: "POST", body: { confirmation, scopeToken }, timeoutMs: 65_000,
                });
                const outcome = result.original;
                if (!result.ok && ["DEMO_LAB_RESET_DISABLED", "DEMO_RESET_BANK_VALIDATION_PROTECTED"].includes(outcome?.code)) {
                    status.textContent = "No se borraron datos. " + (describeProviderMessage(outcome.message) || "PerfectFlow bloqueó el reinicio general.");
                    return;
                }
                if (!result.ok || outcome?.success !== true || outcome.code !== "DEMO_LAB_RESET") {
                    throw new Error(outcome?.message || result.transportError ||
                        "PerfectFlow no confirmó el reinicio general.");
                }
                const { data } = outcome;
                const shared = data?.scope === "registered_test_users";
                const empty = shared && data.deletedCount === 0;
                this.notice.textContent = "El reinicio del Laboratorio se confirmó.";
                let message = "Se borraron los datos de prueba del comercio.";
                if (shared) {
                    const { deletedCount, skippedCount } = data;
                    message = "PerfectFlow confirmó el reinicio de los clientes de prueba registrados.";
                    if (empty) {
                        message = "PerfectFlow no encontró registros de prueba disponibles para borrar.";
                    } else if (Number.isInteger(deletedCount) && deletedCount > 0) {
                        message = `PerfectFlow borró ${deletedCount} ${deletedCount === 1 ? "registro de prueba" : "registros de prueba"}.`;
                    }
                    if (Number.isInteger(skippedCount) && skippedCount > 0) {
                        const customers = skippedCount === 1 ? "cliente de prueba" : "clientes de prueba";
                        message += ` Se conservaron los datos protegidos de ${skippedCount} ${customers}.`;
                    }
                }
                try {
                    await this.onReset?.(data);
                } catch {
                    message += " Recarga la página para empezar una nueva prueba.";
                    this.notice.textContent = "El reinicio se confirmó. Recarga la página para empezar una nueva prueba.";
                }
                renderResetConfirmation(dialog, message, empty ? "Reinicio confirmado" : "Borrado confirmado", close);
                dialog.classList.add("scenario-lab__reset--inline");
                const newOpener = lab?.querySelector(".scenario-lab__reset-all-trigger");
                if (newOpener) newOpener.disabled = true;
            } catch (error) {
                status.textContent = describeProviderMessage(error.message);
            } finally {
                this.busy = false;
                confirm.disabled = false;
                cancel.disabled = false;
                input.disabled = false;
            }
        });
        buttons.append(cancel, confirm);
        form.append(label, status, buttons);
        dialog.append(title, detail, form);
        const outerForm = this.button.closest("form");
        if (outerForm) outerForm.after(dialog);
        else this.container.append(dialog);
        let result;
        try {
            result = await this.request({ path: this.path, timeoutMs: 15_000 });
        } catch {
            if (this.panel === dialog) status.textContent = "No se pudo consultar el alcance del borrado.";
            return;
        }
        if (this.panel !== dialog) return;
        const scope = result.original?.data;
        if (!result.ok || result.original?.code !== "DEMO_LAB_RESET_SCOPE" || !scope?.scopeToken ||
            scope.scope !== "registered_test_users" || !Array.isArray(scope.websiteUsernameIds)) {
            status.textContent = describeProviderMessage(result.original?.message) || "No se pudo consultar el alcance del borrado.";
            return;
        }
        scopeToken = scope.scopeToken;
        detail.textContent = "Base " + scope.database + ", comercio " + scope.clientId +
            ". Usuarios de prueba: " + scope.websiteUsernameIds.join(", ") + ".";
        input.disabled = false;
        confirm.disabled = input.value !== confirmation;
        status.textContent = "";
        input.focus();
    };
}
