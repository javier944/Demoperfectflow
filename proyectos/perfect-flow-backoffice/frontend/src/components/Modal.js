import { element } from "./element.js";
export class Modal {
    /** Inicializa Modal con sus opciones predeterminadas. Conserva modal, content, title, text, button para sus métodos. */
    constructor() {
        this.modal = element("div", "modal");
        this.modal.setAttribute("role", "dialog");
        this.modal.setAttribute("aria-modal", "true");
        this.content = element("div", "modal__content");
        this.title = element("h3", "modal__title", "INFORMACIÓN");
        this.text = element("p", "modal__text");
        this.button = element("button", "modal__button", "Aceptar");
        this.button.type = "button";
        this.button.addEventListener("click", () => this.close());
        this.content.append(this.title, this.text, this.button);
        this.modal.appendChild(this.content);
        document.body.appendChild(this.modal);
    }

    /**
     * Muestra el componente con el contenido y estado recibidos.
     */
    open(message, title = "INFORMACIÓN") {
        this.text.textContent = message;
        this.title.textContent = title;
        this.modal.classList.add("modal--active");
        this.button.focus();
    }

    /**
     * Oculta el componente mediante su mecanismo de cierre actual.
     */
    close() {
        this.modal.classList.remove("modal--active");
    }
}
