import "../styles/index.css";
import "../styles/api-errors.css";
import Auth from "../components/Auth.js";
import { Title } from "../components/Title.js";
import { TextContent } from "../components/TextContent.js";
import { Headers } from "../components/Headers.js";
import { Modal } from "../components/Modal.js";
import { API_URL } from "../config.js";
import { openReportDialog } from "../components/ReportDialog.js";
import { element } from "../components/element.js";
import { formatProviderText } from "../utils/ReportFields.js";

/** Barras verticales accesibles. Los valores proceden de todos los incidentes del período, no solo de la página. */
function ErroresApiPorCodigoChart(data, groupBy = "day") {
    const analytics = data.analytics || {};
    const groups = {
        day: { title: "Errores por fecha", key: "byDay" },
        code: { title: "Errores por código real", key: "byCode" },
        provider: { title: "Errores por proveedor", key: "byProvider" },
        client: { title: "Errores por comercio", key: "byClient" },
        process: { title: "Errores por módulo", key: "byProcess" },
    };
    const option = groups[groupBy] || groups.day;
    const section = element("section", "error-report__chart");
    section.appendChild(element("h3", "error-report__chart-title", option.title));
    const rows = (analytics[option.key] || []).slice(0, groupBy === "day" ? 31 : 15);
    const maximum = rows.reduce((total, row) => Math.max(total, Number(row.count) || 0), 1);
    const plot = element("div", "error-report__plot");
    if (!rows.length) plot.append(element("p", "infoText", "No hay errores para el período seleccionado."));
    for (const item of rows) {
        const count = Number(item.count) || 0;
        const name = groupBy === "provider" ? formatProviderText(item._id) : String(item._id ?? "Sin dato");
        const bar = element("div", "error-report__column");
        const value = element("strong", "error-report__value", count.toLocaleString("es-MX"));
        const rail = element("div", "error-report__rail");
        const fill = element("div", "error-report__fill");
        fill.style.height = `${Math.max(3, (count / maximum) * 160)}px`;
        rail.append(fill);
        const label = element("span", "error-report__axis", groupBy === "day" ? name.slice(5) : name);
        bar.title = `${name}: ${count} incidentes`;
        bar.setAttribute("role", "img");
        bar.setAttribute("aria-label", bar.title);
        bar.append(value, rail, label);
        plot.append(bar);
    }
    section.append(plot, element("p", "error-report__note",
        "Cada barra muestra el número de incidentes únicos. Los errores HTTP repetidos del mismo intento se conservan en la tabla técnica."));
    return section;
}

/** Reporte de errores reales de ProcessEvent. Los filtros se aplican en MongoDB, no a una página aislada. */
export class ApiErrorsReport {
    constructor() {
        this.auth = new Auth();
        this.alert = new Modal();
        this.form = document.querySelector("#apiErrorsFilters");
        this.inputs = document.querySelector("#apiErrorsInputs");
        this.rows = document.querySelector("#apiErrorsRows");
        this.charts = document.querySelector("#apiErrorsCharts");
        this.kpis = document.querySelector("#apiErrorsKpis");
        this.groupBy = document.querySelector("#apiErrorsGroupBy");
        this.status = document.querySelector("#apiErrorsStatus");
        this.search = document.querySelector("#apiErrorsSearch");
        this.previous = document.querySelector("#apiErrorsPrevious");
        this.next = document.querySelector("#apiErrorsNext");
        this.pageText = document.querySelector("#apiErrorsPage");
        this.page = 1;
        this.pageRows = [];
        this.loading = false;
        this.analytics = null;
        this.initial = new URLSearchParams(location.search);
        this.fields = {};
    }

    field = (parent, key, text, type = "text", advanced = false) => {
        const label = document.createElement("label");
        label.className = "error-report__field";
        label.textContent = text;
        const input = document.createElement(type === "select" ? "select" : "input");
        if (type !== "select") input.type = type;
        input.id = `apiErrors_${key}`;
        input.name = key;
        input.value = this.initial.get(key) || "";
        if (type === "select") input.append(new Option("Todos", ""));
        label.append(input);
        parent.append(label);
        this.fields[key] = input;
        return input;
    };

    /** Los catálogos se llenan con códigos/proveedores/estados que realmente hay en la base. */
    options = (input, values) => {
        const selected = input.value || this.initial.get(input.name) || "";
        input.replaceChildren(new Option("Todos", ""));
        for (const value of values || []) {
            input.append(new Option(input.name === "provider" ? formatProviderText(value) : String(value), String(value)));
        }
        if (Array.from(input.options).some(option => option.value === selected)) input.value = selected;
    };

