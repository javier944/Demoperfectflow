import { element } from "./element.js";
export class Title {
    /** Inicializa Title con { text, className = "report__title" }. Conserva title para sus métodos. */
    constructor({ text, className = "report__title" }) {
        this.title = element("h2", className, text);
    }

    /**
     * Monta o actualiza los elementos del componente con los datos recibidos.
     */
    render(parent) {
        parent.appendChild(this.title);
    }
}
