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
import WithdrawalAlertsDialog from "../components/WithdrawalAlertsDialog.js";
import RiskPolicyView from "../application/RiskPolicyView.js";
import { chart, groupValues, status, groupByDay } from "../utils/ChartPresentation.js";

/** Prepara y presenta la serie «Estado de las sesiones de retiro» a partir del reporte consultado. */
function EstadoDeLasSesionesDeRetiroChart(rows, sampled) {
    return chart(
        "Estado de las sesiones de retiro",
        groupValues(rows, (row) => status(row)),
        sampled,
    );
}

/** Prepara y presenta la serie «Sesiones creadas por fecha» a partir del reporte consultado. */
function SesionesCreadasPorFechaChart(rows) {
    return chart("Sesiones creadas por fecha", groupByDay(rows, "createdAt"));
}

/** Reporte de retiros: filtros, petición, columnas y eventos propios de esta pantalla. */
const auth = new Auth();
const withdrawalsAlertModal = new Modal();
const titleContainer = document.querySelector("#withdrawalsTitle");
const inputsContainer = document.querySelector("#withdrawalsInputs");
const headersContainer = document.querySelector("#withdrawalsHeaders");
const dataContainer = document.querySelector("#withdrawalsRows");
const chartsContainer = document.querySelector("#withdrawalsCharts");
const searchForm = document.querySelector("#withdrawalsFilters");
const searchButton = document.querySelector("#withdrawalsSearch");
const statusText = document.querySelector("#withdrawalsStatus");
const previousButton = document.querySelector("#withdrawalsPrevious");
const nextButton = document.querySelector("#withdrawalsNext");
const pageText = document.querySelector("#withdrawalsPage");
const initialFilters = new URLSearchParams(window.location.search);
let currentPage = 1;
let currentFilters = {};
let requestNumber = 0;
let currentUser = null;
let isLoading = false;
let excelButton;

let riskPolicy;

new Title({ text: "Retiros", className: "report__title" }).render(titleContainer);
new TextContent({ parraf: "Sesiones, cuenta elegida y aprobación", className: "report__subtitle" }).render(titleContainer);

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
    "Sesión",
    "Monto",
    "Nombre del cliente",
    "Estado",
    "CLABE seleccionada",
    "Fecha de creación",
    "Vencimiento",
    "Acciones",
];
headers.forEach((text) => {
    const header = new Headers(text);
    header.render(headersContainer);
});

/** Valida antes de consultar: fechas obligatorias, orden correcto y hasta 31 días calendario. */
const withdrawalsValidator = (values = readWithdrawalsFilters()) => {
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
const readWithdrawalsFilters = () => ({
    clientId: clientIdInput.value.trim(),
    websiteUsernameId: websiteUsernameIdInput.value.trim(),
    status: statusInput.value.trim(),
    startDate: startDateClass.readDate(),
    endDate: endDateClass.readDate(),
});

/** Construye los parámetros visibles de esta consulta, sin modificar su significado. */
const buildWithdrawalsParameters = (filters) => {
    const params = new URLSearchParams();
    if (filters.clientId) params.set("clientId", filters.clientId);
    if (filters.websiteUsernameId) params.set("websiteUsernameId", filters.websiteUsernameId);
    if (filters.status) params.set("status", filters.status);
    if (filters.startDate) params.set("startDate", filters.startDate);
    if (filters.endDate) params.set("endDate", filters.endDate);
    return params;
};

/** Pinta cada columna de retiros; los valores de la API se escriben como texto seguro. */
const renderWithdrawals = (rows) => {
    dataContainer.replaceChildren();
    if (!rows.length) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 10;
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
        const sessionIdCell = document.createElement("td");
        sessionIdCell.className = "data__row";
        sessionIdCell.textContent = formatField(item.sessionId, "sessionId");
        row.appendChild(sessionIdCell);
        const amountCell = document.createElement("td");
        amountCell.className = "data__row";
        amountCell.textContent = formatField(item.amount, "amount");
        row.appendChild(amountCell);
        const customerNameCell = document.createElement("td");
        customerNameCell.className = "data__row";
        customerNameCell.textContent = formatField(item.customerName, "customerName");
        row.appendChild(customerNameCell);
        const statusCell = document.createElement("td");
        statusCell.className = "data__row";
        statusCell.textContent = formatField(item.status, "status");
        statusCell.classList.add("translate-value");
        row.appendChild(statusCell);
        const selectedAccountClabeCell = document.createElement("td");
        selectedAccountClabeCell.className = "data__row";
        selectedAccountClabeCell.textContent = formatField(item.selectedAccount?.clabe, "selectedAccount.clabe");
        row.appendChild(selectedAccountClabeCell);
        const createdAtCell = document.createElement("td");
        createdAtCell.className = "data__row";
        createdAtCell.textContent = formatField(item.createdAt, "createdAt");
        row.appendChild(createdAtCell);
        const expiresAtCell = document.createElement("td");
        expiresAtCell.className = "data__row";
        expiresAtCell.textContent = formatField(item.expiresAt, "expiresAt");
        row.appendChild(expiresAtCell);
        const actionsCell = document.createElement("td");
        actionsCell.className = "data__row";
        if (item.alerts?.length && ["admin", "superadmin", "moderator", "auditor"].includes(currentUser.role)) {
            const detailsButton = document.createElement("button");
            detailsButton.className = "table__action";
            detailsButton.type = "button";
            detailsButton.textContent = "Detalles de alerta";
            detailsButton.addEventListener("click", () => {
                const dialog = new WithdrawalAlertsDialog(item);
                dialog.render(document.querySelector("#mainContent"));
            });
            actionsCell.appendChild(detailsButton);
        } else {
            actionsCell.textContent = item.alerts?.length ? "Detalle restringido" : "Sin alertas";
        }
        row.appendChild(actionsCell);
        dataContainer.appendChild(row);
    });
};

