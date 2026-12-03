import { API_URL } from "../config.js";
import { Headers } from "./Headers.js";
import { formatField } from "../utils/ReportFields.js";
import { confirmReportAction } from "./ReportDialog.js";

/** Conserva la acción administrativa de cierre mensual y su historial de resultados. */
export default class MonthlyBilling {
    constructor({ alertModal }) {
        this.alertModal = alertModal;
    }

    render(container) {
        const title = document.createElement("h3");
        title.textContent = "Últimos cierres mensuales e incidencias";
        this.runButton = document.createElement("button");
        this.runButton.type = "button";
        this.runButton.className = "button button--secondary";
        this.runButton.textContent = "Cerrar el mes anterior para todos los comercios";
        this.runButton.addEventListener("click", this.run);
        this.status = document.createElement("p");
        this.status.className = "infoText";
        this.status.setAttribute("role", "status");
        const wrapper = document.createElement("div");
        wrapper.className = "report__table-container";
        const table = document.createElement("table");
        table.className = "report__table";
        const heading = table.createTHead().insertRow();
        const headers = ["Empresa", "Desde", "Hasta", "Estado", "Código", "Mensaje", "Fecha", "Hora"];
        headers.forEach(text => new Headers(text).render(heading));
        this.rows = table.createTBody();
        wrapper.appendChild(table);
        container.append(title, this.runButton, this.status, wrapper);
        void this.load();
    }

    /** Consulta los cierres persistidos; abrir la pantalla nunca ejecuta una liquidación. */
    async load() {
        this.status.textContent = "Consultando cierres…";
        try {
            const response = await fetch(`${API_URL}/api/enterprise/billing/monthly-jobs`, {
                method: "GET",
                headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
                signal: AbortSignal.timeout(20000),
            });
            const result = await response.json();
            if (!response.ok) { this.status.textContent = result.message || "No fue posible consultar los cierres."; return; }
            if (result.success !== true || !Array.isArray(result.data)) throw new Error("El historial de cierres no es válido.");
            this.rows.replaceChildren();
            for (const item of result.data) {
                const row = this.rows.insertRow();
                const clientCell = row.insertCell();
                clientCell.textContent = formatField(item.clientId, "clientId");
                const startCell = row.insertCell();
                startCell.textContent = formatField(item.startDate, "startDate");
                const endCell = row.insertCell();
                endCell.textContent = formatField(item.endDate, "endDate");
                const stateCell = row.insertCell();
                stateCell.textContent = formatField(item.status, "status");
                const codeCell = row.insertCell();
                codeCell.textContent = formatField(item.code, "code");
                const messageCell = row.insertCell();
                messageCell.textContent = formatField(item.message, "message");
                const dateCell = row.insertCell();
                dateCell.textContent = formatField(item.date, "date");
                const timeCell = row.insertCell();
                timeCell.textContent = formatField(item.time, "time");
            }
            this.status.textContent = result.data.length ? `${result.data.length} resultados registrados.` : "No hay cierres registrados.";
        } catch (error) {
            this.status.textContent = error.message;
        }
    }

    /** Ejecuta la acción existente una sola vez y consulta sus resultados después de recibir respuesta. */
    run = async () => {
        if (this.runButton.disabled) return;
        if (!await confirmReportAction("Ejecutar cierres mensuales", "¿Ejecutar los cierres comerciales del mes anterior? Los períodos cerrados no se duplicarán.")) return;
        this.runButton.disabled = true;
        try {
            const response = await fetch(`${API_URL}/api/enterprise/billing/run-monthly`, {
                method: "POST",
                headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`, "Content-Type": "application/json" },
                body: JSON.stringify({}),
                signal: AbortSignal.timeout(20000),
            });
            const result = await response.json();
            if (!response.ok) { this.alertModal.open(result.message || "No fue posible ejecutar los cierres."); return; }
            if (result.success !== true || !Array.isArray(result.data?.results)) throw new Error("No se pudo confirmar el resultado de los cierres. Consulta el historial antes de repetir.");
            const closed = result.data.results.filter(item => item.status === "closed").length;
            const failed = result.data.results.filter(item => item.status === "error").length;
            this.alertModal.open(`Cierres procesados: ${closed}. Pendientes de revisión: ${failed}.`);
            await this.load();
        } catch (error) {
            this.alertModal.open(error.message);
        } finally {
            this.runButton.disabled = false;
        }
    };
}
