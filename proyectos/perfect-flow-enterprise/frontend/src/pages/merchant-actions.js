import "../styles/index.css";
import Auth from "../components/Auth.js";
import { Title } from "../components/Title.js";
import { TextContent } from "../components/TextContent.js";
import { Headers } from "../components/Headers.js";
import { Modal } from "../components/Modal.js";
import { API_URL } from "../config.js";
import { formatField } from "../utils/ReportFields.js";
import { Inputs } from "../components/Inputs.js";
import { DateInput } from "../components/DateInput.js";
import { getReportPeriodError } from "../utils/ReportDateRange.js";
import { openReportDialog } from "../components/ReportDialog.js";
import { chart } from "../utils/ChartPresentation.js";

/** Muestra conteos del servidor; no los recalcula con una página parcial. */
function AccionesPorTipoChart(data) {
    const counts = data.counts || data.totals || [];
    const series = counts.map(item => ({ label: item._id, total: item.count }));
    return chart("Acciones por tipo", series);
}

/** Acciones del Backoffice: controles y columnas propios de esta página. */
const auth = new Auth();
const alertModal = new Modal();
const titleContainer = document.querySelector("#merchantActionsTitle");
const inputsContainer = document.querySelector("#merchantActionsInputs");
const headersContainer = document.querySelector("#merchantActionsHeaders");
const dataContainer = document.querySelector("#merchantActionsRows");
const chartsContainer = document.querySelector("#merchantActionsCharts");
const searchForm = document.querySelector("#merchantActionsFilters");
const searchButton = document.querySelector("#merchantActionsSearch");
const statusText = document.querySelector("#merchantActionsStatus");
const previousButton = document.querySelector("#merchantActionsPrevious");
const nextButton = document.querySelector("#merchantActionsNext");
const pageText = document.querySelector("#merchantActionsPage");
const initial = new URLSearchParams(window.location.search);
let currentPage = 1;
let appliedFilters = {};
let isLoading = false;

new Title({ text: "Acciones del Backoffice", className: "report__title" }).render(titleContainer);
new TextContent({ parraf: "Acciones registradas con operador, motivo y referencias de la operación.", className: "report__subtitle" }).render(titleContainer);

const clientIdClass = new Inputs({ type: "text", id: "clientId", labelTextContent: "ID de empresa" });
clientIdClass.render(inputsContainer);
const clientIdInput = document.querySelector("#clientId");
clientIdInput.value = initial.get("clientId") || "";

const websiteUsernameIdClass = new Inputs({ type: "text", id: "websiteUsernameId", labelTextContent: "ID del cliente" });
websiteUsernameIdClass.render(inputsContainer);
const websiteUsernameIdInput = document.querySelector("#websiteUsernameId");
websiteUsernameIdInput.value = initial.get("websiteUsernameId") || "";

const operatorClass = new Inputs({ type: "text", id: "operator", labelTextContent: "Operador" });
operatorClass.render(inputsContainer);
const operatorInput = document.querySelector("#operator");
operatorInput.value = initial.get("operator") || "";

const actionClass = new Inputs({ type: "text", id: "action", labelTextContent: "Acción" });
actionClass.render(inputsContainer);
const actionInput = document.querySelector("#action");
actionInput.value = initial.get("action") || "";

const startDateClass = new DateInput({ id: "startDate", labelTextContent: "Fecha inicial" });
startDateClass.render(inputsContainer);
startDateClass.update(initial.get("startDate"));

const endDateClass = new DateInput({ id: "endDate", labelTextContent: "Fecha final" });
endDateClass.render(inputsContainer);
endDateClass.update(initial.get("endDate"));

const headers = [
    "ID de empresa",
    "ID del cliente",
    "Operador",
    "Acción",
    "Motivo",
    "Fecha",
    "ID de solicitud",
    "Detalles",
];
headers.forEach(text => new Headers(text).render(headersContainer));

const readMerchantActionsFilters = () => ({
    clientId: clientIdInput.value.trim(),
    websiteUsernameId: websiteUsernameIdInput.value.trim(),
    operator: operatorInput.value.trim(),
    action: actionInput.value.trim(),
    startDate: startDateClass.readDate(),
    endDate: endDateClass.readDate(),
});

const merchantActionsValidator = (values) => {
    const errors = [];
    if (values.startDate || values.endDate) {
        const dateError = getReportPeriodError(values);
        if (dateError) errors.push(dateError);
    }
    return errors;
};