/** Actualiza las gráficas de este reporte; cada serie tiene un archivo independiente. */
const renderWithdrawalsCharts = (rows) => {
    chartsContainer.replaceChildren();
    chartsContainer.appendChild(EstadoDeLasSesionesDeRetiroChart(rows, "Datos de la página consultada."));
    chartsContainer.appendChild(SesionesCreadasPorFechaChart(rows, "Datos de la página consultada."));
};

/** Consulta retiros y resuelve los errores HTTP en esta pantalla. */
const fetchWithdrawals = async (page = 1) => {
    if (isLoading) return;
    const errors = withdrawalsValidator(currentFilters);
    if (errors.length) {
        withdrawalsAlertModal.open(errors[0]);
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
    const params = buildWithdrawalsParameters(currentFilters);
    params.set("page", String(page));
    params.set("limit", "30");
    try {
        const response = await fetch(`${API_URL}/api/reports/withdrawals?${params.toString()}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        const result = await response.json();
        if (request !== requestNumber) return;
        if (!response.ok) {
            statusText.textContent = result.message || "No fue posible consultar el reporte.";
            if (response.status === 401) auth.authentication.showLogin();
            withdrawalsAlertModal.open(statusText.textContent);
            return;
        }
        if (result.success !== true) throw new Error("La respuesta del reporte no es válida.");
        const rows = result.data.rows;
        if (!Array.isArray(rows)) throw new Error("El reporte no devolvió una lista de registros.");
        currentPage = page;
        if (excelButton) excelButton.button.disabled = false;
        renderWithdrawals(rows);
        renderWithdrawalsCharts(rows);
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
        withdrawalsAlertModal.open(statusText.textContent);
    } finally {
        if (request === requestNumber) {
            isLoading = false;
            searchButton.disabled = false;
        }
    }
};

/** Descarga todos los resultados del filtro mediante el endpoint Excel existente. */
const exportWithdrawals = async () => {
    const errors = withdrawalsValidator(currentFilters);
    if (errors.length) { withdrawalsAlertModal.open(errors[0]); return; }
    const params = buildWithdrawalsParameters(currentFilters);
    excelButton.button.disabled = true;
    try {
        const response = await fetch(`${API_URL}/api/reports/withdrawals/export?${params.toString()}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) {
            const result = await response.json();
            if (response.status === 401) auth.authentication.showLogin();
            withdrawalsAlertModal.open(result.message || "No fue posible exportar el reporte.");
            return;
        }
        const file = await response.blob();
        if (!file.size || !file.type.includes("spreadsheetml")) {
            throw new Error("El servidor no devolvió un archivo Excel válido.");
        }
        excelButton.save(file, "perfect-flow-withdrawals.xlsx");
    } catch (error) {
        withdrawalsAlertModal.open(error.message || "No fue posible descargar el reporte.");
    } finally {
        excelButton.button.disabled = false;
    }
};

/** Conecta búsqueda, navegación y descarga una vez que la página fue autorizada. */
const initializeWithdrawals = async (session) => {
    currentUser = session.currentUser;
    document.querySelector("#topbarTitle").textContent = "Retiros";
    currentFilters = readWithdrawalsFilters();
    searchForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (isLoading) return;
        const errors = withdrawalsValidator();
        if (errors.length) { withdrawalsAlertModal.open(errors[0]); return; }
        currentFilters = readWithdrawalsFilters();
        const params = buildWithdrawalsParameters(currentFilters);
        window.history.replaceState(null, "", "withdrawals.html?" + params.toString());
        void fetchWithdrawals(1);
        void renderRiskPolicy();
    });
    previousButton.addEventListener("click", () => { if (currentPage > 1) void fetchWithdrawals(currentPage - 1); });
    nextButton.addEventListener("click", () => { void fetchWithdrawals(currentPage + 1); });
    if (["superadmin", "admin", "moderator", "auditor"].includes(currentUser.role)) {
        excelButton = new ExportExcel({ getFile: exportWithdrawals });
        excelButton.button.disabled = true;
        excelButton.render(document.querySelector("#withdrawalsActions"));
    }
    void renderRiskPolicy();
    if (currentFilters.startDate && currentFilters.endDate) {
        await fetchWithdrawals(1);
    }
};

/** La política consultada corresponde al comercio elegido; el backend verifica su alcance. */
const renderRiskPolicy = async () => {
    const container = document.querySelector("#withdrawalsPolicy");
    container.replaceChildren();
    if (!clientIdInput.value.trim()) {
        container.textContent = "Selecciona una empresa para consultar su configuración de riesgo.";
        return;
    }
    riskPolicy = new RiskPolicyView({
        url: `/api/companies/${encodeURIComponent(clientIdInput.value.trim())}/risk-policy`,
        editable: false,
    });
    await riskPolicy.render(container);
};

auth.protectPage("withdrawals", initializeWithdrawals);