    render = async () => {
        new Title({ text: "Análisis global de errores", className: "report__title" }).render(document.querySelector("#apiErrorsTitle"));
        new TextContent({ parraf: "Incidentes técnicos de PerfectFlow por fecha, cliente, código real, proveedor y módulo. No confunde rechazo bancario con error técnico.", className: "report__subtitle" }).render(document.querySelector("#apiErrorsTitle"));
        this.inputs.classList.add("error-report__filters");
        this.field(this.inputs, "startDate", "Fecha inicial", "date");
        this.field(this.inputs, "endDate", "Fecha final", "date");
        const client = this.field(this.inputs, "clientId", "Cliente / comercio (ID)");
        const suggestions = document.createElement("datalist");
        suggestions.id = "apiErrorsClients";
        client.setAttribute("list", suggestions.id);
        this.inputs.append(suggestions);
        this.suggestions = suggestions;
        this.field(this.inputs, "code", "Error real", "select");
        this.field(this.inputs, "provider", "Proveedor", "select");
        this.field(this.inputs, "status", "Estado técnico", "select");
        this.field(this.inputs, "process", "Módulo / origen", "select");
        const details = document.createElement("details");
        details.className = "error-report__advanced";
        const summary = document.createElement("summary");
        summary.textContent = "Filtros avanzados";
        const container = document.createElement("div");
        container.className = "error-report__filters";
        this.field(container, "websiteUsernameId", "ID del cliente del comercio");
        this.field(container, "httpStatus", "Código HTTP", "select");
        this.field(container, "reference", "Referencia de operación");
        this.field(container, "requestId", "Request ID exacto");
        const repeated = this.field(container, "recurrentOnly", "Solo códigos recurrentes", "select");
        this.options(repeated, ["true"]);
        const labels = repeated.options;
        if (labels[1]) labels[1].textContent = "Tres incidentes o más";
        details.append(summary, container);
        this.form.insertBefore(details, this.form.querySelector(".error-report__actions"));
        this.headers = ["Fecha y hora", "Cliente", "Código real", "Proveedor", "Módulo", "Estado", "HTTP", "Mensaje", "Detalle"];
        const headers = document.querySelector("#apiErrorsHeaders");
        headers.replaceChildren();
        this.headers.forEach(text => new Headers(text).render(headers));
        this.form.addEventListener("submit", event => { event.preventDefault(); void this.load(1); });
        this.previous.addEventListener("click", () => { if (this.page > 1) void this.load(this.page - 1); });
        this.next.addEventListener("click", () => { void this.load(this.page + 1); });
        this.groupBy.addEventListener("change", () => this.showChart());
        document.querySelector("#apiErrorsClear").addEventListener("click", () => {
            Object.values(this.fields).forEach(input => { input.value = ""; });
            this.groupBy.value = "day";
            void this.load(1);
        });
        document.querySelector("#apiErrorsExport").addEventListener("click", () => this.exportPage());
        await this.load(1);
    };

    readFilters = () => {
        const data = {};
        for (const [key, input] of Object.entries(this.fields)) {
            const value = String(input.value || "").trim();
            if (value) data[key] = value;
        }
        return data;
    };

    /** El backend valida las fechas; la pantalla evita intervalos evidentemente invertidos. */
    load = async (page = 1) => {
        if (this.loading) return;
        const filters = this.readFilters();
        if (filters.startDate && filters.endDate && filters.startDate > filters.endDate) {
            this.alert.open("La fecha inicial no puede ser posterior a la final.");
            return;
        }
        const params = new URLSearchParams({ ...filters, page: String(page), analytics: "1" });
        this.loading = true;
        this.search.disabled = true;
        this.previous.disabled = true;
        this.next.disabled = true;
        this.status.textContent = "Consultando el registro central de errores…";
        try {
            const response = await fetch(`${API_URL}/api/api-errors?${params}`, {
                method: "GET", cache: "no-store",
                headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
                signal: AbortSignal.timeout(20000)
            });
            const result = await response.json();
            if (!response.ok || result.success !== true || !Array.isArray(result.data?.rows)) {
                if (response.status === 401) this.auth.authentication.showLogin();
                throw new Error(result.message || "Respuesta de errores no válida.");
            }
            this.page = page;
            this.pageRows = result.data.rows;
            this.analytics = result.data.analytics || {};
            this.showTable(this.pageRows);
            this.showChart();
            this.showKpis(result.data);
            this.fillFilters(result.data.filterOptions);
            const total = Number(result.data.total) || 0;
            const limit = Number(result.data.pageSize) || 30;
            this.pageText.textContent = `Página ${page} · ${total.toLocaleString("es-MX")} registros técnicos`;
            this.previous.disabled = page <= 1;
            this.next.disabled = page * limit >= total;
            this.status.textContent = total ? "Consulta completada. Gráfica calculada sobre todo el período filtrado." : "Sin errores para los filtros seleccionados.";
        } catch (error) {
            console.error("API_ERRORS_REPORT_FAILED", { message: error.message });
            this.status.textContent = formatProviderText(error.message);
            this.alert.open(this.status.textContent);
        } finally {
            this.loading = false;
            this.search.disabled = false;
        }
    };

