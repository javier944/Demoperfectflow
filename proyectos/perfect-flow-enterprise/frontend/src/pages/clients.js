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
import CustomerRiskHistory from "../components/CustomerRiskHistory.js";
import { openReportDialog } from "../components/ReportDialog.js";
import { chart, groupValues, status, groupByDay } from "../utils/ChartPresentation.js";

/** Prepara y presenta la serie «Clientes según estado KYC» a partir del reporte consultado. */
function ClientesSegunEstadoKYCChart(rows, sampled) {
    return chart(
        "Clientes según estado KYC",
        groupValues(rows, (row) => status(row, "webSiteKycStatus")),
        sampled,
    );
}

/** Prepara y presenta la serie «Registros de clientes por día» a partir del reporte consultado. */
function RegistrosDeClientesPorDiaChart(rows) {
    return chart("Registros de clientes por día", groupByDay(rows, "createdAt"));
}

/** Reporte de clientes: filtros, petición, columnas y eventos propios de esta pantalla. */
const auth = new Auth();
const clientsAlertModal = new Modal();
const titleContainer = document.querySelector("#clientsTitle");
const inputsContainer = document.querySelector("#clientsInputs");
const headersContainer = document.querySelector("#clientsHeaders");
const dataContainer = document.querySelector("#clientsRows");
const chartsContainer = document.querySelector("#clientsCharts");
const searchForm = document.querySelector("#clientsFilters");
const searchButton = document.querySelector("#clientsSearch");
const statusText = document.querySelector("#clientsStatus");
const previousButton = document.querySelector("#clientsPrevious");
const nextButton = document.querySelector("#clientsNext");
const pageText = document.querySelector("#clientsPage");
const initialFilters = new URLSearchParams(window.location.search);
let currentPage = 1;
let currentFilters = {};
let requestNumber = 0;
let currentUser = null;
let isLoading = false;
let excelButton;

new Title({ text: "Clientes", className: "report__title" }).render(titleContainer);
new TextContent({ parraf: "Perfiles, score del perfil y último score de retiro por separado. Balance calculado*: depósitos registrados menos retiros aprobados y pagados; no es saldo bancario ni cartera disponible. Las fechas incluyen actividad en el período, aunque el cliente se haya registrado antes. Puedes filtrar solo por alta.", className: "report__subtitle" }).render(titleContainer);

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

const customerNameClass = new Inputs({
    type: "text",
    id: "customerName",
    labelTextContent: "Nombre",
});
customerNameClass.render(inputsContainer);
const customerNameInput = document.querySelector("#customerName");
customerNameInput.value = initialFilters.get("customerName") || "";

const statusClass = new Inputs({
    type: "text",
    id: "status",
    labelTextContent: "Estado",
    options: [
        { value: "", text: "Todos" },
        { value: "not_verified", text: "Sin verificar" },
        { value: "pending", text: "Pendiente" },
        { value: "verified", text: "Verificado" },
        { value: "rejected", text: "Rechazado" },
    ],
});
statusClass.render(inputsContainer);
const statusInput = document.querySelector("#status");
statusInput.value = initialFilters.get("status") || "";

const startDateClass = new DateInput({
    id: "startDate",
    labelTextContent: "Creación del perfil: desde",
});
startDateClass.render(inputsContainer);
startDateClass.update(initialFilters.get("startDate"));

const endDateClass = new DateInput({
    id: "endDate",
    labelTextContent: "Creación del perfil: hasta",
});
endDateClass.render(inputsContainer);
const dateBasisLabel = document.createElement("label");
dateBasisLabel.className = "risk-field";
dateBasisLabel.textContent = "Criterio de fecha";
const dateBasisInput = document.createElement("select");
for (const [value, text] of [["activity", "Actividad o alta en el período"], ["created", "Solo fecha de alta del perfil"]]) {
    const option = document.createElement("option"); option.value = value; option.textContent = text; dateBasisInput.append(option);
}
dateBasisInput.value = initialFilters.get("dateBasis") || "activity";
dateBasisLabel.append(dateBasisInput); inputsContainer.append(dateBasisLabel);

endDateClass.update(initialFilters.get("endDate"));

