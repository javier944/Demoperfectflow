import { API_URL } from "../config.js";
import { formatField } from "../utils/ReportFields.js";
import { Headers } from "../components/Headers.js";
import { chart, groupValues } from "../utils/ChartPresentation.js";
import { element } from "../components/element.js";

/** Agrupa permisos por estado con los registros recibidos. */
function PermisosPorEstadoChart(rows) { return chart("Permisos por estado", groupValues(rows, row => formatField(row.status, "status"), row => 1), "Datos de la consulta actual."); }

// El idioma solo cambia la presentación: conserva valores de formularios y cuerpos enviados.

/**
    * Presenta consultas, filtros y estados de los reportes sin generar eventos facturables.
    * Las funciones de evento son campos flecha para conservar la instancia al pasarlas al DOM.
    * @param {Object} options Contenedor, sesión y acciones explícitas que necesita esta pantalla.
    */

/** Pantalla ProcessorsView: consulta datos y presenta su resultado; no genera cargos por consultar. */
export default class ProcessorsView {
    constructor({
        mainContent,
        setTitle,
        showError
    }) {
        this.mainContent = mainContent;
        this.setTitle = setTitle;
        this.showError = showError;
    }
    /**
        * Presenta las autorizaciones y acciones administrativas de los procesadores.
        */
    renderProcessors = async () => {
        this.mainContent.replaceChildren();
        this.setTitle("Procesadores autorizados", "Consulta los procesadores que Enterprise habilitó para este comercio.");
        this.mainContent.appendChild(element("p", "infoText", "Las autorizaciones y revocaciones se administran desde Perfect Flow Enterprise."));
        const loading = element("p", "loading", "Consultando permisos...");
        this.mainContent.appendChild(loading);
        try {
            const _httpResponse = await fetch(API_URL + "/api/processors", {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`
                },
                signal: AbortSignal.timeout(20000)
            });
            const _responseData = await _httpResponse.json();
            if (!_httpResponse.ok) {
                const error = new Error(_responseData.message || "No fue posible completar la operación.");
                error.status = _httpResponse.status;
                error.code = _responseData.code;
                error.requestId = _responseData.requestId || _httpResponse.headers.get("x-request-id");
                error.upstreamRequestId = _responseData.upstreamRequestId;
                throw error;
            }
            if (!_responseData || _responseData.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
            const response = _responseData;
            loading.remove();
            const processors = response.data || [];
            const active = processors.filter(processor => processor.status === "active");
            this.mainContent.appendChild(element("p", "infoText", `${active.length} procesadores activos.`));
            this.mainContent.appendChild(PermisosPorEstadoChart(processors));
            this.mainContent.appendChild(this.renderProcessorsTable(processors));
        } catch (error) {
            loading.remove();
            this.showError(error);
        }
    };
    /**
        * Presenta las acciones registradas en la auditoría.
        */
    /* Presenta las columnas explícitas de ProcessorsTable con texto seguro. */
    renderProcessorsTable(rows) {
        const wrapper = document.createElement("div");
        wrapper.className = "report__table-container";
        const table = document.createElement("table");
        table.className = "report__table";
        const heading = table.createTHead().insertRow();
        const headers = ["ID de empresa", "Procesador de pagos", "Estado", "Motivo", "Modificado por", "Última actualización"];
        headers.forEach(text => new Headers(text).render(heading));
        const body = table.createTBody();
        if (!rows.length) {
            const cell = body.insertRow().insertCell();
            cell.colSpan = 6;
            cell.className = "report__empty";
            cell.textContent = "Sin registros para esta consulta.";
        }
        for (const item of rows) {
            const row = body.insertRow();
            const clientIdCell = row.insertCell();
            clientIdCell.className = "data__row";
            clientIdCell.textContent = formatField(item.clientId, "clientId");
            const paymentProcessorCell = row.insertCell();
            paymentProcessorCell.className = "data__row";
            paymentProcessorCell.textContent = formatField(item.paymentProcessor, "paymentProcessor");
            const statusCell = row.insertCell();
            statusCell.className = "data__row";
            statusCell.textContent = formatField(item.status, "status");
            const reasonCell = row.insertCell();
            reasonCell.className = "data__row";
            reasonCell.textContent = formatField(item.reason, "reason");
            const updatedByCell = row.insertCell();
            updatedByCell.className = "data__row";
            updatedByCell.textContent = formatField(item.updatedBy, "updatedBy");
            const updatedAtCell = row.insertCell();
            updatedAtCell.className = "data__row";
            updatedAtCell.textContent = formatField(item.updatedAt, "updatedAt");
        }
        wrapper.appendChild(table);
        return wrapper;
    }
}
