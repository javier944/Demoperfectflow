import "../styles/index.css";
import Auth from "../components/Auth.js";
import { Title } from "../components/Title.js";
import { TextContent } from "../components/TextContent.js";
import { Inputs } from "../components/Inputs.js";
import { DateInput } from "../components/DateInput.js";
import { Headers } from "../components/Headers.js";
import { Modal } from "../components/Modal.js";
import { ExportExcel } from "../components/ExportExcel.js";
import { API_URL } from "../config.js";
import { formatField, formatProviderText } from "../utils/ReportFields.js";
import { getReportPeriodError } from "../utils/ReportDateRange.js";
import { VerificationSourceSelect } from "../utils/VerificationSourceSelect.js";
import VerificationActions from "../application/VerificationActions.js";
import { chart, groupValues, status, groupByDay } from "../utils/ChartPresentation.js";

/** Prepara y presenta la serie «Resultados de validaciones» a partir del reporte consultado. */
function ResultadosDeValidacionesChart(rows, sampled) {
    return chart(
        "Resultados de validaciones",
        groupValues(rows, (row) => status(row)),
        sampled,
    );
}

/** Prepara y presenta la serie «Origen de validaciones» a partir del reporte consultado. */
function OrigenDeValidacionesChart(rows) {
    return chart(
        "Origen de validaciones",
        groupValues(rows, (row) => status(row, "source")),
    );
}

/** Prepara y presenta la serie «Validaciones por fecha» a partir del reporte consultado. */
function ValidacionesPorFechaChart(rows) {
    return chart("Validaciones por fecha", groupByDay(rows));
}

/** Reporte de validaciones por origen: filtros, petición, columnas y eventos propios de esta pantalla. */
const auth = new Auth();
const validationsAlertModal = new Modal();
const titleContainer = document.querySelector("#validationsTitle");
const inputsContainer = document.querySelector("#validationsInputs");
const headersContainer = document.querySelector("#validationsHeaders");
const dataContainer = document.querySelector("#validationsRows");
const chartsContainer = document.querySelector("#validationsCharts");
const searchForm = document.querySelector("#validationsFilters");
const searchButton = document.querySelector("#validationsSearch");
const statusText = document.querySelector("#validationsStatus");
const previousButton = document.querySelector("#validationsPrevious");
const nextButton = document.querySelector("#validationsNext");
const pageText = document.querySelector("#validationsPage");
const initialFilters = new URLSearchParams(window.location.search);
let currentPage = 1;
let currentFilters = {};
let requestNumber = 0;
let currentUser = null;
let isLoading = false;
let excelButton;

let verificationActions;

new Title({ text: "Validaciones por origen", className: "report__title" }).render(titleContainer);
new TextContent({ parraf: "Evidencia por depósito, carga con certeza o consulta manual; no sumar estos registros a los cargos", className: "report__subtitle" }).render(titleContainer);

const sourceClass = new VerificationSourceSelect({ id: "source" });
sourceClass.render(inputsContainer);
const sourceInput = document.querySelector("#source");
sourceInput.value = initialFilters.get("source") || "";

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

const statusClass = new Inputs({
    type: "text",
    id: "status",
    labelTextContent: "Estado",
    options: [
        { value: "", text: "Todos" },
        { value: "verified", text: "Verificado" },
        { value: "rejected", text: "Rechazado" },
        { value: "review", text: "En revisión" },
        { value: "pending", text: "Pendiente" },
        { value: "approved", text: "Aprobado" },
        { value: "billable", text: "Facturable" },
        { value: "billed", text: "Facturado" },
        { value: "expired", text: "Expirado" },
        { value: "canceled", text: "Cancelado" },
    ],
});
statusClass.render(inputsContainer);
const statusInput = document.querySelector("#status");
statusInput.value = initialFilters.get("status") || "";

