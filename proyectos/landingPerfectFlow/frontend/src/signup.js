import LoadingIndicator from "./components/LoadingIndicator.js";
import "./styles/loading.css";
LoadingIndicator.install();
import "./styles/portal.css";
import "./styles/control-motion.css";
import { requestPortalAccount } from "./portalApi.js";

const form = document.querySelector("#portalSignupForm");
const submitButton = document.querySelector("#signupSubmit");
const feedback = document.querySelector("#signupFeedback");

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

    const companyName = form.elements.companyName.value.trim();
    const email = form.elements.email.value.trim();
    const password = form.elements.password.value;
    const confirmPassword = form.elements.confirmPassword.value;

    if (companyName.length < 3) {
        return showFeedback("El nombre de la empresa debe tener al menos 3 caracteres.");
    }

    if (password !== confirmPassword) {
        return showFeedback("Las contraseñas no coinciden.");
    }

    submitButton.disabled = true;
    showFeedback("Enviando solicitud de acceso...", "pending");

    try {
        const result = await requestPortalAccount({
            companyName,
            email,
            password,
        });
        form.reset();
        showFeedback(
            `${
                result.message || "Solicitud registrada correctamente."
            } Tu cuenta permanece pendiente de aprobación administrativa. No podrás iniciar sesión hasta que Enterprise la autorice.`,
            "success",
        );
    } catch (error) {
        showFeedback(error.message || "No fue posible registrar la solicitud.");
    } finally {
        submitButton.disabled = false;
    }
});

