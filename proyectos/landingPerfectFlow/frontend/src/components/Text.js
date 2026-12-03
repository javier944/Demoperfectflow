/** Párrafo reutilizable que muestra contenido como texto. */
export default class TextContent {
    constructor({ parraf = "", className = "" }) {
        this.element = document.createElement("p");
        this.element.className = className;
        this.element.textContent = parraf;
    }

    render(container) {
        container.appendChild(this.element);
        return this.element;
    }
}