const headers = [
    "ID de empresa",
    "ID del cliente",
    "Nombre del cliente",
    "Depósitos acumulados",
    "Retiros solicitados",
    "Pendientes / revisión",
    "Aprobados sin pago",
    "Rechazados",
    "Retiros pagados",
    "Balance calculado*",
    "Estado KYC",
    "Score del perfil",
    "Último score de retiro",
    "Cobertura",
    "Última evaluación",
    "Proveedor KYC",
    "Fecha de creación",
    "Acciones",
];
headers.forEach((text) => {
    const header = new Headers(text);
    header.render(headersContainer);
});

/** Valida antes de consultar: fechas obligatorias, orden correcto y hasta 31 días calendario. */
const clientsValidator = (values = readClientsFilters()) => {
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
const readClientsFilters = () => ({
    clientId: clientIdInput.value.trim(),
    websiteUsernameId: websiteUsernameIdInput.value.trim(),
    customerName: customerNameInput.value.trim(),
    status: statusInput.value.trim(),
    dateBasis: dateBasisInput.value,
    startDate: startDateClass.readDate(),
    endDate: endDateClass.readDate(),
});

/** Construye los parámetros visibles de esta consulta, sin modificar su significado. */
const buildClientsParameters = (filters) => {
    const params = new URLSearchParams();
    if (filters.clientId) params.set("clientId", filters.clientId);
    if (filters.websiteUsernameId) params.set("websiteUsernameId", filters.websiteUsernameId);
    if (filters.customerName) params.set("customerName", filters.customerName);
    if (filters.status) params.set("status", filters.status);
    params.set("dateBasis", filters.dateBasis || "activity");
    if (filters.startDate) params.set("startDate", filters.startDate);
    if (filters.endDate) params.set("endDate", filters.endDate);
    return params;
};

/** Pinta cada columna de clientes; los valores de la API se escriben como texto seguro. */
const renderClients = (rows) => {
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
        const depositsTotalCell = document.createElement("td");
        depositsTotalCell.className = "data__row";
        // El backend devuelve una cifra por divisa (p. ej. "100.00 MXN · 5.00 USD").
        // Convertir ese texto con Number(...) producía NaN y perdía la moneda.
        depositsTotalCell.textContent = typeof item.depositsTotal === "string"
            ? item.depositsTotal
            : formatField(item.depositsTotal, "depositsTotal");
        row.appendChild(depositsTotalCell);
        const requestedCell = document.createElement("td");
        requestedCell.className = "data__row";
        requestedCell.textContent = item.withdrawalsRequestedTotal ?? "Sin dato";
        requestedCell.title = "Solicitudes confirmadas de todos los estados, sin sumar alertas ni aperturas del modal.";
        row.appendChild(requestedCell);
        const pendingCell = document.createElement("td");
        pendingCell.className = "data__row";
        pendingCell.textContent = item.withdrawalsPendingTotal ?? "Sin dato";
        pendingCell.title = "Estados pending y review. No incluye los aprobados ni los pagados.";
        row.appendChild(pendingCell);
        const approvedCell = document.createElement("td");
        approvedCell.className = "data__row";
        approvedCell.textContent = item.withdrawalsApprovedTotal ?? "Sin dato";
        approvedCell.title = "Aprobación registrada; todavía no es un pago confirmado.";
        row.appendChild(approvedCell);
        const rejectedCell = document.createElement("td");
        rejectedCell.className = "data__row";
        rejectedCell.textContent = item.withdrawalsRejectedTotal ?? "Sin dato";
        row.appendChild(rejectedCell);
        const withdrawalsTotalCell = document.createElement("td");
        withdrawalsTotalCell.className = "data__row";
        withdrawalsTotalCell.textContent = typeof item.withdrawalsTotal === "string"
            ? item.withdrawalsTotal
            : formatField(item.withdrawalsTotal, "withdrawalsTotal");
        row.appendChild(withdrawalsTotalCell);
        const officialBalanceCell = document.createElement("td");
        officialBalanceCell.className = "data__row";
        officialBalanceCell.textContent = item.operationalBalance ?? "Sin dato";
        officialBalanceCell.title = item.operationalBalanceMessage || "Estimación de movimientos, no saldo bancario ni cartera disponible.";
        row.appendChild(officialBalanceCell);
        const webSiteKycStatusCell = document.createElement("td");
        webSiteKycStatusCell.className = "data__row";
        webSiteKycStatusCell.textContent = formatField(item.webSiteKycStatus, "webSiteKycStatus");
        webSiteKycStatusCell.classList.add("translate-value");
        row.appendChild(webSiteKycStatusCell);
        const customerRiskScoreCell = document.createElement("td");
        customerRiskScoreCell.className = "data__row";
        const displayedScore = item.customerRiskScore;
        const displayedCoverage = item.latestWithdrawalRiskCoverage ?? item.lastRiskCoverage;
        const displayedDate = item.latestWithdrawalRiskEvaluatedAt ?? item.lastRiskEvaluatedAt;
        const sourceLabel = item.latestWithdrawalRiskSource || item.lastRiskSourceLabel || "Sin evaluación";
        customerRiskScoreCell.textContent = typeof displayedScore === "number" && Number.isFinite(displayedScore)
            ? `${displayedScore}/100`
            : "Sin score del perfil";
        customerRiskScoreCell.title = "Evaluación general del perfil. No es el score del último retiro.";
        row.appendChild(customerRiskScoreCell);
        const withdrawalRiskScoreCell = document.createElement("td");
        withdrawalRiskScoreCell.className = "data__row";
        withdrawalRiskScoreCell.textContent = typeof item.latestWithdrawalRiskScore === "number"
            ? `${item.latestWithdrawalRiskScore}/100`
            : "Sin retiro evaluado";
        withdrawalRiskScoreCell.title = `${sourceLabel}. Acción: ${item.latestWithdrawalRiskAction || "Sin dato"}. Política: ${item.latestWithdrawalRiskPolicyVersion ?? "Sin dato"}`;
        row.appendChild(withdrawalRiskScoreCell);
        const customerRiskCoverageCell = document.createElement("td");
        customerRiskCoverageCell.className = "data__row";
        customerRiskCoverageCell.textContent = formatField(displayedCoverage, "customerRiskCoverage");
        if (Number.isInteger(item.latestWithdrawalRiskEvaluatedRules) && Number.isInteger(item.latestWithdrawalRiskTotalRules)) {
            customerRiskCoverageCell.textContent += ` (${item.latestWithdrawalRiskEvaluatedRules}/${item.latestWithdrawalRiskTotalRules})`;
        }
        row.appendChild(customerRiskCoverageCell);
        const riskEvaluatedAtCell = document.createElement("td");
        riskEvaluatedAtCell.className = "data__row";
        riskEvaluatedAtCell.textContent = formatField(displayedDate, "riskEvaluatedAt");
        riskEvaluatedAtCell.title = sourceLabel;
        row.appendChild(riskEvaluatedAtCell);
        const kycProviderCell = document.createElement("td");
        kycProviderCell.className = "data__row";
        kycProviderCell.textContent = formatField(item.kycProvider, "kycProvider");
        row.appendChild(kycProviderCell);
        const createdAtCell = document.createElement("td");
        createdAtCell.className = "data__row";
        createdAtCell.textContent = formatField(item.createdAt, "createdAt");
        row.appendChild(createdAtCell);
        const actionsCell = document.createElement("td");
        actionsCell.className = "data__row";
        const summaryButton = document.createElement("button");
        summaryButton.className = "table__action";
        summaryButton.type = "button";
        summaryButton.textContent = "Retiros y score";
        summaryButton.addEventListener("click", () => renderClientSummary(item));
        actionsCell.appendChild(summaryButton);
        const historyButton = document.createElement("button");
        historyButton.className = "table__action";
        historyButton.type = "button";
        historyButton.textContent = "Historial del perfil";
        historyButton.addEventListener("click", () => {
            new CustomerRiskHistory(item, currentUser).render(document.querySelector("#mainContent"));
        });
        actionsCell.appendChild(historyButton);
        row.appendChild(actionsCell);
        dataContainer.appendChild(row);
    });
};

