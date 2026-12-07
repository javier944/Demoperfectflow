import "../styles/index.css";
import Auth from "../components/Auth.js";
import ProviderCostView from "../application/ProviderCostView.js";
import { Title } from "../components/Title.js";
import { TextContent } from "../components/TextContent.js";
import { Inputs } from "../components/Inputs.js";
import { DateInput } from "../components/DateInput.js";
import { Headers } from "../components/Headers.js";
import { Modal } from "../components/Modal.js";
import { ExportExcel } from "../components/ExportExcel.js";
import { API_URL } from "../config.js";
import { formatField, eventLabel } from "../utils/ReportFields.js";
import { getReportPeriodError } from "../utils/ReportDateRange.js";
import { BillingEventSelect } from "../utils/BillingEventSelect.js";
import { chart, groupValues, groupByDay } from "../utils/ChartPresentation.js";

/** Prepara y presenta la serie «Eventos según tipo de servicio» a partir del reporte consultado. */
function EventosSegunTipoDeServicioChart(rows, sampled) {
    return chart(
        "Eventos según tipo de servicio",
        groupValues(
            rows,
            (row) => eventLabel(row.eventType),
            (row) => row.quantity ?? 1,
        ),
        sampled,
    );
}

/** Prepara y presenta la serie «Eventos por día» a partir del reporte consultado. */
function EventosPorDiaChart(rows) {
    return chart(
        "Eventos por día",
        groupByDay(rows, "createdDate", (row) => row.quantity ?? 1),
    );
}

/** Prepara y presenta la serie «Importes por concepto» a partir del reporte consultado. */
function ImportesPorConceptoChart(rows) {
    const priced = rows.filter(row => Number.isFinite(row.amountUsd));
    const missing = rows.length - priced.length;
    return chart(
        "Importes por concepto",
        groupValues(
            priced,
            (row) => row.billingConcept || eventLabel(row.eventType),
            (row) => row.amountUsd,
        ),
        missing ? "Eventos sin importe informado: " + missing : "Importes registrados en esta página.",
    );
}

/** Reporte de facturación: filtros, petición, columnas y eventos propios de esta pantalla. */
const auth = new Auth();
const billingAlertModal = new Modal();
const titleContainer = document.querySelector("#billingTitle");
const inputsContainer = document.querySelector("#billingInputs");
const headersContainer = document.querySelector("#billingHeaders");
const dataContainer = document.querySelector("#billingRows");
const chartsContainer = document.querySelector("#billingCharts");
const searchForm = document.querySelector("#billingFilters");
const searchButton = document.querySelector("#billingSearch");
const statusText = document.querySelector("#billingStatus");
const previousButton = document.querySelector("#billingPrevious");
const nextButton = document.querySelector("#billingNext");
const pageText = document.querySelector("#billingPage");
const initialFilters = new URLSearchParams(window.location.search);
let currentPage = 1;
let currentFilters = {};
let requestNumber = 0;
let currentUser = null;
let isLoading = false;
let excelButton;

new Title({ text: "Facturación", className: "report__title" }).render(titleContainer);
new TextContent({ parraf: "Servicios utilizados y referencias; importes comerciales", className: "report__subtitle" }).render(titleContainer);

const clientIdClass = new Inputs({
    type: "text",
    id: "clientId",
    labelTextContent: "ID de empresa",
});
clientIdClass.render(inputsContainer);
const clientIdInput = document.querySelector("#clientId");
clientIdInput.value = initialFilters.get("clientId") || "";

const websiteUsernameIdClass = new Inputs({
    type: "text",
    id: "websiteUsernameId",
    labelTextContent: "ID del cliente",
});
websiteUsernameIdClass.render(inputsContainer);
const websiteUsernameIdInput = document.querySelector("#websiteUsernameId");
websiteUsernameIdInput.value = initialFilters.get("websiteUsernameId") || "";

const eventTypeClass = new BillingEventSelect({ id: "eventType" });
eventTypeClass.render(inputsContainer);
const eventTypeInput = document.querySelector("#eventType");
eventTypeInput.value = initialFilters.get("eventType") || "";

const paymentProcessorClass = new Inputs({
    type: "text",
    id: "paymentProcessor",
    labelTextContent: "Procesador",
});
paymentProcessorClass.render(inputsContainer);
const paymentProcessorInput = document.querySelector("#paymentProcessor");
paymentProcessorInput.value = initialFilters.get("paymentProcessor") || "";

const startDateClass = new DateInput({
    id: "startDate",
    labelTextContent: "Fecha inicial",
});
startDateClass.render(inputsContainer);
startDateClass.update(initialFilters.get("startDate"));

const endDateClass = new DateInput({
    id: "endDate",
    labelTextContent: "Fecha final",
});
endDateClass.render(inputsContainer);
endDateClass.update(initialFilters.get("endDate"));

