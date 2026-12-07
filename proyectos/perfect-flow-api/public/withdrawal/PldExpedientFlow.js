import { sessionErrorMessage } from "../shared/sessionMessage.js";

const fundsQuestion = "¿Los recursos que utilizas para jugar te pertenecen y actúas por cuenta propia?";
const ownerQuestion = "¿Conoces a un beneficiario controlador distinto de ti?";
const accuracyStatement = "Confirmo que mis datos son verdaderos.";
const privacyStatement = "Confirmo que ya acepté el aviso de privacidad directamente con mi casino.";

/** Solicita solo las declaraciones del titular que el comercio aún necesita. */
export default class PldExpedientFlow {
    constructor(container, summary, submitDeclarations, refresh, isCurrent, profileFlow = null) {
        this.container = container;
        this.summary = summary;
        this.submitDeclarations = submitDeclarations;
        this.refresh = refresh;
        this.isCurrent = isCurrent;
        this.profileFlow = profileFlow;
    }

    element(tag, text = "", className) {
        const node = document.createElement(tag);
        node.textContent = text;
        if (className) node.className = className;
        return node;
    }

    validConsent(consent) {
        return Boolean(consent && typeof consent.version === "string" && consent.version.trim() &&
            typeof consent.text === "string" && consent.text.trim() &&
            consent.privacyNoticeAcceptanceSource === "customer_confirmed_at_merchant");
    }

    checkbox(form, text) {
        const label = this.element("label", "", "rfc-confirmation");
        const input = this.element("input");
        input.type = "checkbox";
        input.required = true;
        label.append(input, this.element("span", text));
        form.append(label);
        return input;
    }

    choice(form, text, name) {
        const label = this.element("label", text, "pld-domicile-field");
        const select = this.element("select");
        select.name = name;
        select.required = true;
        for (const [value, description] of [["", "Selecciona"], ["true", "Sí"], ["false", "No"]]) {
            const option = this.element("option", description); option.value = value; select.append(option);
        }
        label.append(select); form.append(label);
        return select;
    }

    textField(form, text, name, maximum) {
        const label = this.element("label", text, "pld-domicile-field");
        const input = this.element("input");
        input.name = name;
        input.type = "text";
        input.maxLength = maximum;
        input.oninput = () => { input.value = input.value.toLocaleUpperCase("es-MX"); };
        label.append(input); form.append(label);
        return input;
    }

