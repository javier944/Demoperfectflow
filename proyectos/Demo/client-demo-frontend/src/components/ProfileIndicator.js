/** Presenta un dato del perfil que entrega el backend del comercio. */
export default class ProfileIndicator {
    /** Vincula el valor con el contenedor identificado en el HTML. */
    render(container) {
        this.value = container;
        this.update(null, "loading");
    }

    /** Actualiza el texto y distingue un dato ausente de un fallo de conexión. */
    update(value, state = "ready") {
        let text = value;
        if (state === "loading") text = "Consultando…";
        else if (state === "error") text = "No disponible";
        else if (value === null || value === undefined || value === "") {
            state = "empty";
            text = "Sin configurar";
        }
        this.value.dataset.state = state;
        if (state === "loading") this.value.dataset.pfLoading = "true";
        else delete this.value.dataset.pfLoading;
        this.value.textContent = String(text);
    }
}
