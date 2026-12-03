import { API_URL } from "../config.js";
import { formatField } from "../utils/ReportFields.js";
import { Headers } from "../components/Headers.js";
import { chart, groupValues } from "../utils/ChartPresentation.js";
import { element } from "../components/element.js";
import { Inputs } from "../components/Inputs.js";

/** Agrupa permisos por estado con los registros recibidos. */
function PermisosPorEstadoChart(rows) { return chart("Permisos por estado", groupValues(rows, row => formatField(row.status, "status"), row => 1), "Datos de la consulta actual."); }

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
        session,
        alertModal,
        showError,
    }) {
        this.mainContent = mainContent;
        this.setTitle = setTitle;
        this.session = session;
        this.alertModal = alertModal;
        this.showError = showError;
    }
    /**
        * Presenta las autorizaciones y acciones administrativas de los procesadores.
        */
    renderProcessors = async (filters = {}) => {
        this.mainContent.replaceChildren();
        this.setTitle("Procesadores autorizados", "Consulta los permisos vigentes antes de crear, suspender o revocar un procesador. Los datos provienen de Perfect Flow API.");
        const searchForm = this.createProcessorsFilters(filters, values => this.renderProcessors({ ...values, searched: true }));
        this.mainContent.appendChild(searchForm.form);
        if (!filters.clientId) {
            this.mainContent.appendChild(element("p", "infoText", "Pulsa Buscar para obtener todos los permisos, o filtra por clientId. Los activos se muestran primero."));
        }
        if (this.session.currentUser.role === "admin") {
            const form = element("form", "adminForm");
            const clientIdClass = new Inputs({
                id: "clientId",
                labelTextContent: "Cliente ID"
            });
            const paymentProcessorClass = new Inputs({
                id: "paymentProcessor",
                labelTextContent: "Procesador"
            });
            const statusClass = new Inputs({
                id: "status",
                labelTextContent: "Estado",
                options: [{
                    value: "active",
                    text: "Autorizar"
                }, {
                    value: "suspended",
                    text: "Suspender"
                }, {
                    value: "revoked",
                    text: "Revocar"
                }]
            });
            const reasonClass = new Inputs({
                id: "reason",
                labelTextContent: "Motivo"
            });
            clientIdClass.render(form);
            paymentProcessorClass.render(form);
            statusClass.render(form);
            reasonClass.render(form);
            const save = element("button", "button button--primary", "Guardar permiso");
            save.type = "submit";
            form.appendChild(save);
            form.addEventListener("submit", async event => {
                event.preventDefault();
                const values = {
                clientId: clientIdClass.input.value.trim(),
                paymentProcessor: paymentProcessorClass.input.value.trim(),
                status: statusClass.input.value.trim(),
                reason: reasonClass.input.value.trim()
            };
                try {
                    const _httpResponse = await fetch(API_URL + "/api/processors", {
                        method: "PUT",
                        headers: {
                            Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`,
                            "Content-Type": "application/json"
                        },
                        body: JSON.stringify(values),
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
                    this.alertModal.open("Se registró el cambio de permiso.");
                    this.renderProcessors({
                        clientId: values.clientId,
                        searched: true
                    });
                } catch (error) {
                    this.showError(error);
                }
            });
            this.mainContent.appendChild(form);
        }
        if (!filters.searched) {
            return;
        }
        const loading = element("p", "loading", "Consultando permisos existentes en Perfect Flow...");
        this.mainContent.appendChild(loading);
        try {
            const processorQuery = new URLSearchParams();
            if (String(filters.clientId || "").trim()) processorQuery.set("clientId", String(filters.clientId).trim());
            const _httpResponse2 = await fetch(API_URL + `/api/processors?${processorQuery}`, {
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
            const processors = response.data instanceof Array ? response.data : response.data?.rows || [];
            const active = processors.filter(item => item.status === "active");
            loading.remove();
            this.mainContent.appendChild(element("p", "infoText", `${active.length} procesadores autorizados. Se incluyen los permisos de configuración para el clientId solicitado cuando corresponda.`));
            this.mainContent.appendChild(PermisosPorEstadoChart(processors));
            this.mainContent.appendChild(this.renderProcessorsTable(Array.from(processors).sort((a, b) => Number(b.status === "active") - Number(a.status === "active"))));
        } catch (error) {
            loading.remove();
            this.showError(error);
        }
    };
    /**
        * Presenta las acciones registradas en la auditoría.
        */
    /* Crea los controles propios de esta pantalla y recoge sus valores al buscar. */
    createProcessorsFilters(values, onSearch) {
        const form = document.createElement("form");
        form.className = "filters";
        const clientIdClass = new Inputs({
            id: "ProcessorsView-clientId",
            type: "text",
            labelTextContent: "ID de empresa"
        });
        clientIdClass.render(form);
        const clientIdInput = clientIdClass.input;
        clientIdInput.value = values.clientId || "";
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
                clientId: clientIdInput.value.trim()
            };
            onSearch(filters);
        });
        return {
            form,
            actions
        };
    }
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
