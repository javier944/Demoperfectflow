import { Inputs } from "../components/Inputs.js";
import { BILLABLE_EVENTS } from "./ReportFields.js";

/** Un mismo selector para reportes y tarifas; las opciones conservan el eventType real. */
export class BillingEventSelect extends Inputs {
    /** Construye el selector de conceptos facturables admitidos por la API. */
    constructor({ id = "eventType", label = "Tipo de evento facturable", includeAll = true } = {}) {
        const options = includeAll ? BILLABLE_EVENTS : BILLABLE_EVENTS.filter((item) => item.value);
        super({
            id,
            labelTextContent: label,
            options,
        });
    }
}