const headers = [
    "ID de empresa",
    "ID del cliente",
    "Tipo de evento facturable",
    "Referencia",
    "Procesador de pagos",
    "Cantidad",
    "Origen de verificación bancaria",
    "Concepto facturable",
    "Precio unitario",
    "Importe",
    "Fecha de registro",
];
headers.forEach((text) => {
    const header = new Headers(text);
    header.render(headersContainer);
});

/** Valida antes de consultar: fechas obligatorias, orden correcto y hasta 31 días calendario. */
const billingValidator = (values = readBillingFilters()) => {
    const errors = [];
    if (!values.startDate) errors.push("La fecha inicial es requerida.");
    if (!values.endDate) errors.push("La fecha final es requerida.");
    if (values.startDate && values.endDate) {
        const periodError = getReportPeriodError({
            startDate: values.startDate,
            endDate: values.endDate,
        });
        if (periodError) errors.push(periodError);
    }
    return errors;
};

/** Conserva exactamente los filtros que produjeron la tabla; paginar y exportar usan los mismos. */
const readBillingFilters = () => ({
    clientId: clientIdInput.value.trim(),
    websiteUsernameId: websiteUsernameIdInput.value.trim(),
    eventType: eventTypeInput.value.trim(),
    paymentProcessor: paymentProcessorInput.value.trim(),
    startDate: startDateClass.readDate(),
    endDate: endDateClass.readDate(),
});

/** Construye los parámetros visibles de esta consulta, sin modificar su significado. */
const buildBillingParameters = (filters) => {
    const params = new URLSearchParams();
    if (filters.clientId) params.set("clientId", filters.clientId);
    if (filters.websiteUsernameId) params.set("websiteUsernameId", filters.websiteUsernameId);
    if (filters.eventType) params.set("eventType", filters.eventType);
    if (filters.paymentProcessor) params.set("paymentProcessor", filters.paymentProcessor);
    if (filters.startDate) params.set("startDate", filters.startDate);
    if (filters.endDate) params.set("endDate", filters.endDate);
    return params;
};

/** Pinta cada columna de facturación; los valores de la API se escriben como texto seguro. */
const renderBilling = (rows) => {
    dataContainer.replaceChildren();
    if (!rows.length) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 11;
        cell.className = "report__empty";
        cell.textContent = "No se encontraron registros con estos filtros.";
        row.appendChild(cell);
        dataContainer.appendChild(row);
        return;
    }
    rows.forEach((item) => {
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
        const eventTypeCell = document.createElement("td");
        eventTypeCell.className = "data__row";
        eventTypeCell.textContent = formatField(item.eventType, "eventType");
        row.appendChild(eventTypeCell);
        const referenceIdCell = document.createElement("td");
        referenceIdCell.className = "data__row";
        referenceIdCell.textContent = formatField(item.referenceId, "referenceId");
        row.appendChild(referenceIdCell);
        const paymentProcessorCell = document.createElement("td");
        paymentProcessorCell.className = "data__row";
        paymentProcessorCell.textContent = formatField(item.paymentProcessor, "paymentProcessor");
        row.appendChild(paymentProcessorCell);
        const quantityCell = document.createElement("td");
        quantityCell.className = "data__row";
        quantityCell.textContent = formatField(item.quantity, "quantity");
        row.appendChild(quantityCell);
        const verificationSourceCell = document.createElement("td");
        verificationSourceCell.className = "data__row";
        verificationSourceCell.textContent = formatField(item.verificationSource, "verificationSource");
        row.appendChild(verificationSourceCell);
        const billingConceptCell = document.createElement("td");
        billingConceptCell.className = "data__row";
        billingConceptCell.textContent = formatField(item.billingConcept, "billingConcept");
        row.appendChild(billingConceptCell);
        const unitPriceCell = document.createElement("td");
        unitPriceCell.className = "data__row";
        unitPriceCell.textContent = formatField(item.unitPrice, "unitPrice");
        row.appendChild(unitPriceCell);
        const amountUsdCell = document.createElement("td");
        amountUsdCell.className = "data__row";
        amountUsdCell.textContent = formatField(item.amountUsd, "amountUsd");
        row.appendChild(amountUsdCell);
        const createdDateCell = document.createElement("td");
        createdDateCell.className = "data__row";
        createdDateCell.textContent = formatField(item.createdDate, "createdDate");
        row.appendChild(createdDateCell);
        dataContainer.appendChild(row);
    });
};

/** Actualiza las gráficas de este reporte; cada serie tiene un archivo independiente. */
const renderBillingCharts = (rows) => {
    chartsContainer.replaceChildren();
    chartsContainer.appendChild(EventosSegunTipoDeServicioChart(rows, "Datos de la página consultada."));
    chartsContainer.appendChild(EventosPorDiaChart(rows, "Datos de la página consultada."));
    chartsContainer.appendChild(ImportesPorConceptoChart(rows, "Datos de la página consultada."));
};

