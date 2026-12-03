import { Inputs } from "../components/Inputs.js";

/** Selector compartido por los reportes de evidencia; sus valores coinciden con AccountVerification.source. */
export class VerificationSourceSelect extends Inputs {
    /** Ofrece los orígenes del registro, sin presentar una sesión de portal como otro consumo bancario. */
    constructor({ id = "source" } = {}) {
        super({
            id,
            labelTextContent: "Origen",
            options: [
                { value: "", text: "Todos los orígenes" },
                { value: "external_validation", text: "Automática (validate)" },
                { value: "payment_processor", text: "Datos con certeza del procesador" },
                { value: "manual", text: "Verificación manual" },
                { value: "withdrawal", text: "Automática desde retiro" },
            ],
        });
    }
}
