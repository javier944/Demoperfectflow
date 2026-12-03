
/** Botón reutilizable con renderizado explícito y estado de carga. */
export class AppButton {
    /** Inicializa AppButton con { text, variant = "primary", onClick = null }. Conserva element para sus métodos. */
    constructor({ text, variant = "primary", onClick = null }) {
        this.element = document.createElement("button");
        this.element.type = "button";
        this.element.className = `button button--${variant}`;
        this.element.textContent = text;
        if (onClick) {
            this.element.addEventListener("click", onClick);
        }
    }

    /** Inserta el botón en el contenedor definido por la pantalla. */
    render(container) {
        container.appendChild(this.element);
        return this.element;
    }

    /**
     * Actualiza la presentación de carga y disponibilidad del control.
     */
    setLoading(loading, text = "Procesando...") {
        if (loading) {
            this.originalText = this.element.textContent;
            this.element.textContent = text;
            this.element.disabled = true;
            return;
        }
        this.element.textContent = this.originalText || this.element.textContent;
        this.element.disabled = false;
    }
}

