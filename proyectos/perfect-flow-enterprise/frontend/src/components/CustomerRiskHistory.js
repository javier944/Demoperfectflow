import { API_URL } from "../config.js";
import { openReportDialog } from "./ReportDialog.js";
import { mexicoDates } from "../utils/MexicoDateFormatter.js";

/** Historial de riesgo del cliente seleccionado; consulta únicamente su comercio y su identificador. */
export default class CustomerRiskHistory {
    constructor(customer, currentUser = null) {
        this.currentUser = currentUser;
        this.customer = customer;
        this.page = 1;
    }

    render(container) {
        this.content = document.createElement("section");
        this.content.className = "customer-risk-history";
        openReportDialog(container, "Historial de riesgo · " + this.customer.websiteUsernameId, this.content);
        void this.load();
    }

    /** Consulta la siguiente página; conserva el historial existente si falla una carga posterior. */
    async load() {
        const message = document.createElement("p");
        message.textContent = "Consultando evaluaciones…";
        this.content.appendChild(message);
        const params = new URLSearchParams({ clientId: this.customer.clientId, page: String(this.page) });
        try {
            const response = await fetch(`${API_URL}/api/risk/customers/${encodeURIComponent(this.customer.websiteUsernameId)}/history?${params.toString()}`, {
                method: "GET",
                headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
                signal: AbortSignal.timeout(20000),
            });
            const result = await response.json();
            if (!response.ok) { message.textContent = result.message || "No fue posible consultar el historial."; return; }
            if (result.success !== true || !Array.isArray(result.data?.rows)) throw new Error("El historial recibido no es válido.");
            message.remove();
            this.renderAuthorizations(result.data.authorizations || []);
            for (const record of result.data.rows) {
                const card = document.createElement("article");
                card.className = "risk-alert";
                const heading = document.createElement("h4");
                heading.textContent = `${mexicoDates.format(record.evaluatedAt)} · ${record.previousScore ?? "Sin score"} → ${record.score ?? "Sin score"}`;
                const cause = document.createElement("p");
                cause.textContent = `${record.trigger || "Evaluación"} · Política ${record.evaluation?.policyVersion ?? "Sin versión"} · ${record.evaluation?.status || "Sin estado"}`;
                card.append(heading, cause);
                const score = document.createElement("p");
                score.textContent = `Score bruto: ${record.evaluation?.rawScore ?? record.score ?? "Sin datos"} · Score efectivo: ${record.evaluation?.effectiveScore ?? record.score ?? "Sin datos"}. No representa probabilidad de fraude.`;
                card.appendChild(score);
                for (const rule of record.evaluation?.rules || []) {
                    const detail = document.createElement("p");
                    detail.textContent = `${rule.label} · ${rule.points} puntos · ${rule.explanation || "Sin explicación registrada"}`;
                    card.appendChild(detail);
                }
                this.content.appendChild(card);
            }
            if (!result.data.total && !(result.data.authorizationTotal > 0)) this.content.textContent = "Sin evaluaciones ni autorizaciones registradas todavía.";
            if (this.page * 20 < Math.max(result.data.total, result.data.authorizationTotal || 0)) {
                const more = document.createElement("button");
                more.className = "button button--secondary";
                more.type = "button";
                more.textContent = "Ver más";
                more.addEventListener("click", () => { more.remove(); this.page += 1; void this.load(); });
                this.content.appendChild(more);
            }
        } catch (error) {
            message.textContent = error.message || "No fue posible consultar el historial.";
        }
    }
    /** Expone alcance, autoridad y revocación sin ocultar condiciones previamente detectadas. */
    renderAuthorizations(authorizations) {
        for (const authorization of authorizations) {
            const card = document.createElement("article"); card.className = "risk-alert";
            const labels = { shared_device: "Identificador de dispositivo compartido", shared_ip: "IP de registro o juego compartida", shared_mac: "MAC declarada compartida" };
            const title = document.createElement("h4"); title.textContent = "Autorización de condición · " + (labels[authorization.ruleCode] || authorization.ruleCode);
            const status = document.createElement("p");
            status.textContent = `${authorization.active ? "Activa" : "Revocada"} · Máximo por solicitud: ${authorization.maxAmountCents / 100} ${authorization.currency} · CLABE ${authorization.clabe}`;
            const who = document.createElement("p");
            who.textContent = `${authorization.operator} · ${authorization.role || "Rol no registrado en versión anterior"} · ID ${authorization.userId || "No registrado"} · ${mexicoDates.format(authorization.approvedAt)} · ${authorization.reason}`;
            const scope = document.createElement("p"); scope.textContent = "Sin caducidad automática ni límite oculto de usos. Deben coincidir cliente, cuenta, moneda y configuración de la regla. Las otras reglas siguen aplicándose.";
            const detail = document.createElement("details"); const summary = document.createElement("summary"); summary.textContent = "Ver condiciones y referencia de origen";
            const json = document.createElement("pre"); json.className = "operations-json"; json.textContent = JSON.stringify(authorization, null, 2);
            detail.append(summary, json); card.append(title, status, who, scope, detail);
            if (false && authorization.active && ["admin", "superadmin"].includes(this.currentUser?.role)) {
                const form = document.createElement("form");
                const label = document.createElement("label"); label.textContent = "Motivo para revocar esta autorización";
                const input = document.createElement("input"); input.required = true; input.minLength = 10; input.maxLength = 500; label.append(input);
                const button = document.createElement("button"); button.type = "submit"; button.className = "button button--secondary"; button.textContent = "Revocar autorización";
                const message = document.createElement("p"); message.setAttribute("role", "status"); form.append(label, button, message);
                form.onsubmit = async event => {
                    event.preventDefault(); button.disabled = true;
                    try {
                        const response = await fetch(`${API_URL}/api/risk/authorizations/${encodeURIComponent(authorization.id)}/revoke`, {
                            method: "PATCH", headers: { "Content-Type": "application/json", Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
                            body: JSON.stringify({ reason: input.value }), signal: AbortSignal.timeout(20000)
                        });
                        const result = await response.json();
                        if (!response.ok || result.success !== true) throw new Error(result.message || "No fue posible revocar.");
                        status.textContent = "Revocada. No se aplicará esta excepción a nuevas evaluaciones. El historial de aprobaciones se conserva.";
                        form.remove();
                    } catch (error) { message.textContent = error.message; button.disabled = false; }
                };
                card.appendChild(form);
            }
            this.content.appendChild(card);
        }
    }

}
