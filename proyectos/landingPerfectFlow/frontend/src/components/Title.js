/** Título reutilizable de una pantalla o sección. */
export default class Title {
    constructor({ text, className = "", tag = "h1" }) {
        this.element = document.createElement(tag);
        this.element.className = className;
        this.element.textContent = text;
    }

    render(container) {
        container.appendChild(this.element);
        return this.element;
    }
}
