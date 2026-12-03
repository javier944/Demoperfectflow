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
import { chart } from "../utils/ChartPresentation.js";
import { mexicoDates } from "../utils/MexicoDateFormatter.js";

/** Prepara y presenta la serie «Depósitos por día» a partir del reporte consultado. */
function ResumenDepositosPorDiaChart(rows) {
    return chart(
        "Depósitos por día",
        rows.map((row) => ({
            label: mexicoDates.format(row.date),
            total: row.deposits,
        })),
    );
}

/** Prepara y presenta la serie «Validaciones por día» a partir del reporte consultado. */
function ValidacionesPorDiaChart(rows) {
    return chart(
        "Validaciones por día",
        rows.map((row) => ({
            label: mexicoDates.format(row.date),
            total: row.verified + row.rejected + row.reviews,
        })),
    );
}

/** Prepara y presenta la serie «Sesiones de retiro por día» a partir del reporte consultado. */
function SesionesDeRetiroPorDiaChart(rows) {
    return chart(
        "Sesiones de retiro por día",
        rows.map((row) => ({
            label: mexicoDates.format(row.date),
            total: row.withdrawals,
        })),
    );
}

/** Prepara y presenta la serie «Eventos facturables por día» a partir del reporte consultado. */
function EventosFacturablesPorDiaChart(rows) {
    return chart(
        "Eventos facturables por día",
        rows.map((row) => ({
            label: mexicoDates.format(row.date),
            total: row.billableEvents,
        })),
    );
}

/** Prepara y presenta la serie «Facturación por día» a partir del reporte consultado. */
function FacturacionPorDiaChart(rows) {
    return chart(
        "Facturación por día",
        rows.map((row) => ({
            label: mexicoDates.format(row.date),
            total: row.billingAmountUsd ?? null,
        })),
        "Importe parcial si hay eventos sin tarifa.",
    );
}

/** Reporte de reporte diario: filtros, petición, columnas y eventos propios de esta pantalla. */
const auth = new Auth();
const dailyAlertModal = new Modal();
const titleContainer = document.querySelector("#dailyTitle");
const inputsContainer = document.querySelector("#dailyInputs");
const headersContainer = document.querySelector("#dailyHeaders");
const dataContainer = document.querySelector("#dailyRows");
const chartsContainer = document.querySelector("#dailyCharts");
const searchForm = document.querySelector("#dailyFilters");
const searchButton = document.querySelector("#dailySearch");
const statusText = document.querySelector("#dailyStatus");
const previousButton = document.querySelector("#dailyPrevious");
const nextButton = document.querySelector("#dailyNext");
const pageText = document.querySelector("#dailyPage");
const initialFilters = new URLSearchParams(window.location.search);
let currentPage = 1;
let currentFilters = {};
let requestNumber = 0;
let currentUser = null;
let isLoading = false;
let excelButton;

new Title({ text: "Reporte diario", className: "report__title" }).render(titleContainer);
new TextContent({ parraf: "Volumen por fecha y tipo de operación", className: "report__subtitle" }).render(titleContainer);

const clientIdClass = new Inputs({
    type: "text",
    id: "clientId",
    labelTextContent: "ID de empresa",
});
clientIdClass.render(inputsContainer);
const clientIdInput = document.querySelector("#clientId");
clientIdInput.value = initialFilters.get("clientId") || "";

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
    "Fecha",
    "Depósitos",
    "Verificadas",
    "Rechazadas",
    "En revisión",
    "Retiros registrados",
    "Retiros aprobados",
    "Eventos registrados",
];
headers.forEach((text) => {
    const header = new Headers(text);
    header.render(headersContainer);
});

