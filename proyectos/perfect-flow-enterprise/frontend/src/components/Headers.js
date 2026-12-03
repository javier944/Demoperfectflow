import { element } from "./element.js";
export class Headers {
    /** Inicializa Headers con textContent. Conserva header para sus métodos. */
    constructor(textContent) {
        this.header = element("th", "headers_text", textContent);
        this.header.scope = "col";
    }

    /**
     * Monta o actualiza los elementos del componente con los datos recibidos.
     */
    render(parent) {
        parent.appendChild(this.header);
    }
}
