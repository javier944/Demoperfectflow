import { API_URL } from "../config.js";
import { formatField } from "../utils/ReportFields.js";
import { Headers } from "../components/Headers.js";
import { chart, chartGrid } from "../utils/ChartPresentation.js";
import { DateInput } from "../components/DateInput.js";
import { element } from "../components/element.js";
import { mexicoDates } from "../utils/MexicoDateFormatter.js";

/** Gráfica contactos de la página de la pantalla administrativa. */
function ContactosDeLaPaginaChart(series, note = "") { return chart("Contactos de la página", series, note); }

/** Gráfica contactos por fecha de la pantalla administrativa. */
function ContactosPorFechaChart(series, note = "") { return chart("Contactos por fecha", series, note); }

/**
    * Consulta y exporta contactos recibidos en la Landing.
    * Las funciones de evento son campos flecha para conservar la instancia al pasarlas al DOM.
    * @param {Object} options Contenedor, sesión y acciones explícitas que necesita esta pantalla.
    */
export default class LeadsView {
    constructor({
        mainContent,
        setTitle,
        ensureReportPeriod,
        showError
    }) {
        this.mainContent = mainContent;
        this.setTitle = setTitle;
        this.ensureReportPeriod = ensureReportPeriod;
        this.showError = showError;
    }
    /**
        * Consultar los contactos creados por la landing. La conexión es de solo lectura
        * y se configura en el backend mediante LANDING_READONLY_MONGO_URI.
        */
    renderEnterpriseLeads = async (filters = {}, page = 1) => {
        const selected = {
            startDate: filters.startDate || mexicoDates.dayKey(new Date()),
            endDate: filters.endDate || mexicoDates.dayKey(new Date())
        };
        this.mainContent.replaceChildren();
        this.setTitle("Contactos de la landing", "Solicitudes comerciales recibidas, organizadas por fecha.");
        const controls = this.createLeadsFilters(selected, values => this.renderEnterpriseLeads(values, 1));
        const exportButton = element("button", "button button--secondary", "Exportar contactos a Excel");
        exportButton.type = "button";
        exportButton.addEventListener("click", async () => {
            if (!this.ensureReportPeriod(selected)) {
                return;
            }
            exportButton.disabled = true;
            try {
                const exportQuery = new URLSearchParams();
                exportQuery.set("startDate", selected.startDate.trim());
                exportQuery.set("endDate", selected.endDate.trim());
                const _httpResponse = await fetch(API_URL + `/api/enterprise/leads/export?${exportQuery}`, {
                    method: "GET",
                    headers: {
                        Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`
                    },
                    signal: AbortSignal.timeout(20000)
                });
                if (!_httpResponse.ok) {
                    const _errorData = await _httpResponse.json();
                    const error = new Error(_errorData.message || "No fue posible completar la operación.");
                    error.status = _httpResponse.status;
                    error.code = _errorData.code;
                    error.requestId = _errorData.requestId || _httpResponse.headers.get("x-request-id");
                    error.upstreamRequestId = _errorData.upstreamRequestId;
                    throw error;
                }
                const _responseData = await _httpResponse.blob();
                if (!_responseData.size || !_responseData.type.includes("spreadsheetml")) throw new Error("El servidor no devolvió un archivo Excel válido.");
                const file = _responseData;
                const url = URL.createObjectURL(file);
                const link = element("a");
                link.href = url;
                link.download = "contactos-landing.xlsx";
                document.body.appendChild(link);
                link.click();
                link.remove();
                window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
            } catch (error) {
                this.showError(error);
            } finally {
                exportButton.disabled = false;
            }
        });
        controls.actions.appendChild(exportButton);
        this.mainContent.appendChild(controls.form);
        if (!this.ensureReportPeriod(selected)) {
            return;
        }
        const loading = element("p", "loading", "Consultando contactos...");
        this.mainContent.appendChild(loading);
        try {
            const leadsQuery = new URLSearchParams();
            leadsQuery.set("startDate", selected.startDate.trim());
            leadsQuery.set("endDate", selected.endDate.trim());
            leadsQuery.set("page", String(page));
            leadsQuery.set("limit", "30");
            const _httpResponse2 = await fetch(API_URL + `/api/enterprise/leads?${leadsQuery}`, {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`
                },
                signal: AbortSignal.timeout(20000)
            });
            const _responseData2 = await _httpResponse2.json();
            if (!_httpResponse2.ok) {
                const error = new Error(_responseData2.message || "No fue posible completar la operación.");
                error.status = _httpResponse2.status;
                error.code = _responseData2.code;
                error.requestId = _responseData2.requestId || _httpResponse2.headers.get("x-request-id");
                error.upstreamRequestId = _responseData2.upstreamRequestId;
                throw error;
            }
            if (!_responseData2 || _responseData2.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
            const response = _responseData2;
            loading.remove();
            const {
                rows = [],
                total = 0,
                limit = 30
            } = response.data;
            this.mainContent.appendChild(element("p", "infoText", `${total} contactos en el período. Se muestran ${rows.length} en esta página.`));
            const daily = new Map();
            rows.forEach(lead => {
                const day = mexicoDates.dayKey(lead.createdAt);
                if (day) {
                    daily.set(day, (daily.get(day) || 0) + 1);
                }
            });
            this.mainContent.appendChild(chartGrid(ContactosPorFechaChart(Array.from(daily).sort(([a], [b]) => a.localeCompare(b)).map(([label, total]) => ({
                label,
                total
            })), "Basado en la página consultada, no en todos los contactos."), ContactosDeLaPaginaChart([{
                label: "Registros mostrados",
                total: rows.length
            }, {
                label: "Otros registros del período",
                total: Math.max(0, total - rows.length)
            }], "Total del período devuelto por el servidor.")));
            this.mainContent.appendChild(this.renderLeadsTable(rows));
            const pager = element("div", "report__pagination");
            const previous = element("button", "button button--secondary", "← Anterior");
            const next = element("button", "button button--secondary", "Siguiente →");
            previous.type = next.type = "button";
            previous.disabled = page <= 1;
            next.disabled = page * limit >= total;
            previous.addEventListener("click", () => this.renderEnterpriseLeads(selected, page - 1));
            next.addEventListener("click", () => this.renderEnterpriseLeads(selected, page + 1));
            pager.append(previous, element("span", "report__count", `Página ${page} · ${total} contactos`), next);
            this.mainContent.appendChild(pager);
        } catch (error) {
            loading.remove();
            if (error.code === "LEADS_CONNECTION_REQUIRED") {
                this.mainContent.appendChild(element("p", "notice-info", "Enterprise todavía no tiene configurada la conexión de solo lectura a la base de datos de la landing. Configura LANDING_READONLY_MONGO_URI en el backend de Enterprise."));
                return;
            }
            this.showError(error);
        }
    };
    /* Crea los controles propios de esta pantalla y recoge sus valores al buscar. */
    createLeadsFilters(values, onSearch) {
        const form = document.createElement("form");
        form.className = "filters";
        const startDateClass = new DateInput({
            id: "LeadsView-startDate",
            labelTextContent: "Fecha inicial"
        });
        startDateClass.render(form);
        startDateClass.update(values.startDate);
        const endDateClass = new DateInput({
            id: "LeadsView-endDate",
            labelTextContent: "Fecha final"
        });
        endDateClass.render(form);
        endDateClass.update(values.endDate);
        const actions = document.createElement("div");
        actions.className = "filters__actions";
        const search = document.createElement("button");
        search.type = "submit";
        search.className = "button button--primary";
        search.textContent = "Buscar";
        actions.appendChild(search);
        form.appendChild(actions);
        form.addEventListener("submit", event => {
            event.preventDefault();
            const filters = {
                startDate: startDateClass.readDate(),
                endDate: endDateClass.readDate()
            };
            if (!this.ensureReportPeriod(filters)) return;
            onSearch(filters);
        });
        return {
            form,
            actions
        };
    }
    /* Presenta las columnas explícitas de LeadsTable con texto seguro. */
    renderLeadsTable(rows) {
        const wrapper = document.createElement("div");
        wrapper.className = "report__table-container";
        const table = document.createElement("table");
        table.className = "report__table";
        const heading = table.createTHead().insertRow();
        const headers = ["Nombre", "Correo electrónico", "Teléfono", "Mensaje", "Fecha de creación"];
        headers.forEach(text => new Headers(text).render(heading));
        const body = table.createTBody();
        if (!rows.length) {
            const cell = body.insertRow().insertCell();
            cell.colSpan = 5;
            cell.className = "report__empty";
            cell.textContent = "Sin registros para esta consulta.";
        }
        for (const item of rows) {
            const row = body.insertRow();
            const nameCell = row.insertCell();
            nameCell.className = "data__row";
            nameCell.textContent = formatField(item.name, "name");
            const emailCell = row.insertCell();
            emailCell.className = "data__row";
            emailCell.textContent = formatField(item.email, "email");
            const mobileCell = row.insertCell();
            mobileCell.className = "data__row";
            mobileCell.textContent = formatField(item.mobile, "mobile");
            const messageCell = row.insertCell();
            messageCell.className = "data__row";
            messageCell.textContent = formatField(item.message, "message");
            const createdAtCell = row.insertCell();
            createdAtCell.className = "data__row";
            createdAtCell.textContent = formatField(item.createdAt, "createdAt");
        }
        wrapper.appendChild(table);
        return wrapper;
    }
}
