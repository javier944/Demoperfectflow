import { element } from "./element.js";

/** Indicador independiente. El valor cero y los estados sin información se muestran por separado. */
export default class IndicatorCard {
    constructor(label, symbol, color) {
        this.card = element("article", "kpi");
        const top = element("div", "kpi__top");
        top.append(element("span", "kpi__label", label), element("span", "kpi__icon kpi__icon--" + color, symbol));
        this.value = element("strong", "kpi__value", "Cargando…");
        this.card.dataset.state = "loading";
        this.card.append(top, this.value);
    }

    /** Monta una sola tarjeta en su contenedor. */
    render(container) {
        container.appendChild(this.card);
    }

    /** Presenta el conteo de la API o el estado de error indicado por la pantalla. */
    update(value, failed = false) {
        if (failed) {
            this.card.dataset.state = "error";
            this.value.textContent = "Consulta no disponible";
            return;
        }
        if (value == null || value === "") {
            this.card.dataset.state = "empty";
            this.value.textContent = "Sin información";
            return;
        }
        this.card.dataset.state = "ready";
        this.value.textContent = typeof value === "number" ? value.toLocaleString("es-MX") : String(value);
    }
}
