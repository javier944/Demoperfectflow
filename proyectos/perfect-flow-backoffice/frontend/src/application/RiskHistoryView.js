import { Inputs } from "../components/Inputs.js";
import { DateInput } from "../components/DateInput.js";
import { Headers } from "../components/Headers.js";
import { API_URL } from "../config.js";
import WithdrawalAlertsDialog from "../components/WithdrawalAlertsDialog.js";
import { openReportDialog } from "../components/ReportDialog.js";
import { element } from "../components/element.js";

/** Reporte permanente de solicitudes y resultados financieros, separado de la caducidad del portal. */
export default class RiskHistoryView {
    constructor() {
        this.page = 1;
        this.websiteUsernameId = "";
        this.filters = {};
    }

    /** Monta el reporte. No calcula totales con datos parciales ni confunde autorización con pago. */
    render = async (container) => {
        this.panel = element("section", "risk-panel");
        container.append(this.panel);
        await this.load();
    };

    /** Consulta registros paginados y conserva el filtro del usuario dentro del comercio autenticado. */
    load = async () => {
        this.panel.replaceChildren(element("h3", "", "Reporte financiero de retiros"));
        this.panel.append(
            element(
                "p",
                "infoText",
                "Historial registrado desde la incorporación de este módulo. Las sesiones antiguas no tienen monto ni resultado financiero reconstruido. Autorizado significa cuenta elegida; pagado requiere confirmación del backend del comercio. La caducidad de la sesión no borra este historial.",
            ),
        );
        const form = element("form", "risk-range");
        const usernameClass = new Inputs({ id: "financialUsername", labelTextContent: "Filtrar por websiteUsernameId" });
        usernameClass.input.value = this.websiteUsernameId;
        const startDateClass = new DateInput({ id: "financialStartDate", labelTextContent: "Desde" });
        startDateClass.update(this.filters.startDate);
        startDateClass.render(form);
        const endDateClass = new DateInput({ id: "financialEndDate", labelTextContent: "Hasta" });
        endDateClass.update(this.filters.endDate);
        endDateClass.render(form);
        const methodClass = new Inputs({
            id: "financialMethod", labelTextContent: "Método",
            options: [{ value: "", text: "Todos" }, { value: "bank_transfer", text: "Transferencia bancaria" }],
        });
        methodClass.input.value = this.filters.method || "";
        methodClass.render(form);
        const statusClass = new Inputs({
            id: "financialStatus", labelTextContent: "Estado",
            options: [
                { value: "", text: "Todos" }, { value: "pending", text: "Pendiente" },
                { value: "review", text: "En revisión" }, { value: "approved", text: "Aprobado por PerfectFlow" },
                { value: "rejected", text: "Rechazado" }, { value: "paid", text: "Pago confirmado" },
                { value: "returned", text: "Devuelto" }, { value: "failed", text: "Fallido" },
                { value: "canceled", text: "Cancelado" },
            ],
        });
        statusClass.input.value = this.filters.status || "";
        statusClass.render(form);
        usernameClass.render(form);
        const search = element("button", "button button--secondary", "Consultar historial");
        search.type = "submit";
        form.append(search);
        form.addEventListener("submit", (event) => {
            event.preventDefault();
            this.websiteUsernameId = usernameClass.input.value.trim();
            this.filters = {
                startDate: startDateClass.readDate(),
                endDate: endDateClass.readDate(),
                method: methodClass.input.value,
                status: statusClass.input.value,
            };
            this.page = 1;
            this.load();
        });
        this.panel.append(form);
        const output = element("div");
        this.panel.append(output);
        output.textContent = "Consultando…";
        try {
            const query = new URLSearchParams();
            query.set("page", String(this.page));
            if (this.filters.startDate) query.set("startDate", this.filters.startDate);
            if (this.filters.endDate) query.set("endDate", this.filters.endDate);
            if (this.filters.method) query.set("method", this.filters.method);
            if (this.filters.status) query.set("status", this.filters.status);
            if (this.websiteUsernameId) query.set("websiteUsernameId", this.websiteUsernameId);
            const httpResponse = await fetch(`${API_URL}/api/risk/withdrawals?${query}`, {
                method: "GET",
                headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
                signal: AbortSignal.timeout(20000),
            });
            const response = await httpResponse.json();
            if (!httpResponse.ok) { output.textContent = response.message || "No fue posible consultar retiros."; return; }
            if (response.success !== true || !Array.isArray(response.data?.rows)) throw new Error("El historial financiero no es válido.");
            output.replaceChildren(
                element(
                    "p",
                    "infoText",
                    `${response.data.total} solicitudes · página ${this.page}`,
                ),
            );
            const totals = response.data.totals;
            if (totals)
                output.append(
                    element(
                        "p",
                        "infoText",
                        "Solicitado: " +
                            this.amount(totals.requested) +
                            " · Pendiente: " +
                            this.amount(totals.pending) +
                            " · Aprobado por PerfectFlow: " + this.amount(totals.approved) + " · Rechazado: " +
                            this.amount(totals.rejected) +
                            " · Pago confirmado: " +
                            this.amount(totals.paid) +
                            " · Sin importe: " +
                            response.data.missingAmounts,
                    ),
                );
            else
                output.append(
                    element(
                        "p",
                        "infoText",
                        "El periodo contiene importes que no se pueden sumar.",
                    ),
                );
            const wrapper = element("div", "withdrawals-table");
            const table = element("table", "withdrawals-table__content");
            const heading = table.createTHead().insertRow();
            for (const label of ["Cliente", "Retiro", "Fecha", "Importe", "Estado", "Cuenta", "Autorizado", "Referencia", "Pago", "Acciones"]) {
                new Headers(label).render(heading);
            }
            const body = table.createTBody();
            for (const record of response.data.rows) {
                const row = body.insertRow();
                const date = value => value ? new Date(value).toLocaleString("es-MX") : "—";
                const customerCell = row.insertCell();
                customerCell.textContent = (record.customerName || "Nombre no informado") + " · " + record.websiteUsernameId;
                const sessionCell = row.insertCell();
                sessionCell.textContent = record.sessionId;
                const createdAtCell = row.insertCell();
                createdAtCell.textContent = date(record.createdAt);
                const amountCell = row.insertCell();
                amountCell.textContent = this.amount(record.amountCents);
                const statusCell = row.insertCell();
                statusCell.textContent = this.statusName(record.status);
                const accountCell = row.insertCell();
                accountCell.textContent = "Transferencia · " + (record.accountLast4 || "Cuenta pendiente");
                const approvedAtCell = row.insertCell();
                approvedAtCell.textContent = date(record.approvedAt);
                const referenceCell = row.insertCell();
                referenceCell.textContent = record.payment?.reference || "—";
                const paidAtCell = row.insertCell();
                paidAtCell.textContent = date(record.payment?.occurredAt);
                const actions = row.insertCell();
                const detail = element("button", "button button--secondary", "Detalle del retiro");
                detail.onclick = () => this.showTimeline(record.sessionId);
                actions.append(detail);
                if (record.alerts?.length) {
                    const button = element("button", "button button--secondary", "Detalles de alerta");
                    button.onclick = () => this.showAlerts(record);
                    actions.append(button);
                } else actions.append(element("span", "withdrawals-table__empty", "Sin alertas"));
            }
            wrapper.append(table);
            output.append(wrapper);
            const previous = element("button", "button button--secondary", "Anterior");
            const next = element("button", "button button--secondary", "Siguiente");
            previous.disabled = this.page <= 1;
            next.disabled = this.page * response.data.limit >= response.data.total;
            previous.addEventListener("click", () => {
                this.page -= 1;
                this.load();
            });
            next.addEventListener("click", () => {
                this.page += 1;
                this.load();
            });
            output.append(previous, next);
        } catch (error) {
            output.textContent = error.message;
        }
    };
    /** Presenta las alertas vinculadas por comercio, usuario y sesión en la API. */
    showAlerts(record) {
        const dialog = new WithdrawalAlertsDialog(record);
        dialog.render(this.panel);
    }
    statusName(status) {
        const names = {
            pending: "Pendiente",
            review: "En revisión",
            approved: "Autorizado",
            rejected: "Rechazado",
            paid: "Pagado",
            returned: "Devuelto",
            failed: "Fallido",
            canceled: "Cancelado",
        };
        return names[status] || status;
    }
    amount(cents) {
        return Number.isFinite(cents)
            ? (cents / 100).toLocaleString("es-MX", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
              })
            : "Sin importe";
    }

    /** Presenta solo acontecimientos persistidos y conserva el vínculo con las alertas del Dashboard. */
    async showTimeline(sessionId) {
        const content = element("section", "", "Consultando el historial…");
        openReportDialog(this.panel, "Detalle del retiro", content);
        try {
            const httpResponse = await fetch(`${API_URL}/api/risk/withdrawals?sessionId=${encodeURIComponent(sessionId)}`, {
                method: "GET",
                headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
                signal: AbortSignal.timeout(20000),
            });
            const response = await httpResponse.json();
            if (!httpResponse.ok) { content.textContent = response.message || "No fue posible consultar el retiro."; return; }
            if (response.success !== true || !Array.isArray(response.data?.rows)) throw new Error("El retiro recibido no es válido.");
            const row = response.data.rows.find((item) => item.sessionId === sessionId);
            if (!row) throw new Error("Ya no está disponible este retiro.");
            const events = [];
            const add = (at, text) => {
                if (at) events.push({ at: new Date(at), text });
            };
            add(row.createdAt, "Solicitud creada");
            const seen = new Set();
            for (const assessment of (row.riskHistory || []).concat([row.risk])) {
                if (!assessment?.evaluatedAt) continue;
                const key = assessment.evaluatedAt + ":" + assessment.fingerprint;
                if (seen.has(key)) continue;
                seen.add(key);
                add(
                    assessment.evaluatedAt,
                    "Evaluación · " +
                        (assessment.score ?? "Sin score") +
                        " · " +
                        (assessment.rules || [])
                            .filter((rule) => rule.state === "triggered")
                            .map((rule) => rule.label)
                            .join(", "),
                );
            }
            add(
                row.review?.decidedAt,
                "Decisión de revisión: " + row.review?.decision + " · " + row.review?.reason,
            );
            add(row.approvedAt, "Cuenta autorizada para el retiro");
            for (const event of row.events || [])
                add(event.occurredAt, event.process + " · " + event.message);
            for (const event of row.payment?.events || [])
                add(
                    event.occurredAt,
                    "Informe del comercio: " +
                        this.statusName(event.status) +
                        " · " +
                        event.reference,
                );
            content.replaceChildren(element("p", "", row.sessionId));
            for (const event of events.sort((a, b) => a.at - b.at))
                content.append(
                    element("p", "", event.at.toLocaleString("es-MX") + " · " + event.text),
                );
            for (const alert of row.alerts || []) {
                const link = element("a", "", "Ver notificación del Dashboard");
                link.href = "dashboard.html?alert=" + encodeURIComponent(alert._id);
                content.append(link);
            }
        } catch (error) {
            content.textContent = error.message;
        }
    }
}
