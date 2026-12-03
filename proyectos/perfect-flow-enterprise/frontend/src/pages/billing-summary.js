import "../styles/index.css";
import Auth from "../components/Auth.js";
import { Title } from "../components/Title.js";
import { TextContent } from "../components/TextContent.js";
import { Headers } from "../components/Headers.js";
import { Modal } from "../components/Modal.js";
import { API_URL } from "../config.js";
import { formatField, eventLabel } from "../utils/ReportFields.js";
import { Inputs } from "../components/Inputs.js";
import { DateInput } from "../components/DateInput.js";
import { getReportPeriodError } from "../utils/ReportDateRange.js";
import { chartGrid, chart, groupValues } from "../utils/ChartPresentation.js";
import MonthlyBilling from "../components/MonthlyBilling.js";

/** Cantidad de eventos por servicio; estos valores no representan dinero. */
function FacturacionPorServicioChart(rows) {
    return chart("Eventos por tipo de servicio", rows.map(row => ({ label: eventLabel(row.eventType), total: row.quantity })), "Cantidades de eventos.");
}

/** Importes comerciales agregados por el backend y conservados en su moneda de facturación. */
function ImportePorEmpresaChart(rows) {
    return chart("Importe por empresa", rows.map(row => ({ label: row.clientId, total: row.amountUsd })), "Puede haber importes pendientes si falta una tarifa o tipo de cambio.");
}

/** Distribución informativa de eventos según el estado recibido. */
function EventosPorCobroChart(rows) {
    return chart("Eventos por estado de cobro", groupValues(rows, row => formatField(row.status, "status"), row => row.quantity));
}

/** Reúne las tres gráficas independientes de facturación. */
function ResumenFacturacionChart(data) {
    return chartGrid(FacturacionPorServicioChart(data.rows), ImportePorEmpresaChart(data.totals?.byClient || []), EventosPorCobroChart(data.rows));
}

/** Facturación por empresa: controles y columnas propios de esta página. */
const auth = new Auth();
const alertModal = new Modal();
const titleContainer = document.querySelector("#billingSummaryTitle");
const inputsContainer = document.querySelector("#billingSummaryInputs");
const headersContainer = document.querySelector("#billingSummaryHeaders");
const dataContainer = document.querySelector("#billingSummaryRows");
const chartsContainer = document.querySelector("#billingSummaryCharts");
const searchForm = document.querySelector("#billingSummaryFilters");
const searchButton = document.querySelector("#billingSummarySearch");
const statusText = document.querySelector("#billingSummaryStatus");
const previousButton = document.querySelector("#billingSummaryPrevious");
const nextButton = document.querySelector("#billingSummaryNext");
const pageText = document.querySelector("#billingSummaryPage");
const initial = new URLSearchParams(window.location.search);
let currentPage = 1;
let appliedFilters = {};
let isLoading = false;

new Title({ text: "Facturación por empresa", className: "report__title" }).render(titleContainer);
new TextContent({ parraf: "Cantidades e importes comerciales calculados por el servidor.", className: "report__subtitle" }).render(titleContainer);

const startDateClass = new DateInput({ id: "startDate", labelTextContent: "Fecha inicial" });
startDateClass.render(inputsContainer);
startDateClass.update(initial.get("startDate"));

const endDateClass = new DateInput({ id: "endDate", labelTextContent: "Fecha final" });
endDateClass.render(inputsContainer);
endDateClass.update(initial.get("endDate"));

const clientIdClass = new Inputs({ type: "text", id: "clientId", labelTextContent: "ID de empresa" });
clientIdClass.render(inputsContainer);
const clientIdInput = document.querySelector("#clientId");
clientIdInput.value = initial.get("clientId") || "";

const headers = [
    "ID de empresa",
    "Tipo de evento",
    "Concepto facturable",
    "Operaciones",
    "Cantidad",
    "Importe",
    "Eventos sin tarifa",
];
headers.forEach(text => new Headers(text).render(headersContainer));

const readBillingSummaryFilters = () => ({
    startDate: startDateClass.readDate(),
    endDate: endDateClass.readDate(),
    clientId: clientIdInput.value.trim(),
});

const billingSummaryValidator = (values) => {
    const errors = [];
    if (!values.startDate) errors.push("La fecha inicial es requerida.");
    if (!values.endDate) errors.push("La fecha final es requerida.");
    if (values.startDate && values.endDate) {
        const dateError = getReportPeriodError(values);
        if (dateError) errors.push(dateError);
    }
    return errors;
};

