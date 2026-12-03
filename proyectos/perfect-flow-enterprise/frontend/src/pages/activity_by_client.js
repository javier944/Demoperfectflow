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

/** Prepara y presenta la serie «Sesiones pendientes por cliente» a partir del reporte consultado. */
function SesionesPendientesPorClienteChart(rows, sampled) {
    return chart(
        "Sesiones pendientes por cliente",
        rows.map((row) => ({
            label: row.customerName || row.websiteUsernameId,
            total: row.pendingWithdrawals,
        })),
        sampled,
    );
}

/** Prepara y presenta la serie «Sesiones aprobadas por cliente» a partir del reporte consultado. */
function SesionesAprobadasPorClienteChart(rows) {
    return chart(
        "Sesiones aprobadas por cliente",
        rows.map((row) => ({
            label: row.customerName || row.websiteUsernameId,
            total: row.approvedWithdrawals,
        })),
    );
}

/** Reporte de actividad por cliente: filtros, petición, columnas y eventos propios de esta pantalla. */
const auth = new Auth();
const activityByClientAlertModal = new Modal();
const titleContainer = document.querySelector("#activityByClientTitle");
const inputsContainer = document.querySelector("#activityByClientInputs");
const headersContainer = document.querySelector("#activityByClientHeaders");
const dataContainer = document.querySelector("#activityByClientRows");
const chartsContainer = document.querySelector("#activityByClientCharts");
const searchForm = document.querySelector("#activityByClientFilters");
const searchButton = document.querySelector("#activityByClientSearch");
const statusText = document.querySelector("#activityByClientStatus");
const previousButton = document.querySelector("#activityByClientPrevious");
const nextButton = document.querySelector("#activityByClientNext");
const pageText = document.querySelector("#activityByClientPage");
const initialFilters = new URLSearchParams(window.location.search);
let currentPage = 1;
let currentFilters = {};
let requestNumber = 0;
let currentUser = null;
let isLoading = false;
let excelButton;

new Title({ text: "Actividad por cliente", className: "report__title" }).render(titleContainer);
new TextContent({ parraf: "Depósitos, validaciones bancarias y retiros registrados en el periodo", className: "report__subtitle" }).render(titleContainer);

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
    "Nombre del cliente",
    "Depósitos",
    "Validaciones bancarias",
    "Total de sesiones de retiro",
    "Sesiones de retiro pendientes",
    "Retiros aprobados",
    "Sesiones de retiro rechazadas",
    "Última actividad",
    "Acciones",
];
headers.forEach((text) => {
    const header = new Headers(text);
    header.render(headersContainer);
});

/** Valida antes de consultar: fechas obligatorias, orden correcto y hasta 31 días calendario. */
const activityByClientValidator = (values = readActivityByClientFilters()) => {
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
const readActivityByClientFilters = () => ({
    clientId: clientIdInput.value.trim(),
    websiteUsernameId: websiteUsernameIdInput.value.trim(),
    startDate: startDateClass.readDate(),
    endDate: endDateClass.readDate(),
});

/** Construye los parámetros visibles de esta consulta, sin modificar su significado. */
const buildActivityByClientParameters = (filters) => {
    const params = new URLSearchParams();
    if (filters.clientId) params.set("clientId", filters.clientId);
    if (filters.websiteUsernameId) params.set("websiteUsernameId", filters.websiteUsernameId);
    if (filters.startDate) params.set("startDate", filters.startDate);
    if (filters.endDate) params.set("endDate", filters.endDate);
    return params;
};

/** Pinta cada columna de actividad por cliente; los valores de la API se escriben como texto seguro. */
const renderActivityByClient = (rows) => {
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
        const clientIdCell = document.createElement("td");
        clientIdCell.className = "data__row";
        clientIdCell.textContent = formatField(item.clientId, "clientId");
        row.appendChild(clientIdCell);
        const websiteUsernameIdCell = document.createElement("td");
        websiteUsernameIdCell.className = "data__row";
        websiteUsernameIdCell.textContent = formatField(item.websiteUsernameId, "websiteUsernameId");
        row.appendChild(websiteUsernameIdCell);
        const customerNameCell = document.createElement("td");
        customerNameCell.className = "data__row";
        customerNameCell.textContent = formatField(item.customerName, "customerName");
        row.appendChild(customerNameCell);
        const depositsCell = document.createElement("td");
        depositsCell.className = "data__row";
        depositsCell.textContent = formatField(item.deposits, "deposits");
        row.appendChild(depositsCell);
        const validationsCell = document.createElement("td");
        validationsCell.className = "data__row";
        validationsCell.textContent = formatField(item.validations, "validations");
        row.appendChild(validationsCell);
        const sessionsCell = document.createElement("td");
        sessionsCell.className = "data__row";
        sessionsCell.textContent = formatField(item.sessions, "sessions");
        row.appendChild(sessionsCell);
        const pendingWithdrawalsCell = document.createElement("td");
        pendingWithdrawalsCell.className = "data__row";
        pendingWithdrawalsCell.textContent = formatField(item.pendingWithdrawals, "pendingWithdrawals");
        row.appendChild(pendingWithdrawalsCell);
        const approvedWithdrawalsCell = document.createElement("td");
        approvedWithdrawalsCell.className = "data__row";
        approvedWithdrawalsCell.textContent = formatField(item.approvedWithdrawals, "approvedWithdrawals");
        row.appendChild(approvedWithdrawalsCell);
        const rejectedWithdrawalsCell = document.createElement("td");
        rejectedWithdrawalsCell.className = "data__row";
        rejectedWithdrawalsCell.textContent = formatField(item.rejectedWithdrawals, "rejectedWithdrawals");
        row.appendChild(rejectedWithdrawalsCell);
        const lastActivityDateCell = document.createElement("td");
        lastActivityDateCell.className = "data__row";
        lastActivityDateCell.textContent = formatField(item.lastActivityDate || item.lastSessionDate, "lastActivityDate");
        row.appendChild(lastActivityDateCell);
        const actionsCell = document.createElement("td");
        actionsCell.className = "data__row";
        const filters = {
            clientId: item.clientId,
            websiteUsernameId: item.websiteUsernameId,
            startDate: currentFilters.startDate,
            endDate: currentFilters.endDate,
        };
        const actions = [
            { name: "deposits", label: "Ver depósitos", total: item.deposits },
            { name: "validations", label: "Ver validaciones", total: item.validations },
            { name: "withdrawals", label: "Ver retiros", total: item.sessions },
        ];
        for (const action of actions) {
            if (action.total > 0) {
                const button = document.createElement("button");
                button.className = "table__action";
                button.type = "button";
                button.textContent = action.label;
                button.addEventListener("click", () => auth.navigate(action.name, filters));
                actionsCell.appendChild(button);
            }
        }
        row.appendChild(actionsCell);
        dataContainer.appendChild(row);
    });
};