/** Valida antes de consultar: fechas obligatorias, orden correcto y hasta 31 días calendario. */
const dailyValidator = (values = readDailyFilters()) => {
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
const readDailyFilters = () => ({
    clientId: clientIdInput.value.trim(),
    startDate: startDateClass.readDate(),
    endDate: endDateClass.readDate(),
});

/** Construye los parámetros visibles de esta consulta, sin modificar su significado. */
const buildDailyParameters = (filters) => {
    const params = new URLSearchParams();
    if (filters.clientId) params.set("clientId", filters.clientId);
    if (filters.startDate) params.set("startDate", filters.startDate);
    if (filters.endDate) params.set("endDate", filters.endDate);
    return params;
};

/** Pinta cada columna de reporte diario; los valores de la API se escriben como texto seguro. */
const renderDaily = (rows) => {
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
    rows.forEach((item) => {
        const row = document.createElement("tr");
        row.className = "report__row";
        const dateCell = document.createElement("td");
        dateCell.className = "data__row";
        dateCell.textContent = formatField(item.date, "date");
        row.appendChild(dateCell);
        const depositsCell = document.createElement("td");
        depositsCell.className = "data__row";
        depositsCell.textContent = formatField(item.deposits, "deposits");
        row.appendChild(depositsCell);
        const verifiedCell = document.createElement("td");
        verifiedCell.className = "data__row";
        verifiedCell.textContent = formatField(item.verified, "verified");
        row.appendChild(verifiedCell);
        const rejectedCell = document.createElement("td");
        rejectedCell.className = "data__row";
        rejectedCell.textContent = formatField(item.rejected, "rejected");
        row.appendChild(rejectedCell);
        const reviewsCell = document.createElement("td");
        reviewsCell.className = "data__row";
        reviewsCell.textContent = formatField(item.reviews, "reviews");
        row.appendChild(reviewsCell);
        const withdrawalsCell = document.createElement("td");
        withdrawalsCell.className = "data__row";
        withdrawalsCell.textContent = formatField(item.withdrawals, "withdrawals");
        row.appendChild(withdrawalsCell);
        const approvedWithdrawalsCell = document.createElement("td");
        approvedWithdrawalsCell.className = "data__row";
        approvedWithdrawalsCell.textContent = formatField(item.approvedWithdrawals, "approvedWithdrawals");
        row.appendChild(approvedWithdrawalsCell);
        const billableEventsCell = document.createElement("td");
        billableEventsCell.className = "data__row";
        billableEventsCell.textContent = formatField(item.billableEvents, "billableEvents");
        row.appendChild(billableEventsCell);
        dataContainer.appendChild(row);
    });
};

/** Actualiza las gráficas de este reporte; cada serie tiene un archivo independiente. */
const renderDailyCharts = (rows) => {
    chartsContainer.replaceChildren();
    chartsContainer.appendChild(ResumenDepositosPorDiaChart(rows, "Datos de la página consultada."));
    chartsContainer.appendChild(ValidacionesPorDiaChart(rows, "Datos de la página consultada."));
    chartsContainer.appendChild(SesionesDeRetiroPorDiaChart(rows, "Datos de la página consultada."));
    chartsContainer.appendChild(EventosFacturablesPorDiaChart(rows, "Datos de la página consultada."));
    chartsContainer.appendChild(FacturacionPorDiaChart(rows, "Datos de la página consultada."));
};

/** Consulta reporte diario y resuelve los errores HTTP en esta pantalla. */
const fetchDaily = async (page = 1) => {
    if (isLoading) return;
    const errors = dailyValidator(currentFilters);
    if (errors.length) {
        dailyAlertModal.open(errors[0]);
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
    const params = buildDailyParameters(currentFilters);
    try {
        const response = await fetch(`${API_URL}/api/reports/daily?${params.toString()}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        const result = await response.json();
        if (request !== requestNumber) return;
        if (!response.ok) {
            statusText.textContent = result.message || "No fue posible consultar el reporte.";
            if (response.status === 401) auth.authentication.showLogin();
            dailyAlertModal.open(statusText.textContent);
            return;
        }
        if (result.success !== true) throw new Error("La respuesta del reporte no es válida.");
        const rows = result.data;
        if (!Array.isArray(rows)) throw new Error("El reporte no devolvió una lista de registros.");
        currentPage = page;
        if (excelButton) excelButton.button.disabled = false;
        renderDaily(rows);
        renderDailyCharts(rows);
        pageText.textContent = `${rows.length} días consultados`;
        statusText.textContent = result.commercialWarning || rows.find(row => row.billingWarning)?.billingWarning || (rows.length ? "Consulta completada." : "Sin registros para estos filtros.");
    } catch (error) {
        if (request !== requestNumber) return;
        console.error("No fue posible consultar el reporte.", error);
        statusText.textContent = error.message || "No fue posible consultar el reporte.";
        dailyAlertModal.open(statusText.textContent);
    } finally {
        if (request === requestNumber) {
            isLoading = false;
            searchButton.disabled = false;
        }
    }
};

/** Descarga todos los resultados del filtro mediante el endpoint Excel existente. */
const exportDaily = async () => {
    const errors = dailyValidator(currentFilters);
    if (errors.length) { dailyAlertModal.open(errors[0]); return; }
    const params = buildDailyParameters(currentFilters);
    excelButton.button.disabled = true;
    try {
        const response = await fetch(`${API_URL}/api/reports/daily/export?${params.toString()}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) {
            const result = await response.json();
            if (response.status === 401) auth.authentication.showLogin();
            dailyAlertModal.open(result.message || "No fue posible exportar el reporte.");
            return;
        }
        const file = await response.blob();
        if (!file.size || !file.type.includes("spreadsheetml")) {
            throw new Error("El servidor no devolvió un archivo Excel válido.");
        }
        excelButton.save(file, "perfect-flow-daily.xlsx");
    } catch (error) {
        dailyAlertModal.open(error.message || "No fue posible descargar el reporte.");
    } finally {
        excelButton.button.disabled = false;
    }
};

/** Conecta búsqueda, navegación y descarga una vez que la página fue autorizada. */
const initializeDaily = async (session) => {
    currentUser = session.currentUser;
    document.querySelector("#topbarTitle").textContent = "Reporte diario";
    currentFilters = readDailyFilters();
    searchForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (isLoading) return;
        const errors = dailyValidator();
        if (errors.length) { dailyAlertModal.open(errors[0]); return; }
        currentFilters = readDailyFilters();
        const params = buildDailyParameters(currentFilters);
        window.history.replaceState(null, "", "daily.html?" + params.toString());
        void fetchDaily(1);
    });
    previousButton.addEventListener("click", () => { if (currentPage > 1) void fetchDaily(currentPage - 1); });
    nextButton.addEventListener("click", () => { void fetchDaily(currentPage + 1); });
    if (["superadmin", "admin", "moderator", "auditor"].includes(currentUser.role)) {
        excelButton = new ExportExcel({ getFile: exportDaily });
        excelButton.button.disabled = true;
        excelButton.render(document.querySelector("#dailyActions"));
    }
    previousButton.hidden = true;
    nextButton.hidden = true;
    if (currentFilters.startDate && currentFilters.endDate) {
        await fetchDaily(1);
    }
};

auth.protectPage("daily", initializeDaily);
