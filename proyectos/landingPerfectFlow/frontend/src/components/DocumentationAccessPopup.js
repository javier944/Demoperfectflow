import { loginToPortal, requestPortalAccount, getPortalBaseUrl } from "../portalApi.js";
// La landing conserva el popup, pero Login y Signup son formularios distintos.
// Cada formulario valida únicamente los campos visibles de su propia pantalla.
export default class DocumentationAccessPopup {
    constructor() {
        this.overlay = document.createElement("div");
        this.overlay.className = "accessPopup";
        this.overlay.setAttribute("role", "dialog");
        this.overlay.setAttribute("aria-modal", "true");
        this.overlay.setAttribute("aria-label", "Acceso a documentación");
        this.overlay.innerHTML = `
      <div class="accessPopup__content">
        <button type="button" class="accessPopup__close" aria-label="Cerrar">×</button>

        <div class="accessPopup__heading">
          <span class="accessPopup__eyebrow">PERFECT FLOW · PORTAL</span>
          <h2 class="accessPopup__title">Accede a tus herramientas</h2>
          <p class="accessPopup__description">Inicia sesión si ya tienes una cuenta aprobada o solicita una cuenta nueva.</p>
        </div>

        <div class="accessPopup__switch" aria-label="Tipo de acceso">
          <button type="button" data-show-auth="login" aria-pressed="true">Iniciar sesión</button>
          <button type="button" data-show-auth="signup" aria-pressed="false">Crear cuenta</button>
        </div>

        <form id="homeLoginForm" class="accessPopup__form">
          <label>Correo electrónico
            <input name="email" type="email" autocomplete="email" required>
          </label>
          <label>Contraseña
            <input name="password" type="password" autocomplete="current-password" required>
          </label>
          <button type="submit" class="accessPopup__submit">Ingresar</button>
        </form>

        <form id="homeSignupForm" class="accessPopup__form" hidden>
          <label>Nombre de la empresa
            <input name="companyName" type="text" autocomplete="organization" minlength="3" required disabled>
          </label>
          <label>Correo electrónico
            <input name="email" type="email" autocomplete="email" required disabled>
          </label>
          <label>Contraseña (mínimo 14 caracteres)
            <input name="password" type="password" autocomplete="new-password" minlength="14" required disabled>
          </label>
          <label>Confirmar contraseña
            <input name="confirmPassword" type="password" autocomplete="new-password" minlength="14" required disabled>
          </label>
          <button type="submit" class="accessPopup__submit" disabled>Solicitar acceso</button>
          <p class="accessPopup__note">Enterprise revisará tu solicitud antes de habilitar la documentación.</p>
        </form>

        <section class="accessPopup__success" hidden aria-live="polite">
          <h3>Solicitud registrada correctamente</h3>
          <p class="accessPopup__success-text"></p>
          <p><strong>Estado: pendiente de aprobación administrativa.</strong></p>
          <p>Enterprise revisará tu solicitud. Cuando sea aprobada, podrás iniciar sesión para acceder a la documentación.</p>
          <button type="button" class="accessPopup__submit" data-close-confirmation>Entendido, cerrar</button>
        </section>
        <p class="accessPopup__message" role="status" aria-live="polite"></p>
        <a class="accessPopup__page-link" href="/portal.html">Abrir pantalla de acceso completa ↗</a>
      </div>
    `;
        document.body.appendChild(this.overlay);
        this.loginForm = this.overlay.querySelector("#homeLoginForm");
        this.signupForm = this.overlay.querySelector("#homeSignupForm");
        this.message = this.overlay.querySelector(".accessPopup__message");
        this.successPanel = this.overlay.querySelector(".accessPopup__success");
        this.successText = this.overlay.querySelector(".accessPopup__success-text");
        this.overlay
            .querySelector("[data-close-confirmation]")
            .addEventListener("click", () => this.close());
        this.switchButtons = this.overlay.querySelectorAll("[data-show-auth]");
        this.overlay.querySelector(".accessPopup__page-link").href =
            `${getPortalBaseUrl()}/portal.html`;
        this.overlay
            .querySelector(".accessPopup__close")
            .addEventListener("click", () => this.close());
        this.overlay.addEventListener("click", (event) => {
            if (event.target === this.overlay) {
                this.close();
            }
        });
        document.addEventListener("keydown", (event) => {
            if (event.key === "Escape") {
                this.close();
            }
        });
        this.switchButtons.forEach((button) => {
            button.addEventListener("click", () => this.showForm(button.dataset.showAuth));
        });
        this.loginForm.addEventListener("submit", (event) => this.login(event));
        this.signupForm.addEventListener("submit", (event) => this.register(event));
    }
    /**
     * Presenta el formulario correspondiente a la acción seleccionada.
     */
    showForm(type) {
        this.successPanel.hidden = true;
        const isLogin = type !== "signup";
        this.loginForm.hidden = !isLogin;
        this.signupForm.hidden = isLogin;
        this.loginForm.querySelectorAll("input, button").forEach((input) => {
            input.disabled = !isLogin;
        });
        this.signupForm.querySelectorAll("input, button").forEach((input) => {
            input.disabled = isLogin;
        });
        this.switchButtons.forEach((button) => {
            button.setAttribute(
                "aria-pressed",
                String(button.dataset.showAuth === (isLogin ? "login" : "signup")),
            );
        });
        this.message.textContent = "";
        const activeForm = isLogin ? this.loginForm : this.signupForm;
        activeForm.querySelector("input").focus();
    }
    /**
     * Muestra el componente con el contenido y estado recibidos.
     */
    open() {
        this.overlay.classList.add("accessPopup--open");
        this.showForm("login");
    }
    /**
     * Oculta el componente mediante su mecanismo de cierre actual.
     */
    close() {
        this.overlay.classList.remove("accessPopup--open");
    }
    /**
     * Actualiza la presentación del estado pendiente de la solicitud.
     */
    setPending(form, busy) {
        form.querySelector('button[type="submit"]').disabled = busy;
    }
    /**
     * Ejecuta el inicio de sesión mediante el servicio configurado.
     */
    async login(event) {
        event.preventDefault();
        if (!this.loginForm.reportValidity()) {
            return;
        }
        const { email, password } = this.loginForm.elements;
        this.setPending(this.loginForm, true);
        this.message.textContent = "Comprobando credenciales...";
        try {
            await loginToPortal({
                email: email.value.trim(),
                password: password.value,
            });
            window.location.assign(`${getPortalBaseUrl()}/documentation.html`);
        } catch (error) {
            this.message.textContent = error.message || "No se pudo iniciar sesión.";
        } finally {
            password.value = "";
            this.setPending(this.loginForm, false);
        }
    }
    /**
     * Envía el registro mediante el flujo de alta existente.
     */
    async register(event) {
        event.preventDefault();
        if (!this.signupForm.reportValidity()) {
            return;
        }
        const { companyName, email, password, confirmPassword } = this.signupForm.elements;
        if (password.value !== confirmPassword.value) {
            this.message.textContent = "Las contraseñas no coinciden.";
            return;
        }
        this.setPending(this.signupForm, true);
        this.message.textContent = "Enviando solicitud...";
        try {
            const result = await requestPortalAccount({
                companyName: companyName.value.trim(),
                email: email.value.trim(),
                password: password.value,
            });
            this.signupForm.reset();
            this.signupForm.hidden = true;
            this.signupForm.querySelectorAll("input, button").forEach((control) => {
                control.disabled = true;
            });
            this.successText.textContent =
                result.message || "Tu solicitud se registró correctamente.";
            this.message.textContent = "";
            this.successPanel.hidden = false;
            this.overlay.querySelector("[data-close-confirmation]").focus();
        } catch (error) {
            this.message.textContent = error.message || "No se pudo registrar la solicitud.";
        } finally {
            password.value = "";
            confirmPassword.value = "";
            this.setPending(this.signupForm, false);
        }
    }
}
