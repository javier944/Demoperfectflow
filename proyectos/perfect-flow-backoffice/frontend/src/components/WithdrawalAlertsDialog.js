import { mexicoDates } from "../utils/MexicoDateFormatter.js";
import { element } from "./element.js";
import { openReportDialog } from "./ReportDialog.js";

const levels = { notify: "Aviso", review: "Revisión", reject: "Rechazo", allow: "Informativa" };
const states = { open: "Pendiente", resolved: "Atendida", acknowledged: "Leída" };

/** Presenta las alertas que el servidor vinculó al retiro seleccionado. */
export default class WithdrawalAlertsDialog {
    constructor(record) {
        this.record = record;
    }

    /** Monta una ficha por alerta y una explicación por regla activada. */
    render(container) {
        const list = element("section", "withdrawal-alerts");
        for (const alert of this.record.alerts) {
            const card = element("article", "withdrawal-alerts__card");
            const rules = (alert.evaluation?.rules || []).filter(rule => rule.state === "triggered");
            const title = rules.map(rule => rule.label).filter(Boolean).join(", ");
            card.append(element("h4", "withdrawal-alerts__title", title || "Alerta registrada"));
            const date = new Date(alert.createdAt);
            const when = alert.createdAt && Number.isFinite(date.getTime())
                ? mexicoDates.format(date) : "Fecha no informada";
            const level = levels[alert.evaluation?.action] || "Sin nivel";
            const state = states[alert.state] || "Sin estado";
            card.append(element("p", "withdrawal-alerts__detail", [when, level, state].join(" · ")));
            for (const rule of rules) {
                if (rule.explanation) card.append(element("p", "withdrawal-alerts__reason", rule.explanation));
            }
            list.append(card);
        }
        return openReportDialog(container, "Alertas del retiro " + this.record.sessionId, list);
    }
}