/**
 * Expone los acumulados y la evidencia que produjo el score mostrado.
 * No consulta alertas abiertas únicamente ni deduce pagos a partir del riesgo.
 * El snapshot del perfil se distingue de la evaluación particular de un retiro.
 */
const renderClientSummary = (customer) => {
    const content = document.createElement("section");
    content.className = "customer-risk-history";
    const scope = document.createElement("p");
    scope.textContent = `Comercio ${customer.clientId} · Cliente ${customer.websiteUsernameId}. Totales históricos por estado y moneda.`;
    const balanceInfo = document.createElement("p");
    balanceInfo.textContent = `Balance calculado: ${customer.operationalBalance ?? "Sin dato"}. ${customer.operationalBalanceMessage || "No equivale al saldo del comercio."}`;
    content.appendChild(balanceInfo);
    content.appendChild(scope);
    const totalsTitle = document.createElement("h4");
    totalsTitle.textContent = `Retiros confirmados: ${customer.withdrawalsCount ?? "Sin dato"}`;
    content.appendChild(totalsTitle);
    const explanation = document.createElement("p");
    explanation.textContent = "Solicitados incluye todos los movimientos confirmados. Aprobados, rechazados, cancelados, fallidos y devueltos no se presentan como pagos. Abrir o cerrar el modal no crea un retiro en estos totales.";
    content.appendChild(explanation);
    const statusLabels = {
        pending: "Pendientes",
        review: "En revisión",
        approved: "Aprobados sin pago",
        rejected: "Rechazados",
        paid: "Pago confirmado por el comercio",
        failed: "Fallidos",
        canceled: "Cancelados",
        returned: "Devueltos",
        unknown: "Estado no registrado"
    };
    for (const group of customer.withdrawalsByStatus || []) {
        const line = document.createElement("p");
        line.textContent = `${statusLabels[group.status] || group.status}: ${group.count} solicitud(es) · ${group.total}`;
        content.appendChild(line);
    }
    if (!customer.withdrawalsByStatus?.length) {
        const empty = document.createElement("p");
        empty.textContent = "No hay movimientos confirmados en el resumen recibido.";
        content.appendChild(empty);
    }
    const scoreTitle = document.createElement("h4");
    scoreTitle.textContent = "Última evaluación de retiro con score";
    content.appendChild(scoreTitle);
    const details = customer.latestWithdrawalRiskDetails;
    const score = document.createElement("p");
    score.textContent = details
        ? `${details.score}/100 · Retiro ${details.sessionId || "sin referencia"} · ${formatField(details.evaluatedAt, "riskEvaluatedAt")}`
        : "Sin evaluación con score disponible.";
    content.appendChild(score);
    const note = document.createElement("p");
    note.textContent = "El score del retiro es histórico y se mantiene separado del score del perfil. No se suman ni promedian.";
    content.appendChild(note);
    if (details) {
        const actions = { allow: "Permitir", notify: "Notificar", review: "Revisar", reject: "Rechazar" };
        const evidence = document.createElement("p");
        evidence.textContent = `Acción: ${actions[details.action] || details.action || "No registrada"}. Política: ${details.policyVersion ?? "No registrada"}. Retiro: ${details.sessionId || "Evaluación del perfil"}. Cobertura: ${formatField(details.status, "customerRiskCoverage")}${Number.isInteger(details.evaluatedRules) && Number.isInteger(details.totalRules) ? ` (${details.evaluatedRules}/${details.totalRules})` : ""}.`;
        content.appendChild(evidence);
        for (const rule of details.rules || []) {
            const line = document.createElement("p");
            line.textContent = `${rule.label || rule.code} · ${rule.state || "Sin estado"} · ${rule.points ?? "Sin dato"} puntos · ${rule.explanation || "Sin explicación registrada"}`;
            content.appendChild(line);
        }
    }
    const profile = document.createElement("p");
    profile.textContent = `Score del perfil: bruto ${customer.customerRiskRawScore ?? customer.customerRiskScore ?? "Sin score"}; efectivo ${customer.customerRiskEffectiveScore ?? customer.customerRiskScore ?? "Sin score"} · ${formatField(customer.riskEvaluatedAt, "riskEvaluatedAt")}. Una reevaluación sin score NO invalida la puntuación de un retiro. El historial se consulta por separado.`;
    content.appendChild(profile);
    openReportDialog(document.querySelector("#mainContent"), "Retiros y score · " + customer.websiteUsernameId, content);
};

