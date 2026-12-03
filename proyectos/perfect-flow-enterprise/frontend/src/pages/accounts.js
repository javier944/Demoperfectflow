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
import { chart, groupValues, status } from "../utils/ChartPresentation.js";

/** Prepara y presenta la serie «Estado de las cuentas» a partir del reporte consultado. */
function EstadoDeLasCuentasChart(rows, sampled) {
    return chart(
        "Estado de las cuentas",
        groupValues(rows, (row) => status(row.accounts || {}, "verificationStatus")),
        sampled,
    );
}

/** Prepara y presenta la serie «Habilitación almacenada para retiro» a partir del reporte consultado. */
function HabilitacionAlmacenadaParaRetiroChart(rows) {
    return chart(
        "Habilitación almacenada para retiro",
        groupValues(rows, (row) =>
            row.accounts?.canWithdraw === true ? "Disponible" : "No disponible",
        ),
        "No sustituye la reevaluación en el momento del retiro.",
    );
}

/** Prepara y presenta la serie «Cuentas por procesador» a partir del reporte consultado. */
function CuentasPorProcesadorChart(rows) {
    return chart(
        "Cuentas por procesador",
        groupValues(rows, (row) => formatField(row.accounts?.paymentProcessor, "paymentProcessor")),
    );
}

/** Reporte de cuentas bancarias: filtros, petición, columnas y eventos propios de esta pantalla. */
const auth = new Auth();
const accountsAlertModal = new Modal();
const titleContainer = document.querySelector("#accountsTitle");
const inputsContainer = document.querySelector("#accountsInputs");
const headersContainer = document.querySelector("#accountsHeaders");
const dataContainer = document.querySelector("#accountsRows");
const chartsContainer = document.querySelector("#accountsCharts");
const searchForm = document.querySelector("#accountsFilters");
const searchButton = document.querySelector("#accountsSearch");
const statusText = document.querySelector("#accountsStatus");
const previousButton = document.querySelector("#accountsPrevious");
const nextButton = document.querySelector("#accountsNext");
const pageText = document.querySelector("#accountsPage");
const initialFilters = new URLSearchParams(window.location.search);
let currentPage = 1;
let currentFilters = {};
let requestNumber = 0;
let currentUser = null;
let isLoading = false;
let excelButton;

new Title({ text: "Cuentas bancarias", className: "report__title" }).render(titleContainer);
new TextContent({ parraf: "Cuentas del perfil y elegibilidad almacenada", className: "report__subtitle" }).render(titleContainer);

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

const clabeClass = new Inputs({
    type: "text",
    id: "clabe",
    labelTextContent: "CLABE",
});
clabeClass.render(inputsContainer);
const clabeInput = document.querySelector("#clabe");
clabeInput.value = initialFilters.get("clabe") || "";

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
    "Nombre del cliente",
    "CLABE",
    "Titular bancario",
    "Coincidencia de RFC",
    "Estado bancario",
    "Disponible para retiro",
    "Procesador de pagos",
];
headers.forEach((text) => {
    const header = new Headers(text);
    header.render(headersContainer);
});

/** Valida antes de consultar: fechas obligatorias, orden correcto y hasta 31 días calendario. */
const accountsValidator = (values = readAccountsFilters()) => {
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
const readAccountsFilters = () => ({
    clientId: clientIdInput.value.trim(),
    websiteUsernameId: websiteUsernameIdInput.value.trim(),
    clabe: clabeInput.value.trim(),
    status: statusInput.value.trim(),
    paymentProcessor: paymentProcessorInput.value.trim(),
    startDate: startDateClass.readDate(),
    endDate: endDateClass.readDate(),
});

/** Construye los parámetros visibles de esta consulta, sin modificar su significado. */
const buildAccountsParameters = (filters) => {
    const params = new URLSearchParams();
    if (filters.clientId) params.set("clientId", filters.clientId);
    if (filters.websiteUsernameId) params.set("websiteUsernameId", filters.websiteUsernameId);
    if (filters.clabe) params.set("clabe", filters.clabe);
    if (filters.status) params.set("status", filters.status);
    if (filters.paymentProcessor) params.set("paymentProcessor", filters.paymentProcessor);
    if (filters.startDate) params.set("startDate", filters.startDate);
    if (filters.endDate) params.set("endDate", filters.endDate);
    return params;
};

/** Pinta cada columna de cuentas bancarias; los valores de la API se escriben como texto seguro. */
const renderAccounts = (rows) => {
    dataContainer.replaceChildren();
    if (!rows.length) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 9;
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
        const accountsClabeCell = document.createElement("td");
        accountsClabeCell.className = "data__row";
        accountsClabeCell.textContent = formatField(item.accounts?.clabe, "accounts.clabe");
        row.appendChild(accountsClabeCell);
        const accountsBeneficiaryNameCell = document.createElement("td");
        accountsBeneficiaryNameCell.className = "data__row";
        accountsBeneficiaryNameCell.textContent = formatField(item.accounts?.beneficiaryName, "accounts.beneficiaryName");
        row.appendChild(accountsBeneficiaryNameCell);
        const accountsMatchRfcCell = document.createElement("td");
        accountsMatchRfcCell.className = "data__row";
        accountsMatchRfcCell.textContent = formatField(item.accounts?.matchRfc, "accounts.matchRfc");
        row.appendChild(accountsMatchRfcCell);
        const accountsVerificationStatusCell = document.createElement("td");
        accountsVerificationStatusCell.className = "data__row";
        accountsVerificationStatusCell.textContent = formatField(item.accounts?.verificationStatus, "accounts.verificationStatus");
        accountsVerificationStatusCell.classList.add("translate-value");
        row.appendChild(accountsVerificationStatusCell);
        const accountsCanWithdrawCell = document.createElement("td");
        accountsCanWithdrawCell.className = "data__row";
        accountsCanWithdrawCell.textContent = formatField(item.accounts?.canWithdraw, "accounts.canWithdraw");
        row.appendChild(accountsCanWithdrawCell);
        const accountsPaymentProcessorCell = document.createElement("td");
        accountsPaymentProcessorCell.className = "data__row";
        accountsPaymentProcessorCell.textContent = formatField(item.accounts?.paymentProcessor, "accounts.paymentProcessor");
        row.appendChild(accountsPaymentProcessorCell);
        dataContainer.appendChild(row);
    });
};

