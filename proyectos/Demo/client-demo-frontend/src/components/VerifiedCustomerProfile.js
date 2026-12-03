/** The profile reflects only the identity confirmed by Perfect Flow. */
export default class VerifiedCustomerProfile {
    constructor(root) {
        this.name = root.querySelector(".profile-card__name");
        this.label = root.querySelector(".profile-card__user");
        this.user = root.querySelector(".profile-card__copy .muted");
        this.avatar = root.querySelector(".avatar");
        this.badge = root.querySelector(".profile-status");
    }

    render(data, expectedId, state = "pending") {
        const name = typeof data?.customerName === "string" ? data.customerName.trim() : "";
        const verified = state === "ready" && data?.alreadyVerified === true &&
            data.websiteUsernameId === expectedId && Boolean(expectedId && name);
        this.label.textContent = verified ? "PERFIL DEL CLIENTE VERIFICADO" : "PERFIL DE DEMOSTRACIÓN";
        this.name.textContent = verified ? name : state === "error" ? "Perfil no disponible" :
            state === "loading" ? "Consultando perfil..." : "Esperando verificación...";
        const profileState = verified ? "verified" : state === "ready" ? "pending" : state;
        this.name.dataset.profileState = profileState;
        this.user.textContent = verified ? "ID del usuario: " + expectedId :
            state === "error" ? "No se pudo consultar la identidad." : "El titular aparecerá al confirmar su identidad.";
        this.avatar.textContent = verified ? name.split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase() : "PF";
        this.badge.textContent = verified ? "Verificado" : state === "error" ? "No disponible" : "Pendiente";
        this.badge.dataset.profileState = profileState;
    }
}
