import LoadingIndicator from "./components/LoadingIndicator.js";
import "./styles/loading.css";
LoadingIndicator.install();
import "./styles/portal.css";
import "./styles/control-motion.css";
import { getPortalSession, loginToPortal } from "./portalApi.js";

const form = document.querySelector("#portalLoginForm");
const submitButton = document.querySelector("#loginSubmit");
const feedback = document.querySelector("#loginFeedback");
const destination = "/documentation.html";
const togglePassword = document.querySelector("#loginTogglePassword");

togglePassword.addEventListener("click", () => {
    const password = form.elements.password;
    const visible = password.type === "password";
    password.type = visible ? "text" : "password";
    togglePassword.textContent = visible ? "Ocultar" : "Mostrar";
    togglePassword.setAttribute("aria-pressed", String(visible));
});

/**
 * Presenta el mensaje de resultado del formulario.
 */
const showFeedback = (message, state = "error") => {
    feedback.textContent = message;
    feedback.dataset.state = state;
};
form.addEventListener("submit", async (event) => {
    event.preventDefault();

    if (!form.reportValidity()) {
        return;
    }

    const email = form.elements.email.value.trim();
    const password = form.elements.password.value;
    submitButton.disabled = true;
    showFeedback("Comprobando tus credenciales...", "pending");

    try {
        await loginToPortal({
            email,
            password,
        });
        window.location.replace(destination);
    } catch (error) {
        showFeedback(error.message || "No se pudo iniciar sesión.");
    } finally {
        form.elements.password.value = "";
        submitButton.disabled = false;
    }
});

/** Reutiliza una sesión válida y conserva el formulario cuando aún no hay acceso. */
const loadExistingSession = async () => {
    try {
        await getPortalSession();
        window.location.replace(destination);
    } catch (error) {
        if (error.status !== 401 && error.status !== 403) {
            showFeedback(error.message || "No se pudo comprobar la sesión existente.");
        }
    }
};

loadExistingSession();

