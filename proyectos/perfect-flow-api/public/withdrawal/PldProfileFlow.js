import { sessionErrorMessage } from "../shared/sessionMessage.js";

/** Datos que faltan en el expediente; el contacto siempre proviene del casino. */
export default class PldProfileFlow {
    constructor({ container, requirements, submit, isCurrent }) {
        Object.assign(this, { container, requirements, submit, isCurrent });
        this.fields = {};
    }

    element(tag, text = "", className) {
        const node = document.createElement(tag);
        node.textContent = text;
        if (className) node.className = className;
        return node;
    }

    appendFields(form) {
        const requirements = this.requirements || {};
        this.fields = {};
        for (const [key, label, maxLength, required] of [
            ["occupation", "¿Cuál es tu ocupación o profesión?", 200, requirements.occupationRequired],
            ["countryOfBirth", "¿En qué país naciste?", 80, requirements.countryOfBirthRequired]
        ]) {
            if (!required) continue;
            const wrapper = this.element("label", label, "pld-domicile-field");
            const input = this.element("input");
            input.type = "text";
            input.name = key;
            input.maxLength = maxLength;
            input.required = true;
            input.autocomplete = "off";
            input.oninput = () => { input.value = input.value.toLocaleUpperCase("es-MX"); };
            wrapper.append(input);
            form.append(wrapper);
            this.fields[key] = input;
        }
        return form;
    }

    read() {
        return Object.fromEntries(Object.entries(this.fields).map(([key, field]) => [key, field.value.trim().toLocaleUpperCase("es-MX")]));
    }

    render() {
        const form = this.element("form", "", "pld-flow__panel");
        const title = this.element("h2", "Completa tus datos");
        form.append(title);
        if (this.requirements?.merchantContactRequired) {
            form.append(this.element("p", "Tu comercio necesita completar tu teléfono y correo electrónico. No debes capturarlos aquí.", "help"));
            this.container.append(form);
            return;
        }
        this.appendFields(form);
        if (!Object.keys(this.fields).length)
            form.append(this.element("p", "Ya contamos con los datos registrados. Continuaremos con tu expediente.", "help"));
        const button = this.element("button", "Continuar", "pld-flow__action");
        button.type = "submit";
        const status = this.element("p", "", "help");
        status.setAttribute("role", "status");
        form.append(button, status);
        form.onsubmit = async event => {
            event.preventDefault();
            if (!this.isCurrent() || button.disabled || !form.reportValidity()) return;
            button.disabled = true;
            try { await this.submit(this.read()); }
            catch (error) { if (this.isCurrent()) status.textContent = sessionErrorMessage(error); }
            finally { button.disabled = false; }
        };
        this.container.append(form);
    }
}