const clabeClass = new Inputs({
    type: "text",
    id: "clabe",
    labelTextContent: "CLABE",
});
clabeClass.render(inputsContainer);
const clabeInput = document.querySelector("#clabe");
clabeInput.value = initialFilters.get("clabe") || "";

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
    "Identificador",
    "ID de empresa",
    "ID del cliente",
    "Procesador de pagos",
    "CLABE",
    "Origen",
    "Proveedor consultado",
    "Evidencia bancaria de",
    "Principal al iniciar",
    "Respaldo utilizado",
    "Versión de proveedores",
    "Evaluador",
    "Estado",
    "Coincidencia de RFC",
    "Motivo de coincidencia RFC",
    "Coincidencia de nombre",
    "Puntuación del nombre",
    "Motivo de coincidencia",
    "Fecha de registro",
    "Acciones",
];
headers.forEach((text) => {
    const header = new Headers(text);
    header.render(headersContainer);
});

/** Valida antes de consultar: fechas obligatorias, orden correcto y hasta 31 días calendario. */
const validationsValidator = (values = readValidationsFilters()) => {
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
const readValidationsFilters = () => ({
    source: sourceInput.value.trim(),
    clientId: clientIdInput.value.trim(),
    websiteUsernameId: websiteUsernameIdInput.value.trim(),
    status: statusInput.value.trim(),
    clabe: clabeInput.value.trim(),
    paymentProcessor: paymentProcessorInput.value.trim(),
    startDate: startDateClass.readDate(),
    endDate: endDateClass.readDate(),
});

/** Construye los parámetros visibles de esta consulta, sin modificar su significado. */
const buildValidationsParameters = (filters) => {
    const params = new URLSearchParams();
    if (filters.source) params.set("source", filters.source);
    if (filters.clientId) params.set("clientId", filters.clientId);
    if (filters.websiteUsernameId) params.set("websiteUsernameId", filters.websiteUsernameId);
    if (filters.status) params.set("status", filters.status);
    if (filters.clabe) params.set("clabe", filters.clabe);
    if (filters.paymentProcessor) params.set("paymentProcessor", filters.paymentProcessor);
    if (filters.startDate) params.set("startDate", filters.startDate);
    if (filters.endDate) params.set("endDate", filters.endDate);
    return params;
};

/** Pinta cada columna de validaciones por origen; los valores de la API se escriben como texto seguro. */
const renderValidations = (rows) => {
    dataContainer.replaceChildren();
    if (!rows.length) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 14;
        cell.className = "report__empty";
        cell.textContent = "No se encontraron registros con estos filtros.";
        row.appendChild(cell);
        dataContainer.appendChild(row);
        return;
    }
    rows.forEach((item) => {
        const row = document.createElement("tr");
        row.className = "report__row";
        const recordIdCell = document.createElement("td");
        recordIdCell.className = "data__row";
        recordIdCell.textContent = formatField(item._id, "_id");
        row.appendChild(recordIdCell);
        const clientIdCell = document.createElement("td");
        clientIdCell.className = "data__row";
        clientIdCell.textContent = formatField(item.clientId, "clientId");
        row.appendChild(clientIdCell);
        const websiteUsernameIdCell = document.createElement("td");
        websiteUsernameIdCell.className = "data__row";
        websiteUsernameIdCell.textContent = formatField(item.websiteUsernameId, "websiteUsernameId");
        row.appendChild(websiteUsernameIdCell);
        const paymentProcessorCell = document.createElement("td");
        paymentProcessorCell.className = "data__row";
        paymentProcessorCell.textContent = formatField(item.paymentProcessor, "paymentProcessor");
        row.appendChild(paymentProcessorCell);
        const clabeCell = document.createElement("td");
        clabeCell.className = "data__row";
        clabeCell.textContent = formatField(item.clabe, "clabe");
        row.appendChild(clabeCell);
        const sourceCell = document.createElement("td");
        sourceCell.className = "data__row";
        sourceCell.textContent = formatField(item.source, "source");
        sourceCell.classList.add("translate-value");
        row.appendChild(sourceCell);
        const bankProviderCell = document.createElement("td");
        bankProviderCell.className = "data__row";
        bankProviderCell.textContent = formatProviderText(item.bankProvider, "No registrado");
        row.appendChild(bankProviderCell);
        const evidenceProviderCell = document.createElement("td");
        evidenceProviderCell.className = "data__row";
        const evidenceSource = item.source === "payment_processor" ? "Procesador del depósito" : "Sin evidencia confirmada";
        evidenceProviderCell.textContent = formatProviderText(item.evidenceProvider, evidenceSource);
        row.appendChild(evidenceProviderCell);
        const primaryProviderCell = document.createElement("td");
        primaryProviderCell.className = "data__row";
        primaryProviderCell.textContent = formatProviderText(item.primaryProvider, "No registrado");
        row.appendChild(primaryProviderCell);
        const fallbackUsedCell = document.createElement("td");
        fallbackUsedCell.className = "data__row";
        fallbackUsedCell.textContent = item.providerPolicyVersion == null ? "No registrado" : item.fallbackUsed === true ? "Sí" : "No";
        row.appendChild(fallbackUsedCell);
        const providerVersionCell = document.createElement("td");
        providerVersionCell.className = "data__row";
        providerVersionCell.textContent = item.providerPolicyVersion ?? "No registrada";
        row.appendChild(providerVersionCell);
        const decisionEngineCell = document.createElement("td");
        decisionEngineCell.className = "data__row";
        decisionEngineCell.textContent = "PerfectFlow";
        row.appendChild(decisionEngineCell);
        const statusCell = document.createElement("td");
        statusCell.className = "data__row";
        statusCell.textContent = formatField(item.status, "status");
        statusCell.classList.add("translate-value");
        row.appendChild(statusCell);
        const matchRfcCell = document.createElement("td");
        matchRfcCell.className = "data__row";
        matchRfcCell.textContent = formatField(item.matchRfc, "matchRfc");
        row.appendChild(matchRfcCell);
        const matchRfcReasonCell = document.createElement("td");
        matchRfcReasonCell.className = "data__row";
        matchRfcReasonCell.textContent = formatField(item.matchRfcReason, "matchRfcReason");
        row.appendChild(matchRfcReasonCell);
        const nameMatchCell = document.createElement("td");
        nameMatchCell.className = "data__row";
        nameMatchCell.textContent = formatField(item.nameMatch, "nameMatch");
        row.appendChild(nameMatchCell);
        const nameMatchScoreCell = document.createElement("td");
        nameMatchScoreCell.className = "data__row";
        nameMatchScoreCell.textContent = formatField(item.nameMatchScore, "nameMatchScore");
        row.appendChild(nameMatchScoreCell);
        const nameMatchReasonCell = document.createElement("td");
        nameMatchReasonCell.className = "data__row";
        nameMatchReasonCell.textContent = formatField(item.nameMatchReason, "nameMatchReason");
        row.appendChild(nameMatchReasonCell);
        const createdDateCell = document.createElement("td");
        createdDateCell.className = "data__row";
        createdDateCell.textContent = formatField(item.createdDate, "createdDate");
        row.appendChild(createdDateCell);
        const actionsCell = document.createElement("td");
        actionsCell.className = "data__row";
        if (["admin", "superadmin", "moderator"].includes(currentUser.role)) {
            const decisionButton = document.createElement("button");
            decisionButton.className = "table__action";
            decisionButton.type = "button";
            decisionButton.textContent = "Decidir";
            decisionButton.addEventListener("click", () => verificationActions.showDecision(item));
            actionsCell.appendChild(decisionButton);
        } else {
            actionsCell.textContent = "Solo consulta";
        }
        row.appendChild(actionsCell);
        dataContainer.appendChild(row);
    });
};