/** Renderiza columnas explícitas; los valores no se interpolan en HTML. */
const renderMerchantActions = (rows) => {
    dataContainer.replaceChildren();
    if (!rows.length) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 8;
        cell.className = "report__empty";
        cell.textContent = "No se encontraron registros con estos filtros.";
        row.appendChild(cell);
        dataContainer.appendChild(row);
        return;
    }
    rows.forEach(item => {
        const row = document.createElement("tr");
        row.className = "report__row";
        const clientIdCell = document.createElement("td");
        clientIdCell.className = "data__row";
        clientIdCell.textContent = formatField(item.clientId, "clientId");
        row.appendChild(clientIdCell);
        const websiteUsernameIdCell = document.createElement("td");
        websiteUsernameIdCell.className = "data__row";
        websiteUsernameIdCell.textContent = formatField(item.websiteUsernameId, "websiteUsernameId");
        row.appendChild(websiteUsernameIdCell);
        const operatorCell = document.createElement("td");
        operatorCell.className = "data__row";
        operatorCell.textContent = formatField(item.operator || item.operatorName, "operator");
        row.appendChild(operatorCell);
        const actionCell = document.createElement("td");
        actionCell.className = "data__row";
        actionCell.textContent = formatField(item.action, "action");
        row.appendChild(actionCell);
        const reasonCell = document.createElement("td");
        reasonCell.className = "data__row";
        reasonCell.textContent = formatField(item.reason, "reason");
        row.appendChild(reasonCell);
        const occurredAtCell = document.createElement("td");
        occurredAtCell.className = "data__row";
        occurredAtCell.textContent = formatField(item.occurredAt || item.createdAt, "occurredAt");
        row.appendChild(occurredAtCell);
        const requestIdCell = document.createElement("td");
        requestIdCell.className = "data__row";
        requestIdCell.textContent = formatField(item.requestId, "requestId");
        row.appendChild(requestIdCell);
        const detailCell = document.createElement("td");
        const detailButton = document.createElement("button");
        detailButton.type = "button";
        detailButton.className = "table__action";
        detailButton.textContent = "Ver detalles";
        detailButton.addEventListener("click", () => {
            const detail = document.createElement("pre");
            detail.className = "operations-json";
            detail.textContent = JSON.stringify(item, null, 2);
            openReportDialog(document.querySelector("#mainContent"), "Detalle registrado", detail);
        });
        detailCell.appendChild(detailButton);
        row.appendChild(detailCell);
        dataContainer.appendChild(row);
    });
};

/** Consulta acciones del backoffice con parámetros explícitos y manejo local de errores HTTP. */
const fetchMerchantActions = async (page = 1) => {
    if (isLoading) return;
    const errors = merchantActionsValidator(appliedFilters);
    if (errors.length) { alertModal.open(errors[0]); return; }
    const params = new URLSearchParams();
    if (appliedFilters.clientId) params.set("clientId", appliedFilters.clientId);
    if (appliedFilters.websiteUsernameId) params.set("websiteUsernameId", appliedFilters.websiteUsernameId);
    if (appliedFilters.operator) params.set("operator", appliedFilters.operator);
    if (appliedFilters.action) params.set("action", appliedFilters.action);
    if (appliedFilters.startDate) params.set("startDate", appliedFilters.startDate);
    if (appliedFilters.endDate) params.set("endDate", appliedFilters.endDate);
    params.set("page", String(page));
    params.set("limit", "30");
    isLoading = true;
    searchButton.disabled = true;
    previousButton.disabled = true;
    nextButton.disabled = true;
    dataContainer.replaceChildren();
    chartsContainer.replaceChildren();
    statusText.textContent = "Consultando información…";
    try {
        const response = await fetch(`${API_URL}/api/merchant-actions?${params.toString()}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        const result = await response.json();
        if (!response.ok) {
            statusText.textContent = result.message || "No fue posible consultar el reporte.";
            if (response.status === 401) auth.authentication.showLogin();
            alertModal.open(statusText.textContent);
            return;
        }
        if (result.success !== true || !Array.isArray(result.data?.rows)) throw new Error("El reporte recibido no es válido.");
        renderMerchantActions(result.data.rows);
        currentPage = page;
        chartsContainer.appendChild(AccionesPorTipoChart(result.data));
        statusText.textContent = result.data.rows.length ? "Consulta completada." : "Sin registros para estos filtros.";
        const total = Number(result.data.total);
        const limit = Number(result.data.pageSize || result.data.limit) || 30;
        pageText.textContent = `Página ${page} · ${Number.isFinite(total) ? total : result.data.rows.length} registros`;
        previousButton.disabled = page <= 1;
        nextButton.disabled = Number.isFinite(total) ? page * limit >= total : result.data.rows.length < limit;
    } catch (error) {
        console.error("No fue posible consultar el reporte.", error);
        statusText.textContent = error.message;
        alertModal.open(error.message);
    } finally {
        isLoading = false;
        searchButton.disabled = false;
    }
};

auth.protectPage("merchant-actions", async (session) => {
    document.querySelector("#topbarTitle").textContent = "Acciones del Backoffice";
    appliedFilters = readMerchantActionsFilters();
    searchForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (isLoading) return;
        const values = readMerchantActionsFilters();
        const errors = merchantActionsValidator(values);
        if (errors.length) { alertModal.open(errors[0]); return; }
        appliedFilters = values;
        void fetchMerchantActions(1);
    });
    previousButton.addEventListener("click", () => { if (currentPage > 1) void fetchMerchantActions(currentPage - 1); });
    nextButton.addEventListener("click", () => { void fetchMerchantActions(currentPage + 1); });
    await fetchMerchantActions(1);
});
