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
import { formatField } from "../utils/ReportFields.js";
import { getReportPeriodError } from "../utils/ReportDateRange.js";
import { chart, groupValues, status, groupByDay } from "../utils/ChartPresentation.js";

/** Prepara y presenta la serie «Verificaciones manuales por estado» a partir del reporte consultado. */
function VerificacionesManualesPorEstadoChart(rows, sampled) {
    return chart(
        "Verificaciones manuales por estado",
        groupValues(rows, (row) => status(row)),
        sampled,
    );
}

/** Prepara y presenta la serie «Consultas manuales por fecha» a partir del reporte consultado. */
function ConsultasManualesPorFechaChart(rows) {
    return chart("Consultas manuales por fecha", groupByDay(rows));
}

/** Prepara y presenta la serie «Duración de procesamiento (minutos)» a partir del reporte consultado. */
function DuracionDeProcesamientoMinutosChart(rows) {
    return chart(
        "Duración de procesamiento (minutos)",
        groupValues(rows, (row) =>
            row.verificationDurationMinutes == null
                ? "Sin finalizar"
                : row.verificationDurationMinutes <= 5
                  ? "0–5 min"
                  : row.verificationDurationMinutes <= 15
                    ? "6–15 min"
                    : "Más de 15 min",
        ),
    );
}

/** Reporte de verificaciones bancarias manuales: filtros, petición, columnas y eventos propios de esta pantalla. */
const auth = new Auth();
const manualVerificationsAlertModal = new Modal();
const titleContainer = document.querySelector("#manualVerificationsTitle");
const inputsContainer = document.querySelector("#manualVerificationsInputs");
const headersContainer = document.querySelector("#manualVerificationsHeaders");
const dataContainer = document.querySelector("#manualVerificationsRows");
const chartsContainer = document.querySelector("#manualVerificationsCharts");
const searchForm = document.querySelector("#manualVerificationsFilters");
const searchButton = document.querySelector("#manualVerificationsSearch");
const statusText = document.querySelector("#manualVerificationsStatus");
const previousButton = document.querySelector("#manualVerificationsPrevious");
const nextButton = document.querySelector("#manualVerificationsNext");
const pageText = document.querySelector("#manualVerificationsPage");
const initialFilters = new URLSearchParams(window.location.search);
let currentPage = 1;
let currentFilters = {};
let requestNumber = 0;
let currentUser = null;
let isLoading = false;
let excelButton;

new Title({ text: "Verificaciones bancarias manuales", className: "report__title" }).render(titleContainer);
new TextContent({ parraf: "Consultas manuales y errores de Validate. El origen de cada registro aparece en la tabla.", className: "report__subtitle" }).render(titleContainer);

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
        { value: "error", text: "Error" },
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
    "CLABE",
    "Origen",
    "Estado",
    "Código de error",
    "Referencia bancaria",
    "Duración de la verificación (min)",
    "Fecha de registro",
    "Fecha de finalización",
];
headers.forEach((text) => {
    const header = new Headers(text);
    header.render(headersContainer);
});

/** Valida antes de consultar: fechas obligatorias, orden correcto y hasta 31 días calendario. */
const manualVerificationsValidator = (values = readManualVerificationsFilters()) => {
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
const readManualVerificationsFilters = () => ({
    clientId: clientIdInput.value.trim(),
    websiteUsernameId: websiteUsernameIdInput.value.trim(),
    status: statusInput.value.trim(),
    clabe: clabeInput.value.trim(),
    startDate: startDateClass.readDate(),
    endDate: endDateClass.readDate(),
});

/** Construye los parámetros visibles de esta consulta, sin modificar su significado. */
const buildManualVerificationsParameters = (filters) => {
    const params = new URLSearchParams();
    if (filters.clientId) params.set("clientId", filters.clientId);
    if (filters.websiteUsernameId) params.set("websiteUsernameId", filters.websiteUsernameId);
    if (filters.status) params.set("status", filters.status);
    if (filters.clabe) params.set("clabe", filters.clabe);
    if (filters.startDate) params.set("startDate", filters.startDate);
    if (filters.endDate) params.set("endDate", filters.endDate);
    return params;
};

/** Pinta cada columna de verificaciones bancarias manuales; los valores de la API se escriben como texto seguro. */
const renderManualVerifications = (rows) => {
    dataContainer.replaceChildren();
    if (!rows.length) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = headers.length;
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
        const clabeCell = document.createElement("td");
        clabeCell.className = "data__row";
        clabeCell.textContent = formatField(item.clabe, "clabe");
        row.appendChild(clabeCell);
        const sourceCell = document.createElement("td");
        sourceCell.className = "data__row";
        sourceCell.textContent = formatField(item.source, "source");
        sourceCell.classList.add("translate-value");
        row.appendChild(sourceCell);
        const statusCell = document.createElement("td");
        statusCell.className = "data__row";
        statusCell.textContent = formatField(item.status, "status");
        statusCell.classList.add("translate-value");
        row.appendChild(statusCell);
        const errorCodeCell = document.createElement("td");
        errorCodeCell.className = "data__row";
        errorCodeCell.textContent = formatField(item.errorCode, "errorCode");
        row.appendChild(errorCodeCell);
        const trackingCodeCell = document.createElement("td");
        trackingCodeCell.className = "data__row";
        trackingCodeCell.textContent = formatField(item.trackingCode, "trackingCode");
        row.appendChild(trackingCodeCell);
        const verificationDurationMinutesCell = document.createElement("td");
        verificationDurationMinutesCell.className = "data__row";
        verificationDurationMinutesCell.textContent = formatField(item.verificationDurationMinutes, "verificationDurationMinutes");
        row.appendChild(verificationDurationMinutesCell);
        const createdDateCell = document.createElement("td");
        createdDateCell.className = "data__row";
        createdDateCell.textContent = formatField(item.createdDate, "createdDate");
        row.appendChild(createdDateCell);
        const completedDateCell = document.createElement("td");
        completedDateCell.className = "data__row";
        completedDateCell.textContent = formatField(item.completedDate, "completedDate");
        row.appendChild(completedDateCell);
        dataContainer.appendChild(row);
    });
};

