import { getPortalSession, closePortalSession, getPortalBaseUrl } from "../portalApi.js";
import DocumentationAccessPopup from "../components/DocumentationAccessPopup.js";
/** Coordina la sesión de documentación y sus ventanas de acceso; Enterprise decide los permisos. */
export default class PortalAccess {
    constructor({ alertPopup }) {
        this.alertPopup = alertPopup;
        this.accessPopup = new DocumentationAccessPopup();
        this.portalSignedIn = false;
        this.homeLogoutButtons = document.querySelectorAll("[data-home-logout]");
    }
    /** Vincula los eventos una sola vez; repetir el arranque no duplica solicitudes ni temporizadores. */
    start() {
        if (this.started) return;
        this.started = true;
        document.querySelectorAll('a[href="./portal.html"]').forEach((link) => {
            link.addEventListener("click", (event) => {
                event.preventDefault();
                if (this.portalSignedIn) {
                    window.location.assign(`${getPortalBaseUrl()}/documentation.html`);
                    return;
                }
                this.accessPopup.open();
            });
        });
        this.homeLogoutButtons.forEach((button) => {
            button.addEventListener("click", async () => {
                button.disabled = true;
                try {
                    await closePortalSession();
                    this.portalSignedIn = false;
                    this.homeLogoutButtons.forEach((item) => {
                        item.hidden = true;
                    });
                    window.location.assign(`${getPortalBaseUrl()}/portal.html`);
                } catch (error) {
                    this.alertPopup.open("No se pudo cerrar sesión", error.message, "error");
                    button.disabled = false;
                }
            });
        });
        this.loadCurrentSession();
    }

    /** Actualiza los controles de acceso; una visita anónima conserva el formulario público. */
    async loadCurrentSession() {
        try {
            await getPortalSession();
            this.portalSignedIn = true;
            this.homeLogoutButtons.forEach((button) => {
                button.hidden = false;
            });
        } catch (error) {
            this.portalSignedIn = false;
            if (error.status !== 401 && error.status !== 403) {
                console.error("PORTAL_SESSION_ERROR", error.code || "CONNECTION_ERROR");
            }
        }
    }
}
