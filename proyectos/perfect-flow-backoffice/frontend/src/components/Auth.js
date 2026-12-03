import LoadingIndicator from "./LoadingIndicator.js";
import { renderBrand } from "./Brand.js";
import { API_URL, MENU_ITEMS } from "../config.js";
import AuthenticationView from "../application/AuthenticationView.js";
import { Modal } from "./Modal.js";
import { language } from "../utils/LanguageManager.js";

/** Protege una página HTML y conserva el login, MFA y permisos del servidor. */
export default class Auth {
    constructor() {
        LoadingIndicator.install();
        this.session = { currentUser: null };
        this.alertModal = new Modal();
        this.ready = false;
        this.authentication = new AuthenticationView({
            session: this.session,
            navigate: this.navigate,
            onAuthenticated: this.openPage,
        });
    }

    /** Navega al HTML real: cada pantalla conserva sus propios contenedores y scripts. */
    navigate = (page, filters = {}) => {
        const allowed = MENU_ITEMS.flatMap(group => group.items).some(item =>
            item.page === page && item.roles.includes(this.session.currentUser?.role)
        );
        if (!allowed) {
            this.alertModal.open("No tienes permiso para acceder a esta sección.");
            return;
        }
        const query = new URLSearchParams();
        for (const [name, value] of Object.entries(filters)) {
            if (value !== undefined && value !== null && value !== "") query.set(name, String(value));
        }
        window.location.assign(page + ".html" + (query.size ? "?" + query.toString() : ""));
    };

    /** Inicia la pantalla solo después de validar usuario, MFA y permiso de acceso. */
    openPage = async () => {
        if (this.page === "index") {
            this.navigate("dashboard");
            return;
        }
        const allowed = MENU_ITEMS.flatMap(group => group.items).some(item =>
            item.page === this.page && item.roles.includes(this.session.currentUser?.role)
        );
        if (!allowed) {
            document.querySelector("#mainContent").replaceChildren();
            this.alertModal.open("No tienes permiso para acceder a esta sección.");
            return;
        }
        this.authentication.menu?.select(this.page);
        // Un nuevo login sobre la misma página reinicia los controles y sus eventos una sola vez.
        if (this.ready) {
            window.location.reload();
            return;
        }
        this.ready = true;
        try {
            await this.onReady(this.session);
        } catch (error) {
            this.showError(error);
        }
    };

    /** Muestra el error de una operación; el 401 exige autenticarse de nuevo. */
    showError = (error) => {
        if (error.status === 401) {
            this.authentication.showLogin();
            return;
        }
        this.alertModal.open(error.message || "No fue posible completar la operación.", "Error");
    };

    /** Consulta la sesión guardada. No realiza consultas de negocio antes de autorizar la página. */
    async protectPage(page, onReady = () => {}) {
        renderBrand();
        this.page = page;
        this.onReady = onReady;
        this.authentication.start();
        this.authentication.showLoginForm();
        this.authentication.loginView.classList.add("hidden");
        this.authentication.backofficeView.classList.add("hidden");
        const loading = document.createElement("p");
        loading.textContent = "Comprobando sesión…";
        loading.setAttribute("role", "status");
        loading.style.cssText = "padding: 24px; text-align: center;";
        document.body.append(loading);
        document.querySelector("#menuButton")?.addEventListener("click", () => {
            document.querySelector("#sideMenu")?.classList.toggle("menu-container--open");
        });
        const selectors = ["#loginLanguageSelect", "#languageSelect"].map(id => document.querySelector(id)).filter(Boolean);
        for (const select of selectors) {
            select.value = language.getLanguage();
            select.addEventListener("change", () => language.setLanguage(select.value));
        }
        language.onChange(code => selectors.forEach(select => { select.value = code; }));
        language.observe(document.body);
        try {
            await this.restoreSession();
        } finally {
            loading.remove();
        }
    }

    /**
     * Recupera la sesión tras un reinicio mediante lecturas GET, nunca repitiendo login o MFA.
     * Una desconexión o HTTP 5xx no demuestra que el token sea inválido.
     */
    restoreSession = async () => {
        const token = sessionStorage.getItem("backoffice_token");
        if (!token) {
            this.authentication.showLogin();
            return;
        }
        this.authentication.loginError.textContent = "Comprobando sesión…";
        let lastError;
        for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
                const response = await fetch(`${API_URL}/api/auth/me`, {
                    method: "GET",
                    headers: { Authorization: `Bearer ${token}` },
                    cache: "no-store",
                    signal: AbortSignal.timeout(4000),
                });
                // No aplicar una respuesta de una sesión que ya se cerró o fue sustituida.
                if (sessionStorage.getItem("backoffice_token") !== token) return;
                if (response.status === 401 || response.status === 403) {
                    this.authentication.showLogin();
                    this.authentication.loginError.textContent = "Tu sesión ya no es válida. Inicia sesión nuevamente.";
                    return;
                }
                const result = await response.json();
                if (response.ok && result.success === true && result.data?.user) {
                    this.authentication.connectionRetryButton?.classList.add("hidden");
                    this.authentication.loginError.textContent = "";
                    this.authentication.openBackoffice(result.data.user);
                    return;
                }
                lastError = new Error(result.message || "No se pudo comprobar la sesión con el servidor.");
                if (![502, 503, 504].includes(response.status)) break;
            } catch (error) {
                lastError = error;
            }
            if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 700));
        }
        if (sessionStorage.getItem("backoffice_token") !== token) return;
        // Se oculta toda la información protegida. El token solo se conserva para revalidarlo.
        this.authentication.showLogin({ preserveToken: true });
        this.authentication.loginError.textContent = "El servicio está temporalmente inaccesible o devolvió una respuesta incompleta. Tu sesión no se descartó, pero el panel permanece bloqueado hasta comprobarla. Reintenta la conexión.";
        this.authentication.offerConnectionRetry(this.restoreSession);
        console.warn("AUTH_SESSION_CHECK_UNAVAILABLE", { name: lastError?.name, code: lastError?.code });
    };

}
