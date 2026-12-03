import { element } from "./element.js";
export class TextContent {
    /** Inicializa TextContent con { parraf, className = "report__subtitle" }. Conserva text para sus métodos. */
    constructor({ parraf, className = "report__subtitle" }) {
        this.text = element("p", className, parraf);
    }

    /**
     * Monta o actualiza los elementos del componente con los datos recibidos.
     */
    render(parent) {
        parent.appendChild(this.text);
    }
}
