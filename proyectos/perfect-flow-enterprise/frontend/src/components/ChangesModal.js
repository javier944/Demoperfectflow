import { element } from "./element.js";
import { Inputs } from "./Inputs.js";
export class ChangesModal {
    /** Inicializa ChangesModal con sus opciones predeterminadas. Conserva modal, content, title, context, status, reason, submitButton, cancel para sus métodos. */
    constructor() {
        this.modal = element("div", "changesModal");
        this.content = element("form", "changesModal__content");
        this.title = element("h3", "changesModal__title", "Registrar decisión");
        this.context = element("p", "changesModal__context");
        this.status = new Inputs({
            id: "decisionStatus",
            labelTextContent: "Nuevo estado",
            options: [
                {
                    value: "review",
                    text: "En revisión",
                },
                {
                    value: "rejected",
                    text: "Rechazado",
                },
                {
                    value: "verified",
                    text: "Verificado (requiere evidencia válida)",
                },
            ],
        });
        this.reason = element("textarea", "changesModal__reason");
        this.reason.required = true;
        this.reason.minLength = 12;
        this.reason.placeholder = "Explica con detalle la evidencia y el motivo de la decisión";
        this.submitButton = element("button", "button button--primary", "Guardar decisión");
        this.submitButton.type = "submit";
        this.cancel = element("button", "button button--secondary", "Cancelar");
        this.cancel.type = "button";
        this.cancel.addEventListener("click", () => this.close());
        const actions = element("div", "changesModal__actions");
        actions.append(this.cancel, this.submitButton);
        this.content.append(this.title, this.context, this.status.container, this.reason, actions);
        this.modal.appendChild(this.content);
        document.body.appendChild(this.modal);
    }

    /**
     * Muestra el componente con el contenido y estado recibidos.
     */
    open({ context, onSubmit }) {
        this.context.textContent = context;
        this.reason.value = "";
        this.content.onsubmit = async (event) => {
            event.preventDefault();
            this.submitButton.disabled = true;
            try {
                await onSubmit({
                    status: this.status.input.value,
                    reason: this.reason.value.trim(),
                });
                this.close();
            } catch (error) {
                // El controlador presenta el mensaje al usuario. No propagar un
                // rechazo de la API como excepción no controlada en el navegador.
                console.warn("DECISION_NOT_SAVED", error.code || error.name);
            } finally {
                this.submitButton.disabled = false;
            }
        };
        this.modal.classList.add("changesModal--active");
        this.status.input.focus();
    }

    /**
     * Oculta el componente mediante su mecanismo de cierre actual.
     */
    close() {
        this.modal.classList.remove("changesModal--active");
    }
}
