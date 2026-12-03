import { getPortalSession, closePortalSession } from "./portalApi.js";

/**
 * La autorización real se comprueba en Express antes de servir el HTML y JS.
 * Esta comprobación adicional solo actualiza la experiencia de usuario.
 */
export const requireApprovedDocumentationAccess = async () => {
    document.documentElement.style.visibility = "hidden";

    try {
        await getPortalSession();
        document.documentElement.style.visibility = "visible";
    } catch (error) {
        if ([401, 403].includes(error.status)) {
            window.location.replace("/portal.html");

            return;
        }

        document.documentElement.style.visibility = "visible";
        const warning = document.createElement("p");
        warning.className = "portal-access-warning";
        warning.setAttribute("role", "alert");
        warning.textContent = "No fue posible confirmar la sesión. Inténtalo de nuevo más tarde.";
        document.body.prepend(warning);
    }
};

/** Botón disponible en Documentación. */
export const attachPortalLogout = () => {
    const button = document.querySelector("[data-portal-logout]");

    if (!button) {
        return;
    }

    button.addEventListener("click", async () => {
        button.disabled = true;
        button.textContent = "Cerrando sesión...";

        try {
            await closePortalSession();
            window.location.replace("/portal.html");
        } catch (error) {
            button.disabled = false;
            button.textContent = "Cerrar sesión";
            const status = document.querySelector("#logoutStatus");

            if (status) {
                status.textContent = error.message || "No se pudo cerrar sesión.";
            }
        }
    });
};