/** Actualiza las gráficas de este reporte; cada serie tiene un archivo independiente. */
const renderManualVerificationsCharts = (rows) => {
    chartsContainer.replaceChildren();
    chartsContainer.appendChild(VerificacionesManualesPorEstadoChart(rows, "Datos de la página consultada."));
    chartsContainer.appendChild(ConsultasManualesPorFechaChart(rows, "Datos de la página consultada."));
    chartsContainer.appendChild(DuracionDeProcesamientoMinutosChart(rows, "Datos de la página consultada."));
};

/** Consulta verificaciones bancarias manuales y resuelve los errores HTTP en esta pantalla. */
const fetchManualVerifications = async (page = 1) => {
    if (isLoading) return;
    const errors = manualVerificationsValidator(currentFilters);
    if (errors.length) {
        manualVerificationsAlertModal.open(errors[0]);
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
    const params = buildManualVerificationsParameters(currentFilters);
    params.set("page", String(page));
    params.set("limit", "30");
    try {
        const response = await fetch(`${API_URL}/api/reports/manual_verifications?${params.toString()}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        const result = await response.json();
        if (request !== requestNumber) return;
        if (!response.ok) {
            statusText.textContent = result.message || "No fue posible consultar el reporte.";
            if (response.status === 401) auth.authentication.showLogin();
            manualVerificationsAlertModal.open(statusText.textContent);
            return;
        }
        if (result.success !== true) throw new Error("La respuesta del reporte no es válida.");
        const rows = result.data.rows;
        if (!Array.isArray(rows)) throw new Error("El reporte no devolvió una lista de registros.");
        currentPage = page;
        if (excelButton) excelButton.button.disabled = false;
        renderManualVerifications(rows);
        renderManualVerificationsCharts(rows);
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
        manualVerificationsAlertModal.open(statusText.textContent);
    } finally {
        if (request === requestNumber) {
            isLoading = false;
            searchButton.disabled = false;
        }
    }
};

/** Descarga todos los resultados del filtro mediante el endpoint Excel existente. */
const exportManualVerifications = async () => {
    const errors = manualVerificationsValidator(currentFilters);
    if (errors.length) { manualVerificationsAlertModal.open(errors[0]); return; }
    const params = buildManualVerificationsParameters(currentFilters);
    excelButton.button.disabled = true;
    try {
        const response = await fetch(`${API_URL}/api/reports/manual_verifications/export?${params.toString()}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) {
            const result = await response.json();
            if (response.status === 401) auth.authentication.showLogin();
            manualVerificationsAlertModal.open(result.message || "No fue posible exportar el reporte.");
            return;
        }
        const file = await response.blob();
        if (!file.size || !file.type.includes("spreadsheetml")) {
            throw new Error("El servidor no devolvió un archivo Excel válido.");
        }
        excelButton.save(file, "perfect-flow-manual_verifications.xlsx");
    } catch (error) {
        manualVerificationsAlertModal.open(error.message || "No fue posible descargar el reporte.");
    } finally {
        excelButton.button.disabled = false;
    }
};

/** Conecta búsqueda, navegación y descarga una vez que la página fue autorizada. */
const initializeManualVerifications = async (session) => {
    currentUser = session.currentUser;
    document.querySelector("#topbarTitle").textContent = "Verificaciones bancarias manuales";
    currentFilters = readManualVerificationsFilters();
    searchForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (isLoading) return;
        const errors = manualVerificationsValidator();
        if (errors.length) { manualVerificationsAlertModal.open(errors[0]); return; }
        currentFilters = readManualVerificationsFilters();
        const params = buildManualVerificationsParameters(currentFilters);
        window.history.replaceState(null, "", "manual_verifications.html?" + params.toString());
        void fetchManualVerifications(1);
    });
    previousButton.addEventListener("click", () => { if (currentPage > 1) void fetchManualVerifications(currentPage - 1); });
    nextButton.addEventListener("click", () => { void fetchManualVerifications(currentPage + 1); });
    if (["superadmin", "admin", "moderator", "auditor"].includes(currentUser.role)) {
        excelButton = new ExportExcel({ getFile: exportManualVerifications });
        excelButton.button.disabled = true;
        excelButton.render(document.querySelector("#manualVerificationsActions"));
    }
    if (currentFilters.startDate && currentFilters.endDate) {
        await fetchManualVerifications(1);
    }
};

auth.protectPage("manual_verifications", initializeManualVerifications);
