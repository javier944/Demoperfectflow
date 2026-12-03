/** Confirmación sencilla de un resultado que el portal ya recibió de Perfect Flow. */
export default class SessionCompletion {
    constructor() {
        this.notified = false;
    }

    render(container, { title = "Datos enviados correctamente", message }) {
        const card = document.createElement("section");
        card.className = "session-complete";
        card.setAttribute("role", "status");
        const mark = document.createElement("span");
        mark.className = "session-complete__mark";
        mark.setAttribute("aria-hidden", "true");
        mark.textContent = "✓";
        const heading = document.createElement("h2");
        heading.className = "session-complete__title";
        heading.textContent = title;
        const detail = document.createElement("p");
        detail.className = "session-complete__message";
        detail.textContent = message;
        card.append(mark, heading, detail);
        container.replaceChildren(card);
    }

    /** Solo indica que hay un resultado para consultar: el comercio debe obtenerlo por su API autenticada. */
    notifyParent() {
        if (this.notified || !window.parent || window.parent === window) return;
        this.notified = true;
        // No transmite estados financieros, CLABE, RFC, identidad, identificadores ni autorizaciones.
        // El host verifica el origen y el iframe emisor antes de consultar su propio backend.
        window.parent.postMessage("perfectflow:session-result", "*");
    }
}
