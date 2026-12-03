import { API_URL } from "../config.js";
import { Inputs } from "./Inputs.js";

/** Formulario explícito para bloquear o desbloquear la CLABE del comercio autenticado. */
export default class AccountControlForm {
    constructor({ onSaved, alertModal }) {
        this.onSaved = onSaved;
        this.alertModal = alertModal;
    }

    render(container) {
        this.form = document.createElement("form");
        this.form.className = "operations-decision";
        const title = document.createElement("h3");
        title.textContent = "Bloquear o desbloquear una cuenta";
        this.form.appendChild(title);
        const clabeClass = new Inputs({ id: "managedClabe", labelTextContent: "CLABE de 18 dígitos" });
        clabeClass.render(this.form);
        this.clabeInput = clabeClass.input;
        this.clabeInput.required = true;
        this.clabeInput.pattern = "[0-9]{18}";
        this.clabeInput.maxLength = 18;
        const actionClass = new Inputs({
            id: "managedAccountAction",
            labelTextContent: "Acción",
            options: [{ value: "true", text: "Bloquear" }, { value: "false", text: "Desbloquear" }],
        });
        actionClass.render(this.form);
        this.actionInput = actionClass.input;
        const label = document.createElement("label");
        label.textContent = "Motivo (10 a 500 caracteres)";
        this.reasonInput = document.createElement("textarea");
        this.reasonInput.required = true;
        this.reasonInput.minLength = 10;
        this.reasonInput.maxLength = 500;
        label.appendChild(this.reasonInput);
        this.button = document.createElement("button");
        this.button.type = "submit";
        this.button.className = "button button--primary";
        this.button.textContent = "Guardar decisión";
        this.message = document.createElement("p");
        this.message.setAttribute("role", "status");
        this.form.append(label, this.button, this.message);
        this.form.addEventListener("submit", this.save);
        container.appendChild(this.form);
    }

    /** Consulta la versión antes de escribir; el backend aplica permisos y control de concurrencia. */
    save = async (event) => {
        event.preventDefault();
        if (this.button.disabled || !this.form.reportValidity()) return;
        const reason = this.reasonInput.value.trim();
        if (reason.length < 10) { this.message.textContent = "Escribe un motivo de al menos 10 caracteres."; return; }
        this.button.disabled = true;
        this.message.textContent = "Comprobando estado de la cuenta…";
        const token = sessionStorage.getItem("backoffice_token") || "";
        try {
            const currentResponse = await fetch(`${API_URL}/api/account-controls?clabe=${encodeURIComponent(this.clabeInput.value.trim())}`, {
                method: "GET",
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(20000),
            });
            const current = await currentResponse.json();
            if (!currentResponse.ok) { this.message.textContent = current.message || "No fue posible comprobar la cuenta."; return; }
            if (current.success !== true || !Array.isArray(current.data?.rows)) throw new Error("El estado de la cuenta no es válido.");
            const account = current.data.rows.find(row => row.clabe === this.clabeInput.value.trim());
            const response = await fetch(`${API_URL}/api/account-controls`, {
                method: "PUT",
                headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                body: JSON.stringify({
                    clabe: this.clabeInput.value.trim(),
                    blocked: this.actionInput.value === "true",
                    reason,
                    version: account?.version || 0,
                }),
                signal: AbortSignal.timeout(20000),
            });
            const result = await response.json();
            if (!response.ok) { this.message.textContent = result.message || "No fue posible guardar la decisión."; return; }
            if (result.success !== true) throw new Error("No se pudo confirmar la decisión.");
            this.message.textContent = result.message || "Decisión guardada.";
            this.alertModal.open(this.message.textContent);
            await this.onSaved();
        } catch (error) {
            this.message.textContent = error.message || "No fue posible guardar la decisión.";
        } finally {
            this.button.disabled = false;
        }
    };
}
