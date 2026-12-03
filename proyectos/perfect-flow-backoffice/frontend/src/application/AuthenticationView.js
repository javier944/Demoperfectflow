import { API_URL } from "../config.js";
import { Menu } from "../components/Menu.js";
import MfaView from "./MfaView.js";

/**
  * Gestiona el acceso, el segundo factor, el registro y el cierre de sesión.
  * Guarda el token únicamente después de completar la autenticación.
  */
export default class AuthenticationView {
    /**
      * Prepara las vistas de autenticación y los eventos del autenticador.
      * @param {Object} options Sesión compartida y callbacks de navegación y acceso.
      */
    constructor({
        session,
        navigate,
        onAuthenticated
    }) {
        this.session = session;
        this.navigate = navigate;
        this.onAuthenticated = onAuthenticated;
        this.loginView = document.querySelector("#loginView");
        this.backofficeView = document.querySelector("#backofficeView");
        this.loginForm = document.querySelector("#loginForm");
        this.signupForm = document.querySelector("#signupForm");
        this.loginError = document.querySelector("#loginError");
        this.menuContent = document.querySelector("#menuContent");
        this.started = false;
        this.accessGeneration = 0;
        this.connectionRetryButton = null;
        this.mfa = new MfaView({
            onEnabled: message => {
                this.showLogin();
                this.loginError.textContent = message;
            },
            onSessionExpired: () => {
                this.showLogin();
                this.loginError.textContent = "Inicia sesión nuevamente para comprobar tu autenticador.";
            }
        });
    }

    /**
      * Cierra el diálogo MFA, elimina la sesión local y muestra el acceso.
      * La invalidación del token en el servidor corresponde a logout.
      */
    showLogin = ({ preserveToken = false } = {}) => {
        this.accessGeneration += 1;
        this.connectionRetryButton?.classList.add("hidden");
        window.dispatchEvent(new Event("perfectflow:logout"));
        this.mfa.close();
        this.session.currentUser = null;
        if (!preserveToken) sessionStorage.removeItem("backoffice_token");
        this.loginView.classList.remove("hidden");
        this.backofficeView.classList.add("hidden");
        this.loginForm.reset();
        this.loginError.textContent = "";
        this.showLoginForm();
    };

    /**
     * Ofrece recuperar la consulta GET de sesión. No reenvía contraseñas ni códigos MFA.
     * El botón utiliza las clases existentes y no modifica el diseño compartido.
     */
    offerConnectionRetry = retry => {
        if (!this.connectionRetryButton) {
            const button = document.createElement("button");
            button.type = "button";
            button.id = "retryAuthenticationConnection";
            button.className = "button button--secondary";
            button.textContent = "Reintentar conexión";
            this.loginForm.append(button);
            this.connectionRetryButton = button;
        }
        this.connectionRetryButton.classList.remove("hidden");
        this.connectionRetryButton.onclick = async () => {
            const button = this.connectionRetryButton;
            if (button.disabled) return;
            button.disabled = true;
            try {
                await retry();
            } finally {
                button.disabled = false;
            }
        };
    };

