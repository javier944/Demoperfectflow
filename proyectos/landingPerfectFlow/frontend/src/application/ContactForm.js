/** Valida y envía contactos, mostrando estados de carga y errores sin modificar la sesión. */
export default class ContactForm {
    constructor({ LEADS_URL, alertPopup }) {
        this.LEADS_URL = LEADS_URL;
        this.alertPopup = alertPopup;
    }
    /**
     * Obtiene las referencias DOM del formulario de contacto.
     */
    getLeadFormElements = () => {
        return {
            form: document.querySelector(".leadForm"),
            name: document.querySelector("#name"),
            email: document.querySelector("#email"),
            mobile: document.querySelector("#mobile"),
            message: document.querySelector("#message"),
            errors: document.querySelector("#errorMessages"),
        };
    };
    /**
     * Valida los datos del contacto antes de enviarlos al servidor.
     */
    validateLead = (fields) => {
        const errors = [];
        if (fields.name.value.trim().length < 3) {
            errors.push("El nombre debe tener al menos 3 caracteres.");
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(fields.email.value.trim())) {
            errors.push("El correo electrónico no es válido.");
        }
        if (!/^\d{10}$/.test(fields.mobile.value.trim())) {
            errors.push("El teléfono debe contener 10 dígitos.");
        }
        if (fields.message.value.trim().length < 10) {
            errors.push("El mensaje debe contener al menos 10 caracteres.");
        }
        return errors;
    };
    /**
     * Muestra los errores de validación junto al formulario.
     */
    showFormErrors = (container, errors) => {
        container.textContent = "";
        for (let i = 0; i < errors.length; i += 1) {
            const message = document.createElement("div");
            message.textContent = errors[i];
            container.appendChild(message);
        }
    };
    /**
     * Envía los datos del contacto y procesa la respuesta del servidor.
     */
    sendLead = async (fields) => {
        const response = await fetch(this.LEADS_URL, {
            method: "POST",
            signal: AbortSignal.timeout(20000),
            headers: {
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                name: fields.name.value.trim(),
                email: fields.email.value.trim(),
                mobile: fields.mobile.value.trim(),
                message: fields.message.value.trim(),
            }),
        });
        let data;
        try {
            data = await response.json();
            if (
                !data ||
                typeof data !== "object" ||
                data instanceof Array ||
                (response.ok && data.success !== true)
            ) {
                throw new Error("Contrato inválido");
            }
        } catch {
            throw new Error(
                "No se recibió confirmación del envío. Verifica el estado antes de volver a enviar la solicitud.",
            );
        }
        if (!response.ok) {
            throw new Error(data.message || "No fue posible completar la solicitud");
        }
        return data;
    };
    /**
     * Conecta la validación y el envío del formulario de contacto.
     */
    configureLeadForm = () => {
        const fields = this.getLeadFormElements();
        if (!fields.form) {
            return;
        }
        fields.form.addEventListener("submit", async (event) => {
            event.preventDefault();
            const errors = this.validateLead(fields);
            this.showFormErrors(fields.errors, errors);
            if (errors.length > 0) {
                return;
            }
            const submitButton = fields.form.querySelector("button[type='submit']");
            if (submitButton) {
                submitButton.disabled = true;
            }
            try {
                const data = await this.sendLead(fields);
                fields.form.reset();
                fields.errors.textContent = "";
                this.alertPopup.open(
                    "Solicitud enviada",
                    data.message || "Recibimos tus datos correctamente.",
                    "success",
                );
            } catch (error) {
                console.error("LEAD ERROR:", error);
                this.alertPopup.open("No fue posible enviar la solicitud", error.message, "error");
            } finally {
                if (submitButton) {
                    submitButton.disabled = false;
                }
            }
        });
    };
    /** Vincula los eventos una sola vez; repetir el arranque no duplica solicitudes ni temporizadores. */
    start() {
        if (this.started) return;
        this.started = true;
        this.configureLeadForm();
    }
}