    fillFilters = (values = {}) => {
        if (!values) return;
        for (const [key, list] of Object.entries({ code: values.codes, provider: values.providers,
            status: values.statuses, process: values.processes, httpStatus: values.httpStatuses })) {
            this.options(this.fields[key], list || []);
        }
        const choices = (values.clients || []).map(value => new Option(value, value));
        this.suggestions.replaceChildren(...choices);
    };

    showKpis = (data) => {
        const analytics = this.analytics || {};
        const items = [
            ["Incidentes únicos", analytics.incidentTotal ?? data.total],
            ["Registros técnicos", data.total],
            ["Comercios afectados", analytics.affectedClients ?? 0],
            ["Códigos recurrentes", analytics.recurrentCodes ?? 0],
        ];
        this.kpis.replaceChildren();
        for (const [label, count] of items) {
            const box = document.createElement("div");
            box.className = "error-report__kpi";
            const name = document.createElement("small"); name.textContent = label;
            const number = document.createElement("strong"); number.textContent = Number(count).toLocaleString("es-MX");
            box.append(name, number); this.kpis.append(box);
        }
    };

    showChart = () => {
        if (!this.analytics) return;
        this.charts.replaceChildren(ErroresApiPorCodigoChart({ analytics: this.analytics }, this.groupBy.value));
    };

    showTable = rows => {
        this.rows.replaceChildren();
        if (!rows.length) {
            const tr = document.createElement("tr"), td = document.createElement("td");
            td.colSpan = this.headers.length; td.textContent = "Sin registros para el período.";
            tr.append(td); this.rows.append(tr); return;
        }
        for (const event of rows) {
            const tr = document.createElement("tr"); tr.className = "report__row";
            const date = event.occurredAt ? new Date(event.occurredAt).toLocaleString("es-MX", { timeZone: "America/Monterrey" }) : "Sin fecha";
            const values = [date, `${event.clientId || "Sin cliente"}${event.websiteUsernameId ? " · " + event.websiteUsernameId : ""}`,
                event.code, formatProviderText(event.provider, "N/A"), event.process, event.status, event.httpStatus ?? "N/A", formatProviderText(event.message, "")];
            values.forEach((value, index) => {
                const td = document.createElement("td");
                td.textContent = String(value ?? "");
                if (index === 2) td.className = "error-report__code";
                if (index === 7) td.className = "error-report__message";
                tr.append(td);
            });
            const cell = document.createElement("td"), button = document.createElement("button");
            button.type = "button"; button.className = "table__action"; button.textContent = "Ver detalle";
            button.addEventListener("click", () => {
                const pre = document.createElement("pre"); pre.className = "operations-json";
                pre.textContent = formatProviderText(JSON.stringify(event, null, 2));
                openReportDialog(document.querySelector("#mainContent"), "Error real · " + event.code, pre);
            });
            cell.append(button); tr.append(cell); this.rows.append(tr);
        }
    };

    /** Descarga solo esta página y neutraliza fórmulas si se abre el CSV en Excel. */
    exportPage = () => {
        if (!this.pageRows.length) { this.alert.open("No hay registros en esta página."); return; }
        const fields = ["occurredAt", "clientId", "websiteUsernameId", "code", "message", "provider", "process", "status", "httpStatus", "requestId", "operationId", "durationMs"];
        const escape = value => {
            let text = String(value ?? "");
            if (/^[\s]*[=+@-]/.test(text)) text = "'" + text;
            return `"${text.replaceAll('"', '""')}"`;
        };
        const csvValue = (row, key) => ["message", "provider"].includes(key) ? formatProviderText(row[key], "") : row[key];
        const csv = "\uFEFF" + [fields.join(","), ...this.pageRows.map(row => fields.map(key => escape(csvValue(row, key))).join(","))].join("\r\n");
        const link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
        link.download = `perfectflow-errores-pagina-${this.page}.csv`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    };
}

const report = new ApiErrorsReport();
report.auth.protectPage("api-errors", async () => {
    document.querySelector("#topbarTitle").textContent = "Reporte global de errores";
    await report.render();
});