    showDeclarations(consent) {
        const form = this.element("form", "", "pld-flow__panel");
        form.append(this.element("h2", "Completa tu expediente"), this.element("p", consent.text, "help"));
        if (this.summary.declarationsStatus === "review_rejected" || this.summary.withdrawalPld.declarationsStatus === "review_rejected")
            form.append(this.element("p", "El comercio no pudo concluir la revisión anterior. Corrige tus datos si es necesario o comunícate con el comercio. La nueva declaración también se revisará.", "help"));
        const funds = this.choice(form, fundsQuestion, "fundsOwnAndOnOwnBehalf");
        const owner = this.choice(form, ownerQuestion, "knowsBeneficialOwner");
        const details = this.element("div", "", "pld-flow__panel");
        const available = this.choice(details, "¿Tienes datos para identificar a esa persona?", "beneficialOwnerInfoAvailable");
        const data = this.element("div", "", "pld-flow__panel");
        const ownerName = this.textField(data, "Nombre, si lo conoces", "beneficialOwnerName", 200);
        const ownerDetails = this.textField(data, "Otros datos de identificación que conoces", "beneficialOwnerDetails", 500);
        details.append(data); form.append(details);
        const review = this.element("p", "El comercio deberá revisar las declaraciones y la información correspondiente antes de continuar con el retiro.", "help");
        form.append(review);
        const synchronize = () => {
            details.hidden = owner.value !== "true";
            available.disabled = details.hidden;
            data.hidden = details.hidden || available.value !== "true";
            ownerName.disabled = ownerDetails.disabled = data.hidden;
            review.hidden = !(funds.value === "false" || owner.value === "true");
        };
        funds.onchange = owner.onchange = available.onchange = synchronize;
        synchronize();
        this.profileFlow?.appendFields(form);
        form.append(this.element("h3", "Confirma la información"));
        const accurate = this.checkbox(form, accuracyStatement);
        const accepted = this.checkbox(form, privacyStatement);
        const submit = this.element("button", "Confirmar declaraciones", "pld-flow__action");
        submit.type = "submit";
        const result = this.element("p", "", "help");
        result.setAttribute("role", "status");
        form.append(submit, result);
        form.onsubmit = async event => {
            event.preventDefault();
            if (!this.isCurrent() || submit.disabled || !form.reportValidity() ||
                !["true", "false"].includes(funds.value) || !["true", "false"].includes(owner.value) || !accurate.checked || !accepted.checked) return;
            if (owner.value === "true" && (!(["true", "false"].includes(available.value)) || available.value === "true" && !ownerName.value.trim() && !ownerDetails.value.trim())) {
                result.textContent = "Registra los datos del beneficiario controlador de los que dispongas.";
                return;
            }
            const controls = [submit, funds, owner, available, ownerName, ownerDetails, accurate, accepted, ...Object.values(this.profileFlow?.fields || {})];
            const previous = controls.map(control => control.disabled);
            try {
                const profilePayload = this.profileFlow?.read();
                controls.forEach(control => { control.disabled = true; });
                const declaration = {
                    fundsOwnAndOnOwnBehalf: funds.value === "true",
                    knowsBeneficialOwner: owner.value === "true",
                    dataAccurate: true,
                    privacyNoticeAccepted: true,
                    declarationConsentVersion: consent.version
                };
                if (owner.value === "true") {
                    declaration.beneficialOwnerInfoAvailable = available.value === "true";
                    if (declaration.beneficialOwnerInfoAvailable) {
                        declaration.beneficialOwnerName = ownerName.value.trim().toLocaleUpperCase("es-MX");
                        declaration.beneficialOwnerDetails = ownerDetails.value.trim().toLocaleUpperCase("es-MX");
                    }
                }
                if (this.profileFlow) await this.profileFlow.submit(profilePayload);
                if (!this.isCurrent()) return;
                await this.submitDeclarations(declaration);
            } catch (error) {
                if (this.isCurrent()) result.textContent = sessionErrorMessage(error);
            } finally {
                controls.forEach((control, index) => { control.disabled = previous[index]; });
            }
        };
        this.container.append(form);
    }

    showPending() {
        const panel = this.element("section", "", "pld-flow__panel");
        const refresh = this.element("button", "Consultar expediente", "secondary-button");
        refresh.type = "button";
        refresh.onclick = () => {
            if (refresh.disabled || !this.isCurrent()) return;
            refresh.disabled = true;
            return this.refresh();
        };
        const pending = this.summary.withdrawalPld.pending;
        if (pending.includes("declarations") && !this.validConsent(this.summary.declarationConsent)) {
            panel.append(
                this.element("h2", "No pudimos cargar tus declaraciones"),
                this.element("p", "Consulta nuevamente el expediente para responder las declaraciones del titular en esta misma sesión. No se ha registrado tu confirmación.", "help"),
                this.element("h3", "Declaraciones por completar")
            );
            const questions = this.element("ul", "", "help");
            for (const text of [fundsQuestion, ownerQuestion, accuracyStatement, privacyStatement]) {
                questions.append(this.element("li", text));
            }
            panel.append(questions, this.element("p", "No necesitas repetir las verificaciones que ya se completaron. El aviso de privacidad se acepta directamente con tu casino.", "help"));
        } else {
            panel.append(
                this.element("h2", "Estamos revisando tu expediente"),
                this.element("p", pending.includes("declarations_review") ? "El comercio debe revisar la declaración de los recursos o del beneficiario controlador. Tus respuestas están guardadas; no tienes que repetirlas." : "Tu comercio necesita completar o confirmar algunos datos. No tienes que volver a capturarlos aquí.", "help")
            );
        }
        panel.append(refresh);
        this.container.append(panel);
    }

    render() {
        const pending = this.summary.withdrawalPld.pending;
        if (pending.includes("declarations") && this.validConsent(this.summary.declarationConsent)) {
            this.showDeclarations(this.summary.declarationConsent);
        } else {
            this.showPending();
        }
    }
}
