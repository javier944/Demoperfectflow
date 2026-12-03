import { API_URL } from "../config.js";
import { element } from "../components/element.js";
import { openReportDialog } from "../components/ReportDialog.js";
import { formatProviderText } from "../utils/ReportFields.js";
import { MexicoDateFormatter } from "../utils/MexicoDateFormatter.js";
import "../styles/bank-incidents.css";

const monterreyDates = new MexicoDateFormatter("America/Monterrey");

/** Bandeja técnica del comercio: informativa, nunca aprueba ni bloquea cuentas. */
export default class BankErrorNotificationsView {
    constructor({ canAttend = false } = {}) {
        this.canAttend = canAttend;
        this.page = 1;
        this.loading = false;
    }

    render = async container => {
        this.panel = element("section", "bank-incidents");
        const header = element("div", "bank-incidents__header");
        header.append(element("h2", "", "Errores de validación bancaria"),
            element("p", "", "Timeout y errores de proveedor. Marcar atendida no modifica la operación bancaria."));
        const controls = element("div", "bank-incidents__controls");
        this.state = element("select");
        this.state.setAttribute("aria-label", "Estado administrativo de la notificación");
        for (const [value, label] of [["unread", "No leídas"], ["pending", "Sin atender"], ["attended", "Atendidas"], ["all", "Todas"]]) {
            const option = element("option", "", label); option.value = value; this.state.append(option);
        }
        this.state.onchange = () => { this.page = 1; void this.load(); };
        const refresh = element("button", "button button--secondary", "Actualizar");
        refresh.type = "button";
        refresh.onclick = () => void this.load();
        controls.append(this.state, refresh);
        this.notice = element("p", "bank-incidents__notice", "Consultando errores bancarios…");
        this.notice.setAttribute("role", "status");
        this.output = element("div", "bank-incidents__list");
        const paging = element("div", "bank-incidents__paging");
        this.previous = element("button", "button button--secondary", "Anterior");
        this.next = element("button", "button button--secondary", "Siguiente");
        this.pageLabel = element("span");
        this.previous.type = "button"; this.next.type = "button";
        this.previous.onclick = () => { if (this.page > 1) { this.page--; void this.load(); } };
        this.next.onclick = () => { if (this.page * 20 < this.total) { this.page++; void this.load(); } };
        paging.append(this.previous, this.pageLabel, this.next);
        this.panel.append(header, controls, this.notice, this.output, paging);
        container.append(this.panel);
        await this.load();
        this.timer = window.setInterval(() => {
            if (!this.panel.isConnected) { window.clearInterval(this.timer); return; }
            void this.load();
        }, 30000);
        window.addEventListener("pagehide", () => window.clearInterval(this.timer), { once: true });
    };

    /** Consulta eventos reales, filtrados por el backend al comercio autenticado. */
    load = async () => {
        if (this.loading || !this.panel?.isConnected) return;
        this.loading = true;
        try {
            const query = new URLSearchParams({ page: String(this.page), state: this.state.value });
            const response = await fetch(`${API_URL}/api/monitor/bank-incidents?${query}`, {
                headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
                cache: "no-store", signal: AbortSignal.timeout(15000)
            });
            const body = await response.json();
            if (!response.ok || body.success !== true || !Array.isArray(body.data?.rows)) {
                throw new Error(body.message || "No fue posible leer las alertas bancarias.");
            }
            this.total = Number(body.data.total) || 0;
            this.output.replaceChildren();
            this.notice.textContent = this.total ? `${this.total} alertas para este filtro.` : "No hay alertas en esta bandeja.";
            this.pageLabel.textContent = `Página ${this.page} · ${this.total} alertas`;
            this.previous.disabled = this.page <= 1;
            this.next.disabled = this.page * 20 >= this.total;
            for (const event of body.data.rows) this.renderItem(event);
        } catch (error) {
            this.notice.textContent = formatProviderText(error.message);
        } finally {
            this.loading = false;
        }
    };

    renderItem = event => {
        const box = element("article", "bank-incidents__item");
        const title = element("strong", "", event.code || "Error bancario");
        const when = event.occurredAt ? monterreyDates.format(event.occurredAt) : "Sin fecha";
        const origin = formatProviderText(event.provider, "Origen no indicado");
        const line = element("p", "", `${when} · ${origin} · Cliente ${event.websiteUsernameId || "N/A"}`);
        const message = element("p", "", formatProviderText(event.message, "Sin detalles técnicos."));
        const actions = element("div", "bank-incidents__actions");
        const detail = element("button", "button button--secondary", "Ver detalle");
        detail.type = "button";
        detail.onclick = () => {
            // Lista blanca: nunca mostramos secretos ni el body bancario original.
            const fields = ["eventId", "occurredAt", "clientId", "websiteUsernameId", "code", "message", "provider", "process", "phase",
                "operationId", "requestId", "httpStatus", "durationMs", "acknowledgedBy", "acknowledgedAt", "attendedBy", "attendedAt"];
            const safe = Object.fromEntries(fields.map(field => [field, event[field] ?? null]));
            const pre = element("pre", "bank-incidents__json", formatProviderText(JSON.stringify(safe, null, 2)));
            openReportDialog(this.panel, "Detalle técnico del incidente", pre);
        };
        actions.append(detail);
        if (this.canAttend) {
            if (!event.acknowledgedAt) {
                const read = element("button", "button button--secondary", "Marcar como leída");
                read.type = "button";
                read.onclick = () => void this.mark(event, "acknowledge", read);
                actions.append(read);
            }
            if (!event.attendedAt) {
                const attended = element("button", "button button--primary", "Marcar como atendida");
                attended.type = "button";
                attended.onclick = () => void this.mark(event, "attend", attended);
                actions.append(attended);
            }
        }
        box.append(title, line, message, actions);
        this.output.append(box);
    };

    mark = async (event, action, button) => {
        button.disabled = true;
        try {
            const response = await fetch(`${API_URL}/api/monitor/bank-incidents/${encodeURIComponent(event.eventId)}/${action}`, {
                method: "PATCH", headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
                signal: AbortSignal.timeout(15000)
            });
            const body = await response.json();
            if (!response.ok || body.success !== true) throw new Error(body.message || "No se guardó la atención.");
            this.notice.textContent = "Atención registrada sin modificar el estado bancario.";
            await this.load();
        } catch (error) {
            this.notice.textContent = formatProviderText(error.message);
            button.disabled = false;
        }
    };
}