    /**
     * Espera de forma acotada a que el backend pueda recibir el login.
     * Solo consulta disponibilidad mediante GET; un POST nunca se repite automáticamente.
     */
    waitForLoginService = async () => {
        for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
                const response = await fetch(API_URL + "/api/auth/ready", {
                    method: "GET",
                    cache: "no-store",
                    signal: AbortSignal.timeout(4000)
                });
                const result = await response.json();
                if (response.ok && result.success === true && result.data?.ready === true) return;
                if (response.status === 404) {
                    const error = new Error("Actualiza y reinicia el backend junto con el frontend para comprobar el acceso.");
                    error.code = "AUTH_READINESS_ROUTE_MISSING";
                    throw error;
                }
            } catch (error) {
                if (error.code === "AUTH_READINESS_ROUTE_MISSING") throw error;
            }
            if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 700));
        }
        const error = new Error("No se pudo conectar con el servicio de acceso. Puede estar reiniciándose o sin conexión a su base. Revisa la consola del backend y vuelve a intentar; no se envió tu contraseña.");
        error.code = "AUTH_SERVICE_UNAVAILABLE";
        throw error;
    };

    /**
      * Muestra el panel y prepara el menú según el rol del usuario.
      * @param {Object} user Usuario devuelto por la autenticación completa.
      */
    openBackoffice = user => {
        if (user.mfaEnrollmentRequired) {
            this.session.currentUser = null;
            this.backofficeView.classList.add("hidden");
            this.loginView.classList.remove("hidden");
            this.loginError.textContent = "Activa el autenticador para acceder. Al terminar vuelve a iniciar sesión.";
            this.mfa.openSetup();
            return;
        }
        this.session.currentUser = user;
        this.loginView.classList.add("hidden");
        this.backofficeView.classList.remove("hidden");
        document.querySelector("#userName").textContent = user.username;
        document.querySelector("#userRole").textContent = user.role;
        document.querySelector("#userAvatar").textContent = user.username.slice(0, 1).toUpperCase();
        this.menu = new Menu({
            role: user.role,
            onNavigate: this.navigate,
            onLogout: this.logout
        });
        this.menu.render(this.menuContent);
        this.onAuthenticated(user);
    };

    /**
      * Solicita la invalidación de la sesión y limpia el acceso local.
      */
    logout = async () => {
        this.mfa.close();
        try {
            const httpResponse1 = await fetch(API_URL + "/api/auth/logout", {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer ' + (sessionStorage.getItem('backoffice_token') || '')
                },
                body: JSON.stringify({}),
                signal: AbortSignal.timeout(20000)
            });
            let responseData1;
            try {
                responseData1 = await httpResponse1.json();
                if (!responseData1 || typeof responseData1 !== 'object' || Array.isArray(responseData1) || httpResponse1.ok && responseData1.success !== true) {
                    throw new Error('Contrato no válido');
                }
            } catch {
                const error = new Error('El servidor devolvió una respuesta no válida. Consulta el estado de la operación antes de repetirla.');
                error.status = 502;
                error.code = 'INVALID_SERVER_RESPONSE';
                error.requestId = httpResponse1.headers.get('x-request-id') || null;
                throw error;
            }
            if (!httpResponse1.ok) {
                const error = new Error(responseData1.message || 'La solicitud no pudo completarse.');
                error.status = httpResponse1.status;
                error.code = responseData1.code;
                error.requestId = responseData1.requestId || httpResponse1.headers.get('x-request-id') || null;
                error.upstreamRequestId = responseData1.upstreamRequestId || null;
                throw error;
            }
        } catch (error) {
            console.warn(error.message);
        } finally {
            this.showLogin();
        }
    };

    /**
      * Muestra el formulario de acceso y deshabilita el de registro.
      */
    showLoginForm = () => {
        this.signupForm.classList.add("hidden");
        this.loginForm.classList.remove("hidden");
        this.signupForm.querySelectorAll("input, button").forEach(control => {
            control.disabled = true;
        });
        this.loginForm.querySelectorAll("input, button").forEach(control => {
            control.disabled = false;
        });
    };

    /**
      * Muestra el formulario de registro y deshabilita el de acceso.
      */
    showSignupForm = () => {
        this.loginForm.classList.add("hidden");
        this.signupForm.classList.remove("hidden");
        this.loginForm.querySelectorAll("input, button").forEach(control => {
            control.disabled = true;
        });
        this.signupForm.querySelectorAll("input, button").forEach(control => {
            control.disabled = false;
        });
    };

    /**
      * Valida las credenciales y espera el segundo factor cuando sea necesario.
      * @param {SubmitEvent} event Envío del formulario de acceso.
      */
    signIn = async event => {
        event.preventDefault();
        const button = document.querySelector("#loginButton");
        const passwordInput = document.querySelector("#password");
        if (button.disabled) return;
        this.loginError.textContent = "";
        button.disabled = true;
        const generation = this.accessGeneration;
        try {
            this.loginError.textContent = "Comprobando disponibilidad del servicio de acceso…";
            await this.waitForLoginService();
            if (generation !== this.accessGeneration) return;
            this.loginError.textContent = "";
            const httpResponse2 = await fetch(API_URL + "/api/auth/login", {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer ' + (sessionStorage.getItem('backoffice_token') || '')
                },
                body: JSON.stringify({
                    username: document.querySelector("#username").value.trim(),
                    password: passwordInput.value
                }),
                signal: AbortSignal.timeout(20000)
            });
            let responseData2;
            try {
                responseData2 = await httpResponse2.json();
                if (!responseData2 || typeof responseData2 !== 'object' || Array.isArray(responseData2) || httpResponse2.ok && responseData2.success !== true) {
                    throw new Error('Contrato no válido');
                }
            } catch {
                const error = new Error('El servidor devolvió una respuesta no válida. Consulta el estado de la operación antes de repetirla.');
                error.status = 502;
                error.code = 'INVALID_SERVER_RESPONSE';
                error.requestId = httpResponse2.headers.get('x-request-id') || null;
                throw error;
            }
            if (!httpResponse2.ok) {
                const error = new Error(responseData2.message || 'La solicitud no pudo completarse.');
                error.status = httpResponse2.status;
                error.code = responseData2.code;
                error.requestId = responseData2.requestId || httpResponse2.headers.get('x-request-id') || null;
                error.upstreamRequestId = responseData2.upstreamRequestId || null;
                throw error;
            }
            const response = responseData2;
            if (generation !== this.accessGeneration) return;
            passwordInput.value = "";

            // Resuelve únicamente cuando el servidor devuelve la sesión completa.
            const result = await this.mfa.completeSignIn(response);
            if (generation !== this.accessGeneration) return;
            sessionStorage.setItem("backoffice_token", result.data.token);
            this.openBackoffice(result.data.user);
        } catch (error) {
            // Cerrar el diálogo del autenticador cancela el acceso sin mostrar error.
            if (generation === this.accessGeneration && error.code !== "MFA_CANCELLED") {
                const transportFailure = !error.status && ["TypeError", "TimeoutError", "AbortError"].includes(error.name);
                this.loginError.textContent = transportFailure
                    ? "Se interrumpió la conexión con el backend. No se confirmó el acceso y no se repitió la solicitud. Vuelve a iniciar sesión cuando el servicio esté disponible."
                    : error.message;
            }
        } finally {
            passwordInput.value = "";
            button.disabled = false;
        }
    };

    /**
      * Envía una solicitud de registro pendiente de aprobación administrativa.
      * @param {SubmitEvent} event Envío del formulario de registro.
      */
    requestSignUp = async event => {
        event.preventDefault();
        const button = document.querySelector("#signupSubmit");
        const message = document.querySelector("#signupMessage");
        if (button.disabled || !this.signupForm.reportValidity()) return;
        message.textContent = "";
        button.disabled = true;
        try {
            const httpResponse3 = await fetch(API_URL + "/api/auth/signup", {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer ' + (sessionStorage.getItem('backoffice_token') || '')
                },
                body: JSON.stringify({
                    username: document.querySelector("#signupUsername").value.trim(),
                    password: document.querySelector("#signupPassword").value
                }),
                signal: AbortSignal.timeout(20000)
            });
            let responseData3;
            try {
                responseData3 = await httpResponse3.json();
                if (!responseData3 || typeof responseData3 !== 'object' || Array.isArray(responseData3) || httpResponse3.ok && responseData3.success !== true) {
                    throw new Error('Contrato no válido');
                }
            } catch {
                const error = new Error('El servidor devolvió una respuesta no válida. Consulta el estado de la operación antes de repetirla.');
                error.status = 502;
                error.code = 'INVALID_SERVER_RESPONSE';
                error.requestId = httpResponse3.headers.get('x-request-id') || null;
                throw error;
            }
            if (!httpResponse3.ok) {
                const error = new Error(responseData3.message || 'La solicitud no pudo completarse.');
                error.status = httpResponse3.status;
                error.code = responseData3.code;
                error.requestId = responseData3.requestId || httpResponse3.headers.get('x-request-id') || null;
                error.upstreamRequestId = responseData3.upstreamRequestId || null;
                throw error;
            }
            const response = responseData3;
            message.textContent = response.message || "Solicitud pendiente de aprobación.";
            this.signupForm.reset();
        } catch (error) {
            message.textContent = error.message;
        } finally {
            button.disabled = false;
        }
    };

    /**
      * Vincula los eventos una sola vez para evitar solicitudes duplicadas.
      */
    start() {
        if (this.started) return;
        this.started = true;
        this.loginForm.addEventListener("submit", this.signIn);
        this.signupForm.addEventListener("submit", this.requestSignUp);
        document.querySelector("#showSignup").addEventListener("click", this.showSignupForm);
        document.querySelector("#showLogin").addEventListener("click", this.showLoginForm);

        // La ausencia del botón no impide iniciar sesión.
        const mfaButton = document.querySelector("#openMfaSettings");
        if (mfaButton) {
            mfaButton.addEventListener("click", this.mfa.openSetup);
        }
    }
}