/** Actualiza las gráficas de este reporte; cada serie tiene un archivo independiente. */
const renderClientsCharts = (rows) => {
    chartsContainer.replaceChildren();
    chartsContainer.appendChild(ClientesSegunEstadoKYCChart(rows, "Datos de la página consultada."));
    chartsContainer.appendChild(RegistrosDeClientesPorDiaChart(rows, "Datos de la página consultada."));
};

/** Consulta clientes y resuelve los errores HTTP en esta pantalla. */
const fetchClients = async (page = 1) => {
    if (isLoading) return;
    const errors = clientsValidator(currentFilters);
    if (errors.length) {
        statusText.textContent = errors[0];
        clientsAlertModal.open(errors[0]);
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
    const params = buildClientsParameters(currentFilters);
    params.set("page", String(page));
    params.set("limit", "30");
    try {
        const response = await fetch(`${API_URL}/api/reports/clients?${params.toString()}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        const contentType = response.headers.get("content-type") || "";
        if (!contentType.includes("json")) {
            throw new Error(`La consulta de Clientes recibió HTTP ${response.status} sin una respuesta JSON. Revisa la URL y el backend del panel.`);
        }
        const result = await response.json();
        if (request !== requestNumber) return;
        if (!response.ok) {
            const detail = result.code ? ` [${result.code}]` : "";
            const reference = result.requestId ? ` Referencia: ${result.requestId}.` : "";
            statusText.textContent = (result.message || "No fue posible consultar Clientes.") + detail + reference;
            if (response.status === 401) auth.authentication.showLogin();
            clientsAlertModal.open(statusText.textContent);
            return;
        }
        if (result.success !== true) throw new Error("La respuesta del reporte no es válida.");
        const rows = result.data?.rows;
        if (!Array.isArray(rows)) throw new Error("El reporte no devolvió una lista de registros.");
        currentPage = page;
        renderClients(rows);
        renderClientsCharts(rows);
        if (excelButton) excelButton.button.disabled = false;
        const total = Number(result.data.total);
        const limit = Number(result.data.limit) || 30;
        pageText.textContent = `Página ${page} · ${Number.isFinite(total) ? total : rows.length} registros`;
        previousButton.disabled = page <= 1;
        nextButton.disabled = Number.isFinite(total) ? page * limit >= total : rows.length < limit;
        statusText.textContent = rows.length
            ? `Consulta completada. Clientes con ${currentFilters.dateBasis === "created" ? "alta" : "actividad o alta"} del ${currentFilters.startDate} al ${currentFilters.endDate}.`
            : `No hay clientes con ${currentFilters.dateBasis === "created" ? "alta" : "actividad o alta"} del ${currentFilters.startDate} al ${currentFilters.endDate} con estos filtros.`;
    } catch (error) {
        if (request !== requestNumber) return;
        console.error("No fue posible consultar el reporte.", error);
        statusText.textContent = error.message || "No fue posible consultar el reporte.";
        clientsAlertModal.open(statusText.textContent);
    } finally {
        if (request === requestNumber) {
            isLoading = false;
            searchButton.disabled = false;
        }
    }
};

/** Descarga todos los resultados del filtro mediante el endpoint Excel existente. */
const exportClients = async () => {
    const errors = clientsValidator(currentFilters);
    if (errors.length) { clientsAlertModal.open(errors[0]); return; }
    const params = buildClientsParameters(currentFilters);
    excelButton.button.disabled = true;
    try {
        const response = await fetch(`${API_URL}/api/reports/clients/export?${params.toString()}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) {
            const result = await response.json();
            if (response.status === 401) auth.authentication.showLogin();
            clientsAlertModal.open(result.message || "No fue posible exportar el reporte.");
            return;
        }
        const file = await response.blob();
        if (!file.size || !file.type.includes("spreadsheetml")) {
            throw new Error("El servidor no devolvió un archivo Excel válido.");
        }
        excelButton.save(file, "perfect-flow-clients.xlsx");
    } catch (error) {
        clientsAlertModal.open(error.message || "No fue posible descargar el reporte.");
    } finally {
        excelButton.button.disabled = false;
    }
};

/** Conecta búsqueda, navegación y descarga una vez que la página fue autorizada. */
const initializeClients = async (session) => {
    currentUser = session.currentUser;
    document.querySelector("#topbarTitle").textContent = "Clientes";
    currentFilters = readClientsFilters();
    searchForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (isLoading) return;
        const errors = clientsValidator();
        if (errors.length) { clientsAlertModal.open(errors[0]); return; }
        currentFilters = readClientsFilters();
        const params = buildClientsParameters(currentFilters);
        window.history.replaceState(null, "", "clients.html?" + params.toString());
        void fetchClients(1);
    });
    previousButton.addEventListener("click", () => { if (currentPage > 1) void fetchClients(currentPage - 1); });
    nextButton.addEventListener("click", () => { void fetchClients(currentPage + 1); });
    if (["superadmin", "admin", "moderator", "auditor"].includes(currentUser.role)) {
        excelButton = new ExportExcel({ getFile: exportClients });
        excelButton.button.disabled = true;
        excelButton.render(document.querySelector("#clientsActions"));
    }
    // La carga inicial también valida y muestra cualquier período incompleto o inválido.
    await fetchClients(1);
};

auth.protectPage("clients", initializeClients);
