export default class AlertPopup {
    /** Inicializa AlertPopup con sus opciones predeterminadas. Conserva overlay, card, icon, title, message, button para sus métodos. */
    constructor() {
        this.overlay = document.createElement("div");
        this.overlay.className = "alertPopup";
        this.card = document.createElement("div");
        this.card.className = "alertPopup__card";
        this.icon = document.createElement("div");
        this.icon.className = "alertPopup__icon";
        this.title = document.createElement("h3");
        this.title.className = "alertPopup__title";
        this.message = document.createElement("p");
        this.message.className = "alertPopup__message";
        this.button = document.createElement("button");
        this.button.className = "alertPopup__button";
        this.button.type = "button";
        this.button.textContent = "Aceptar";
        this.card.appendChild(this.icon);
        this.card.appendChild(this.title);
        this.card.appendChild(this.message);
        this.card.appendChild(this.button);
        this.overlay.appendChild(this.card);
        document.body.appendChild(this.overlay);
        this.button.addEventListener("click", () => this.close());
        this.overlay.addEventListener("click", (event) => {
            if (event.target === this.overlay) {
                this.close();
            }
        });
    }
    /**
     * Muestra el componente con el contenido y estado recibidos.
     */
    open(title, message, type = "success") {
        this.title.textContent = title;
        this.message.textContent = message;
        this.overlay.className = `alertPopup alertPopup--${type} alertPopup--open`;
        this.icon.textContent = type === "success" ? "✓" : "!";
    }
    /**
     * Oculta el componente mediante su mecanismo de cierre actual.
     */
    close() {
        this.overlay.classList.remove("alertPopup--open");
    }
}
