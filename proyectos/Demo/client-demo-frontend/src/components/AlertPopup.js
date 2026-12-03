import { TextContent } from "./TextContent.js";
import { AppButton } from "./AppButton.js";
import { Popup } from "./Popup.js";

// ALERT POPUP
export class AlertPopup extends Popup {
    /** Inicializa AlertPopup con { title, message, type = "warning" }. */
    constructor({ title, message, type = "warning" }) {
        super({
            eyebrow: "INFORMACIÓN",
            title,
        });
        this.modal.classList.add("alert-modal");
        const symbol = type === "success" ? "✓" : "!";
        const iconClass = new TextContent({
            tag: "div",
            text: symbol,
            className: `alert-icon alert-icon--${type}`,
        });
        iconClass.render(this.body);

        const messageClass = new TextContent({
            text: message,
            className: "modal__subtitle",
        });
        messageClass.render(this.body);

        const acceptClass = new AppButton({
            text: "Aceptar",
            /**
             * Ejecuta la acción configurada al pulsar el control.
             */
            onClick: () => this.close(),
        });
        acceptClass.render(this.footer);
    }
}

// STATUS CARD