/** Actualiza las gráficas de este reporte; cada serie tiene un archivo independiente. */
const renderAccountsCharts = (rows) => {
    chartsContainer.replaceChildren();
    chartsContainer.appendChild(EstadoDeLasCuentasChart(rows, "Datos de la página consultada."));
    chartsContainer.appendChild(HabilitacionAlmacenadaParaRetiroChart(rows, "Datos de la página consultada."));
    chartsContainer.appendChild(CuentasPorProcesadorChart(rows, "Datos de la página consultada."));
};

/** Consulta cuentas bancarias y resuelve los errores HTTP en esta pantalla. */
const fetchAccounts = async (page = 1) => {
    if (isLoading) return;
    const errors = accountsValidator(currentFilters);
    if (errors.length) {
        accountsAlertModal.open(errors[0]);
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
    const params = buildAccountsParameters(currentFilters);
    params.set("page", String(page));
    params.set("limit", "30");
    try {
        const response = await fetch(`${API_URL}/api/reports/accounts?${params.toString()}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        const result = await response.json();
        if (request !== requestNumber) return;
        if (!response.ok) {
            statusText.textContent = result.message || "No fue posible consultar el reporte.";
            if (response.status === 401) auth.authentication.showLogin();
            accountsAlertModal.open(statusText.textContent);
            return;
        }
        if (result.success !== true) throw new Error("La respuesta del reporte no es válida.");
        const rows = result.data.rows;
        if (!Array.isArray(rows)) throw new Error("El reporte no devolvió una lista de registros.");
        currentPage = page;
        if (excelButton) excelButton.button.disabled = false;
        renderAccounts(rows);
        renderAccountsCharts(rows);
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
        accountsAlertModal.open(statusText.textContent);
    } finally {
        if (request === requestNumber) {
            isLoading = false;
            searchButton.disabled = false;
        }
    }
};

/** Descarga todos los resultados del filtro mediante el endpoint Excel existente. */
const exportAccounts = async () => {
    const errors = accountsValidator(currentFilters);
    if (errors.length) { accountsAlertModal.open(errors[0]); return; }
    const params = buildAccountsParameters(currentFilters);
    excelButton.button.disabled = true;
    try {
        const response = await fetch(`${API_URL}/api/reports/accounts/export?${params.toString()}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) {
            const result = await response.json();
            if (response.status === 401) auth.authentication.showLogin();
            accountsAlertModal.open(result.message || "No fue posible exportar el reporte.");
            return;
        }
        const file = await response.blob();
        if (!file.size || !file.type.includes("spreadsheetml")) {
            throw new Error("El servidor no devolvió un archivo Excel válido.");
        }
        excelButton.save(file, "perfect-flow-accounts.xlsx");
    } catch (error) {
        accountsAlertModal.open(error.message || "No fue posible descargar el reporte.");
    } finally {
        excelButton.button.disabled = false;
    }
};

/** Conecta búsqueda, navegación y descarga una vez que la página fue autorizada. */
const initializeAccounts = async (session) => {
    currentUser = session.currentUser;
    document.querySelector("#topbarTitle").textContent = "Cuentas bancarias";
    currentFilters = readAccountsFilters();
    searchForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (isLoading) return;
        const errors = accountsValidator();
        if (errors.length) { accountsAlertModal.open(errors[0]); return; }
        currentFilters = readAccountsFilters();
        const params = buildAccountsParameters(currentFilters);
        window.history.replaceState(null, "", "accounts.html?" + params.toString());
        void fetchAccounts(1);
    });
    previousButton.addEventListener("click", () => { if (currentPage > 1) void fetchAccounts(currentPage - 1); });
    nextButton.addEventListener("click", () => { void fetchAccounts(currentPage + 1); });
    if (["superadmin", "admin", "moderator", "auditor"].includes(currentUser.role)) {
        excelButton = new ExportExcel({ getFile: exportAccounts });
        excelButton.button.disabled = true;
        excelButton.render(document.querySelector("#accountsActions"));
    }
    if (currentFilters.startDate && currentFilters.endDate) {
        await fetchAccounts(1);
    }
};

auth.protectPage("accounts", initializeAccounts);