/** Consulta facturación y resuelve los errores HTTP en esta pantalla. */
const fetchBilling = async (page = 1) => {
    if (isLoading) return;
    const errors = billingValidator(currentFilters);
    if (errors.length) {
        billingAlertModal.open(errors[0]);
        return;
    }
    isLoading = true;
    if (excelButton) excelButton.button.disabled = true;
    dataContainer.replaceChildren();
    chartsContainer.replaceChildren();
    searchButton.disabled = true;
    previousButton.disabled = true;
    nextButton.disabled = true;
    statusText.textContent = "Consultando información…";
    const request = ++requestNumber;
    const params = buildBillingParameters(currentFilters);
    params.set("page", String(page));
    params.set("limit", "30");
    try {
        const response = await fetch(`${API_URL}/api/reports/billing?${params.toString()}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        const result = await response.json();
        if (request !== requestNumber) return;
        if (!response.ok) {
            statusText.textContent = result.message || "No fue posible consultar el reporte.";
            if (response.status === 401) auth.authentication.showLogin();
            billingAlertModal.open(statusText.textContent);
            return;
        }
        if (result.success !== true) throw new Error("La respuesta del reporte no es válida.");
        const rows = result.data.rows;
        if (!Array.isArray(rows)) throw new Error("El reporte no devolvió una lista de registros.");
        currentPage = page;
        if (excelButton) excelButton.button.disabled = false;
        renderBilling(rows);
        renderBillingCharts(rows);
        const total = Number(result.data.total);
        const limit = Number(result.data.limit) || 30;
        pageText.textContent = `Página ${page} · ${Number.isFinite(total) ? total : rows.length} registros`;
        previousButton.disabled = page <= 1;
        nextButton.disabled = Number.isFinite(total) ? page * limit >= total : rows.length < limit;
        statusText.textContent = rows.length ? "Consulta completada." : "Sin registros para estos filtros.";
        if (result.data.billingNote) statusText.textContent += " " + result.data.billingNote;
        if (result.data.billingTotals) {
            const totals = result.data.billingTotals;
            statusText.textContent += ` Importe del período: ${formatField(totals.amountUsd, "amountUsd")} · Sin tarifa: ${totals.unpricedEvents ?? 0}.`;
        }
    } catch (error) {
        if (request !== requestNumber) return;
        console.error("No fue posible consultar el reporte.", error);
        statusText.textContent = error.message || "No fue posible consultar el reporte.";
        billingAlertModal.open(statusText.textContent);
    } finally {
        if (request === requestNumber) {
            isLoading = false;
            searchButton.disabled = false;
        }
    }
};

/** Descarga todos los resultados del filtro mediante el endpoint Excel existente. */
const exportBilling = async () => {
    const errors = billingValidator(currentFilters);
    if (errors.length) { billingAlertModal.open(errors[0]); return; }
    const params = buildBillingParameters(currentFilters);
    excelButton.button.disabled = true;
    try {
        const response = await fetch(`${API_URL}/api/reports/billing/export?${params.toString()}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) {
            const result = await response.json();
            if (response.status === 401) auth.authentication.showLogin();
            billingAlertModal.open(result.message || "No fue posible exportar el reporte.");
            return;
        }
        const file = await response.blob();
        if (!file.size || !file.type.includes("spreadsheetml")) {
            throw new Error("El servidor no devolvió un archivo Excel válido.");
        }
        excelButton.save(file, "perfect-flow-billing.xlsx");
    } catch (error) {
        billingAlertModal.open(error.message || "No fue posible descargar el reporte.");
    } finally {
        excelButton.button.disabled = false;
    }
};

/** Conecta búsqueda, navegación y descarga una vez que la página fue autorizada. */
const initializeBilling = async (session) => {
    currentUser = session.currentUser;
    new ProviderCostView({ user: currentUser, readFilters: readBillingFilters, validateFilters: billingValidator, onUnauthorized: () => auth.authentication.showLogin() });
    document.querySelector("#topbarTitle").textContent = "Facturación";
    currentFilters = readBillingFilters();
    searchForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (isLoading) return;
        const errors = billingValidator();
        if (errors.length) { billingAlertModal.open(errors[0]); return; }
        currentFilters = readBillingFilters();
        const params = buildBillingParameters(currentFilters);
        window.history.replaceState(null, "", "billing.html?" + params.toString());
        void fetchBilling(1);
    });
    previousButton.addEventListener("click", () => { if (currentPage > 1) void fetchBilling(currentPage - 1); });
    nextButton.addEventListener("click", () => { void fetchBilling(currentPage + 1); });
    if (["superadmin", "admin", "moderator", "auditor"].includes(currentUser.role)) {
        excelButton = new ExportExcel({ getFile: exportBilling });
        excelButton.button.disabled = true;
        excelButton.render(document.querySelector("#billingActions"));
    }
    if (currentFilters.startDate && currentFilters.endDate) {
        await fetchBilling(1);
    }
};

auth.protectPage("billing", initializeBilling);
