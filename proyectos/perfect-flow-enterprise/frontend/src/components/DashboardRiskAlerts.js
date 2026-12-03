import { element } from "./element.js";

const ALERT_STATES = {
    open: "Abierta",
    acknowledged: "Leída",
    resolved: "Atendida",
};
const RISK_LEVELS = {
    allow: "Informativo",
    notify: "Aviso",
    review: "Revisión requerida",
    reject: "Restrictivo",
};
const VISIBLE_ALERTS = 2;

export class DashboardRiskAlerts {
    constructor() {
        this.heading = element("h2", "dashboard-risk__title", "Alertas de riesgo");
        this.heading.id = "dashboardRiskTitle";
        this.status = element("p", "dashboard-risk__status");
        this.status.setAttribute("role", "status");
        this.list = element("ul", "dashboard-risk__list");
    }

    render(container) {
        const header = element("div", "dashboard-risk__header");
        header.append(this.heading, this.status);
        container.append(header, this.list);
        container.hidden = false;
    }

    update({ rows = [], total, loading = false, error = "" }) {
        const visible = rows.slice(0, VISIBLE_ALERTS);
        this.list.replaceChildren(...visible.map(alert => this.createAlert(alert)));

        if (loading) {
            this.status.textContent = "Consultando alertas de riesgo…";
        } else if (error) {
            this.status.textContent = error;
        } else if (visible.length === 0) {
            this.status.textContent = "No hay alertas de riesgo para los filtros seleccionados.";
        } else {
            this.status.textContent = Number.isInteger(total) && total > visible.length
                ? `Mostrando ${visible.length} de ${total} alertas del período`
                : `${visible.length} ${visible.length === 1 ? "alerta" : "alertas"} del período`;
        }
    }

    createAlert(alert) {
        const evaluation = alert.evaluation;
        const action = evaluation?.action;
        const rules = (evaluation?.rules || []).filter(rule => rule.state === "triggered");
        const title = rules.map(rule => rule.label).filter(Boolean).join(" · ")
            || (alert.noticeType === "first_deposit" ? "Primer depósito" : alert.operationType === "identity" ? "Identidad PLD" : alert.operationType === "registration" ? "Registro de usuario" : "Alerta de riesgo");
        const reasons = rules.map(rule => rule.explanation).filter(Boolean);
        const reason = [...new Set(reasons)].join(" · ") || alert.message
            || evaluation?.customerMessage || "Sin motivo registrado.";
        const state = ALERT_STATES[alert.state] || "Estado no informado";
        const riskLevel = alert.riskLevel || RISK_LEVELS[action];
        const badge = element("span", "dashboard-risk__badge", riskLevel ? `${state} · ${riskLevel}` : state);
        if (action === "review" || action === "reject") badge.dataset.level = action;

        const item = element("li", "dashboard-risk__item");
        const body = element("p", "dashboard-risk__reason");
        body.append(element("strong", "", "Motivo: "), document.createTextNode(reason));
        item.append(badge, element("h3", "dashboard-risk__name", title), body);
        return item;
    }
}
