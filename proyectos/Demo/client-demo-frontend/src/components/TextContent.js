/** Texto reutilizable: crea el elemento, lo coloca en su contenedor y actualiza su contenido. */
export class TextContent {
    constructor({ tag = "p", text = "", parraf, className = "" } = {}) {
        this.element = document.createElement(tag);
        this.element.className = className;
        this.set(parraf ?? text);
    }

    /** Inserta el texto en el contenedor definido por la pantalla. */
    render(container) {
        container.appendChild(this.element);
        return this.element;
    }

    /**
     * Actualiza el contenido del componente con el valor recibido.
     */
    set(text) {
        this.element.textContent = text;
        return this;
    }
}

