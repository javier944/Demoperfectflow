import { TextContent } from "./TextContent.js";

// POPUP
export class Popup {
    /** Inicializa Popup con { eyebrow = "RETIRO", title, subtitle = "" }. Conserva overlay, modal, body, footer para sus métodos. */
    constructor({ eyebrow = "RETIRO", title, subtitle = "" }) {
        this.overlay = document.createElement("div");
        this.overlay.className = "overlay";
        this.modal = document.createElement("section");
        this.modal.className = "modal";
        this.modal.setAttribute("data-pf-session", "true");
        this.modal.setAttribute("role", "dialog");
        this.modal.setAttribute("aria-modal", "true");
        this.modal.setAttribute("aria-label", title);
        const header = document.createElement("header");
        header.className = "modal__header";
        const copy = document.createElement("div");
        const eyebrowClass = new TextContent({
            parraf: eyebrow,
            className: "modal__eyebrow",
        });
        eyebrowClass.render(copy);

        const titleClass = new TextContent({
            tag: "h2",
            parraf: title,
            className: "modal__title",
        });
        titleClass.render(copy);

        const subtitleClass = new TextContent({
            parraf: subtitle,
            className: "modal__subtitle",
        });
        subtitleClass.render(copy);
        const close = document.createElement("button");
        close.type = "button";
        close.setAttribute("aria-label", "Cerrar ventana");
        close.className = "modal__close";
        close.textContent = "×";
        close.addEventListener("click", () => this.close());
        this.body = document.createElement("div");
        this.body.className = "modal__body";
        this.footer = document.createElement("footer");
        this.footer.className = "modal__footer";
        header.append(copy, close);
        this.modal.append(header, this.body, this.footer);
        this.overlay.append(this.modal);
        this.modal.addEventListener("keydown", (event) => {
            if (event.key === "Escape") {
                this.close();
                return;
            }
            if (event.key !== "Tab") return;
            const controls = Array.from(
                this.modal.querySelectorAll(
                    "button:not(:disabled), input:not(:disabled), select:not(:disabled)",
                ),
            ).filter((node) => !node.closest("[hidden]"));
            const first = controls[0],
                last = controls.at(-1);
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first?.focus();
            }
        });
        this.overlay.addEventListener("click", (event) => {
            if (event.target === this.overlay) {
                this.close();
            }
        });
    }

    /**
     * Sustituye el contenido del cuerpo del componente.
     */
    setBody(elements) {
        this.body.replaceChildren();
        for (const element of elements) {
            this.body.append(element);
        }
        return this;
    }

    /**
     * Actualiza los controles del pie del componente.
     */
    setFooter(elements) {
        this.footer.replaceChildren();
        for (const element of elements) {
            this.footer.append(element);
        }
        return this;
    }

    /**
     * Muestra el componente con el contenido y estado recibidos.
     */
    open() {
        window.clearTimeout(this.closeTimer);
        this.closeTimer = null;
        this.previousFocus = document.activeElement;
        this.overlay.classList.remove("is-closing");
        this.overlay.inert = false;
        document.querySelector("#modalRoot").replaceChildren(this.overlay);
        this.modal.querySelector("input:not(:disabled), button")?.focus();
    }

    /** Cierra una operación confirmada después de la animación. */
    closeSlow() {
        if (!this.overlay.isConnected || this.closeTimer != null) return;
        this.overlay.classList.add("is-closing");
        this.overlay.inert = true;
        const duration = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : 1500;
        this.closeTimer = window.setTimeout(() => this.close(), duration);
    }

    /**
     * Oculta el componente mediante su mecanismo de cierre actual.
     */
    close() {
        window.clearTimeout(this.closeTimer);
        this.closeTimer = null;
        const connected = this.overlay.isConnected;
        this.overlay.remove();
        this.overlay.classList.remove("is-closing");
        this.overlay.inert = false;
        if (connected) (this.previousFocus?.isConnected ? this.previousFocus : document.getElementById("cashierButton"))?.focus();
    }
}

// ALERT POPUP