/** Renderiza columnas explícitas; los valores no se interpolan en HTML. */
const renderBillingSummary = (rows) => {
    dataContainer.replaceChildren();
    if (!rows.length) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 7;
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
        const eventTypeCell = document.createElement("td");
        eventTypeCell.className = "data__row";
        eventTypeCell.textContent = formatField(item.eventType, "eventType");
        row.appendChild(eventTypeCell);
        const billingConceptCell = document.createElement("td");
        billingConceptCell.className = "data__row";
        billingConceptCell.textContent = formatField(item.billingConcept, "billingConcept");
        row.appendChild(billingConceptCell);
        const operationsCell = document.createElement("td");
        operationsCell.className = "data__row";
        operationsCell.textContent = formatField(item.operations, "operations");
        row.appendChild(operationsCell);
        const quantityCell = document.createElement("td");
        quantityCell.className = "data__row";
        quantityCell.textContent = formatField(item.quantity, "quantity");
        row.appendChild(quantityCell);
        const amountUsdCell = document.createElement("td");
        amountUsdCell.className = "data__row";
        amountUsdCell.textContent = formatField(item.amountUsd, "amountUsd");
        row.appendChild(amountUsdCell);
        const unpricedEventsCell = document.createElement("td");
        unpricedEventsCell.className = "data__row";
        unpricedEventsCell.textContent = formatField(item.unpricedEvents, "unpricedEvents");
        row.appendChild(unpricedEventsCell);
        dataContainer.appendChild(row);
    });
};

/** Consulta facturación por empresa con parámetros explícitos y manejo local de errores HTTP. */
const fetchBillingSummary = async (page = 1) => {
    if (isLoading) return;
    const errors = billingSummaryValidator(appliedFilters);
    if (errors.length) { alertModal.open(errors[0]); return; }
    const params = new URLSearchParams();
    if (appliedFilters.startDate) params.set("startDate", appliedFilters.startDate);
    if (appliedFilters.endDate) params.set("endDate", appliedFilters.endDate);
    if (appliedFilters.clientId) params.set("clientId", appliedFilters.clientId);
    isLoading = true;
    searchButton.disabled = true;
    previousButton.disabled = true;
    nextButton.disabled = true;
    dataContainer.replaceChildren();
    chartsContainer.replaceChildren();
    statusText.textContent = "Consultando información…";
    try {
        const response = await fetch(`${API_URL}/api/enterprise/billing/summary?${params.toString()}`, {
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
        renderBillingSummary(result.data.rows);
        currentPage = page;
        chartsContainer.appendChild(ResumenFacturacionChart(result.data));
        statusText.textContent = result.data.rows.length ? "Consulta completada." : "Sin registros para estos filtros.";
        const totals = result.data.totals || {};
        statusText.textContent = `Eventos: ${totals.events ?? 0} · Cantidad: ${totals.quantity ?? 0} · Importe: ${formatField(totals.amountUsd, "amountUsd")} · Sin tarifa: ${totals.unpricedEvents ?? 0}.`;
        pageText.textContent = `${result.data.rows.length} registros`;
    } catch (error) {
        console.error("No fue posible consultar el reporte.", error);
        statusText.textContent = error.message;
        alertModal.open(error.message);
    } finally {
        isLoading = false;
        searchButton.disabled = false;
    }
};

auth.protectPage("billing-summary", async (session) => {
    document.querySelector("#topbarTitle").textContent = "Facturación por empresa";
    appliedFilters = readBillingSummaryFilters();
    searchForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (isLoading) return;
        const values = readBillingSummaryFilters();
        const errors = billingSummaryValidator(values);
        if (errors.length) { alertModal.open(errors[0]); return; }
        appliedFilters = values;
        void fetchBillingSummary(1);
    });
    previousButton.addEventListener("click", () => { if (currentPage > 1) void fetchBillingSummary(currentPage - 1); });
    nextButton.addEventListener("click", () => { void fetchBillingSummary(currentPage + 1); });
    previousButton.hidden = true;
    nextButton.hidden = true;
    if (session.currentUser.role === "admin") {
        new MonthlyBilling({ alertModal }).render(document.querySelector("#monthlyBilling"));
    }
    if (appliedFilters.startDate && appliedFilters.endDate) {
        await fetchBillingSummary(1);
    }
});