/** Actualiza las gráficas de este reporte; cada serie tiene un archivo independiente. */
const renderActivityByClientCharts = (rows) => {
    chartsContainer.replaceChildren();
    chartsContainer.appendChild(SesionesPendientesPorClienteChart(rows, "Datos de la página consultada."));
    chartsContainer.appendChild(SesionesAprobadasPorClienteChart(rows, "Datos de la página consultada."));
};

/** Consulta actividad por cliente y resuelve los errores HTTP en esta pantalla. */
const fetchActivityByClient = async (page = 1) => {
    if (isLoading) return;
    const errors = activityByClientValidator(currentFilters);
    if (errors.length) {
        activityByClientAlertModal.open(errors[0]);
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
    const params = buildActivityByClientParameters(currentFilters);
    params.set("page", String(page));
    params.set("limit", "30");
    try {
        const response = await fetch(`${API_URL}/api/reports/activity_by_client?${params.toString()}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        const result = await response.json();
        if (request !== requestNumber) return;
        if (!response.ok) {
            statusText.textContent = result.message || "No fue posible consultar el reporte.";
            if (response.status === 401) auth.authentication.showLogin();
            activityByClientAlertModal.open(statusText.textContent);
            return;
        }
        if (result.success !== true) throw new Error("La respuesta del reporte no es válida.");
        const rows = result.data.rows;
        if (!Array.isArray(rows)) throw new Error("El reporte no devolvió una lista de registros.");
        currentPage = page;
        if (excelButton) excelButton.button.disabled = false;
        renderActivityByClient(rows);
        renderActivityByClientCharts(rows);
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
        activityByClientAlertModal.open(statusText.textContent);
    } finally {
        if (request === requestNumber) {
            isLoading = false;
            searchButton.disabled = false;
        }
    }
};

/** Descarga todos los resultados del filtro mediante el endpoint Excel existente. */
const exportActivityByClient = async () => {
    const errors = activityByClientValidator(currentFilters);
    if (errors.length) { activityByClientAlertModal.open(errors[0]); return; }
    const params = buildActivityByClientParameters(currentFilters);
    excelButton.button.disabled = true;
    try {
        const response = await fetch(`${API_URL}/api/reports/activity_by_client/export?${params.toString()}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) {
            const result = await response.json();
            if (response.status === 401) auth.authentication.showLogin();
            activityByClientAlertModal.open(result.message || "No fue posible exportar el reporte.");
            return;
        }
        const file = await response.blob();
        if (!file.size || !file.type.includes("spreadsheetml")) {
            throw new Error("El servidor no devolvió un archivo Excel válido.");
        }
        excelButton.save(file, "perfect-flow-activity_by_client.xlsx");
    } catch (error) {
        activityByClientAlertModal.open(error.message || "No fue posible descargar el reporte.");
    } finally {
        excelButton.button.disabled = false;
    }
};

/** Conecta búsqueda, navegación y descarga una vez que la página fue autorizada. */
const initializeActivityByClient = async (session) => {
    currentUser = session.currentUser;
    document.querySelector("#topbarTitle").textContent = "Actividad por cliente";
    currentFilters = readActivityByClientFilters();
    searchForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (isLoading) return;
        const errors = activityByClientValidator();
        if (errors.length) { activityByClientAlertModal.open(errors[0]); return; }
        currentFilters = readActivityByClientFilters();
        const params = buildActivityByClientParameters(currentFilters);
        window.history.replaceState(null, "", "activity_by_client.html?" + params.toString());
        void fetchActivityByClient(1);
    });
    previousButton.addEventListener("click", () => { if (currentPage > 1) void fetchActivityByClient(currentPage - 1); });
    nextButton.addEventListener("click", () => { void fetchActivityByClient(currentPage + 1); });
    if (["superadmin", "admin", "moderator", "auditor"].includes(currentUser.role)) {
        excelButton = new ExportExcel({ getFile: exportActivityByClient });
        excelButton.button.disabled = true;
        excelButton.render(document.querySelector("#activityByClientActions"));
    }
    if (currentFilters.startDate && currentFilters.endDate) {
        await fetchActivityByClient(1);
    }
};

auth.protectPage("activity_by_client", initializeActivityByClient);