/** Actualiza las gráficas de este reporte; cada serie tiene un archivo independiente. */
const renderValidationsCharts = (rows) => {
    chartsContainer.replaceChildren();
    chartsContainer.appendChild(ResultadosDeValidacionesChart(rows, "Datos de la página consultada."));
    chartsContainer.appendChild(OrigenDeValidacionesChart(rows, "Datos de la página consultada."));
    chartsContainer.appendChild(ValidacionesPorFechaChart(rows, "Datos de la página consultada."));
};

/** Consulta validaciones por origen y resuelve los errores HTTP en esta pantalla. */
const fetchValidations = async (page = 1) => {
    if (isLoading) return;
    const errors = validationsValidator(currentFilters);
    if (errors.length) {
        validationsAlertModal.open(errors[0]);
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
    const params = buildValidationsParameters(currentFilters);
    params.set("page", String(page));
    params.set("limit", "30");
    try {
        const response = await fetch(`${API_URL}/api/reports/validations?${params.toString()}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        const result = await response.json();
        if (request !== requestNumber) return;
        if (!response.ok) {
            statusText.textContent = result.message || "No fue posible consultar el reporte.";
            if (response.status === 401) auth.authentication.showLogin();
            validationsAlertModal.open(statusText.textContent);
            return;
        }
        if (result.success !== true) throw new Error("La respuesta del reporte no es válida.");
        const rows = result.data.rows;
        if (!Array.isArray(rows)) throw new Error("El reporte no devolvió una lista de registros.");
        currentPage = page;
        if (excelButton) excelButton.button.disabled = false;
        renderValidations(rows);
        renderValidationsCharts(rows);
        const total = Number(result.data.total);
        const limit = Number(result.data.limit) || 30;
        pageText.textContent = `Página ${page} · ${Number.isFinite(total) ? total : rows.length} registros`;
        previousButton.disabled = page <= 1;
        nextButton.disabled = Number.isFinite(total) ? page * limit >= total : rows.length < limit;
        statusText.textContent = rows.length ? "Consulta completada." : "Sin registros para estos filtros.";
    } catch (error) {
        if (request !== requestNumber) return;
        console.error("No fue posible consultar el reporte.", error);
        statusText.textContent = error.message || "No fue posible consultar el reporte.";
        validationsAlertModal.open(statusText.textContent);
    } finally {
        if (request === requestNumber) {
            isLoading = false;
            searchButton.disabled = false;
        }
    }
};

/** Descarga todos los resultados del filtro mediante el endpoint Excel existente. */
const exportValidations = async () => {
    const errors = validationsValidator(currentFilters);
    if (errors.length) { validationsAlertModal.open(errors[0]); return; }
    const params = buildValidationsParameters(currentFilters);
    excelButton.button.disabled = true;
    try {
        const response = await fetch(`${API_URL}/api/reports/validations/export?${params.toString()}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) {
            const result = await response.json();
            if (response.status === 401) auth.authentication.showLogin();
            validationsAlertModal.open(result.message || "No fue posible exportar el reporte.");
            return;
        }
        const file = await response.blob();
        if (!file.size || !file.type.includes("spreadsheetml")) {
            throw new Error("El servidor no devolvió un archivo Excel válido.");
        }
        excelButton.save(file, "perfect-flow-validations.xlsx");
    } catch (error) {
        validationsAlertModal.open(error.message || "No fue posible descargar el reporte.");
    } finally {
        excelButton.button.disabled = false;
    }
};

/** Conecta búsqueda, navegación y descarga una vez que la página fue autorizada. */
const initializeValidations = async (session) => {
    currentUser = session.currentUser;
    document.querySelector("#topbarTitle").textContent = "Validaciones por origen";
    currentFilters = readValidationsFilters();
    const reportState = { currentFilters, currentPageNumber: 1 };
    verificationActions = new VerificationActions({
        mainContent: document.querySelector("#mainContent"),
        alertModal: validationsAlertModal,
        showError: auth.showError,
        reportState,
        reload: () => fetchValidations(currentPage),
    });
    searchForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (isLoading) return;
        const errors = validationsValidator();
        if (errors.length) { validationsAlertModal.open(errors[0]); return; }
        currentFilters = readValidationsFilters();
        reportState.currentFilters = currentFilters;
        reportState.currentPageNumber = 1;
        const params = buildValidationsParameters(currentFilters);
        window.history.replaceState(null, "", "validations.html?" + params.toString());
        void fetchValidations(1);
    });
    previousButton.addEventListener("click", () => { if (currentPage > 1) void fetchValidations(currentPage - 1); });
    nextButton.addEventListener("click", () => { void fetchValidations(currentPage + 1); });
    if (["superadmin", "admin", "moderator", "auditor"].includes(currentUser.role)) {
        excelButton = new ExportExcel({ getFile: exportValidations });
        excelButton.button.disabled = true;
        excelButton.render(document.querySelector("#validationsActions"));
    }
    if (currentFilters.startDate && currentFilters.endDate) {
        await fetchValidations(1);
    }
};

auth.protectPage("validations", initializeValidations);
