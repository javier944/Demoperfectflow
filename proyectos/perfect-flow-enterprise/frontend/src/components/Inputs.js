import { element } from "./element.js";
export class Inputs {
    /** Inicializa Inputs con { type = "text", placeholder = "", id, className = "filter__input", labelTextContent = "", options }. Conserva container, label, input para sus métodos. */
    constructor({
        type = "text",
        placeholder = "",
        id,
        className = "filter__input",
        labelTextContent = "",
        options,
    }) {
        this.container = element("label", "filter__field");
        this.label = element("span", "filter__label", labelTextContent);
        this.input = element(options ? "select" : "input", className);
        if (!options) {
            this.input.type = type;
        }
        this.input.id = id;
        this.input.name = id;
        this.input.placeholder = placeholder;
        for (const option of options || []) {
            const item = element("option", "", option.text);
            item.value = option.value;
            this.input.appendChild(item);
        }
        this.container.append(this.label, this.input);
    }

    /**
     * Monta o actualiza los elementos del componente con los datos recibidos.
     */
    render(parent) {
        parent.appendChild(this.container);
    }
}
