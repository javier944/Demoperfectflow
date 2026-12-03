/** Encabezado de una columna de tabla. */
export default class Headers {
    constructor(text) {
        this.element = document.createElement("th");
        this.element.className = "leads__header";
        this.element.scope = "col";
        this.element.textContent = text;
    }

    render(container) {
        container.appendChild(this.element);
        return this.element;
    }
}
