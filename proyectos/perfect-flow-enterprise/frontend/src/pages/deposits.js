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
import { chart, groupValues, groupByDay } from "../utils/ChartPresentation.js";

/** Prepara y presenta la serie «Depósitos por procesador» a partir del reporte consultado. */
function DepositosPorProcesadorChart(rows, sampled) {
    return chart(
        "Depósitos por procesador",
        groupValues(rows, (row) => formatField(row.paymentProcessor, "paymentProcessor")),
        sampled,
    );
}

/** Prepara y presenta la serie «Depósitos por fecha» a partir del reporte consultado. */
function DepositosPorFechaChart(rows) {
    return chart("Depósitos por fecha", groupByDay(rows));
}

/** Prepara y presenta la serie «Información bancaria con y sin certeza» a partir del reporte consultado. */
function InformacionBancariaConYSinCertezaChart(rows) {
    return chart(
        "Información bancaria con y sin certeza",
        groupValues(rows, (row) =>
            row.confirmedData === true ? "Con certeza" : "Sin certeza",
        ),
    );
}

/** Reporte de depósitos: filtros, petición, columnas y eventos propios de esta pantalla. */
const auth = new Auth();
const depositsAlertModal = new Modal();
const titleContainer = document.querySelector("#depositsTitle");
const inputsContainer = document.querySelector("#depositsInputs");
const headersContainer = document.querySelector("#depositsHeaders");
const dataContainer = document.querySelector("#depositsRows");
const chartsContainer = document.querySelector("#depositsCharts");
const searchForm = document.querySelector("#depositsFilters");
const searchButton = document.querySelector("#depositsSearch");
const statusText = document.querySelector("#depositsStatus");
const previousButton = document.querySelector("#depositsPrevious");
const nextButton = document.querySelector("#depositsNext");
const pageText = document.querySelector("#depositsPage");
const initialFilters = new URLSearchParams(window.location.search);
let currentPage = 1;
let currentFilters = {};
let requestNumber = 0;
let currentUser = null;
let isLoading = false;
let excelButton;

new Title({ text: "Depósitos", className: "report__title" }).render(titleContainer);
new TextContent({ parraf: "Operaciones y certeza bancaria", className: "report__subtitle" }).render(titleContainer);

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

const paymentProcessorClass = new Inputs({
    type: "text",
    id: "paymentProcessor",
    labelTextContent: "Procesador",
});
paymentProcessorClass.render(inputsContainer);
const paymentProcessorInput = document.querySelector("#paymentProcessor");
paymentProcessorInput.value = initialFilters.get("paymentProcessor") || "";

const transactionIdClass = new Inputs({
    type: "text",
    id: "transactionId",
    labelTextContent: "Transacción",
});
transactionIdClass.render(inputsContainer);
const transactionIdInput = document.querySelector("#transactionId");
transactionIdInput.value = initialFilters.get("transactionId") || "";

const confirmedDataClass = new Inputs({
    type: "text",
    id: "confirmedData",
    labelTextContent: "Datos certeros",
    options: [
        { value: "", text: "Todos" },
        { value: "true", text: "Sí" },
        { value: "false", text: "No" },
    ],
});
confirmedDataClass.render(inputsContainer);
const confirmedDataInput = document.querySelector("#confirmedData");
confirmedDataInput.value = initialFilters.get("confirmedData") || "";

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
    "Referencia del depósito",
    "Procesador de pagos",
    "Monto",
    "Información bancaria certera",
    "Confianza de la evidencia",
    "Verificación bancaria vinculada",
    "Evidencia reutilizada",
    "Fecha de registro",
];
headers.forEach((text) => {
    const header = new Headers(text);
    header.render(headersContainer);
});

/** Valida antes de consultar: fechas obligatorias, orden correcto y hasta 31 días calendario. */
const depositsValidator = (values = readDepositsFilters()) => {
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
const readDepositsFilters = () => ({
    clientId: clientIdInput.value.trim(),
    websiteUsernameId: websiteUsernameIdInput.value.trim(),
    paymentProcessor: paymentProcessorInput.value.trim(),
    transactionId: transactionIdInput.value.trim(),
    confirmedData: confirmedDataInput.value.trim(),
    startDate: startDateClass.readDate(),
    endDate: endDateClass.readDate(),
});

/** Construye los parámetros visibles de esta consulta, sin modificar su significado. */
const buildDepositsParameters = (filters) => {
    const params = new URLSearchParams();
    if (filters.clientId) params.set("clientId", filters.clientId);
    if (filters.websiteUsernameId) params.set("websiteUsernameId", filters.websiteUsernameId);
    if (filters.paymentProcessor) params.set("paymentProcessor", filters.paymentProcessor);
    if (filters.transactionId) params.set("transactionId", filters.transactionId);
    if (filters.confirmedData) params.set("confirmedData", filters.confirmedData);
    if (filters.startDate) params.set("startDate", filters.startDate);
    if (filters.endDate) params.set("endDate", filters.endDate);
    return params;
};

/** Pinta cada columna de depósitos; los valores de la API se escriben como texto seguro. */
const renderDeposits = (rows) => {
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
        const transactionIdCell = document.createElement("td");
        transactionIdCell.className = "data__row";
        transactionIdCell.textContent = formatField(item.transactionId, "transactionId");
        row.appendChild(transactionIdCell);
        const paymentProcessorCell = document.createElement("td");
        paymentProcessorCell.className = "data__row";
        paymentProcessorCell.textContent = formatField(item.paymentProcessor, "paymentProcessor");
        row.appendChild(paymentProcessorCell);
        const amountCell = document.createElement("td");
        amountCell.className = "data__row";
        amountCell.textContent = formatField(item.amount, "amount");
        row.appendChild(amountCell);
        const confirmedDataCell = document.createElement("td");
        confirmedDataCell.className = "data__row";
        confirmedDataCell.textContent = formatField(item.confirmedData, "confirmedData");
        row.appendChild(confirmedDataCell);
        const evidenceTrustCell = document.createElement("td");
        evidenceTrustCell.className = "data__row";
        evidenceTrustCell.textContent = formatField(item.evidenceTrust, "evidenceTrust");
        row.appendChild(evidenceTrustCell);
        const bankVerificationIdCell = document.createElement("td");
        bankVerificationIdCell.className = "data__row";
        bankVerificationIdCell.textContent = formatField(item.bankVerificationId, "bankVerificationId");
        row.appendChild(bankVerificationIdCell);
        const bankVerificationReusedCell = document.createElement("td");
        bankVerificationReusedCell.className = "data__row";
        bankVerificationReusedCell.textContent = formatField(item.bankVerificationReused, "bankVerificationReused");
        row.appendChild(bankVerificationReusedCell);
        const createdDateCell = document.createElement("td");
        createdDateCell.className = "data__row";
        createdDateCell.textContent = formatField(item.createdDate, "createdDate");
        row.appendChild(createdDateCell);
        dataContainer.appendChild(row);
    });
};

/** Actualiza las gráficas de este reporte; cada serie tiene un archivo independiente. */
const renderDepositsCharts = (rows) => {
    chartsContainer.replaceChildren();
    chartsContainer.appendChild(DepositosPorProcesadorChart(rows, "Datos de la página consultada."));
    chartsContainer.appendChild(DepositosPorFechaChart(rows, "Datos de la página consultada."));
    chartsContainer.appendChild(InformacionBancariaConYSinCertezaChart(rows, "Datos de la página consultada."));
};

/** Consulta depósitos y resuelve los errores HTTP en esta pantalla. */
const fetchDeposits = async (page = 1) => {
    if (isLoading) return;
    const errors = depositsValidator(currentFilters);
    if (errors.length) {
        depositsAlertModal.open(errors[0]);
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
    const params = buildDepositsParameters(currentFilters);
    params.set("page", String(page));
    params.set("limit", "30");
    try {
        const response = await fetch(`${API_URL}/api/reports/deposits?${params.toString()}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        const result = await response.json();
        if (request !== requestNumber) return;
        if (!response.ok) {
            statusText.textContent = result.message || "No fue posible consultar el reporte.";
            if (response.status === 401) auth.authentication.showLogin();
            depositsAlertModal.open(statusText.textContent);
            return;
        }
        if (result.success !== true) throw new Error("La respuesta del reporte no es válida.");
        const rows = result.data.rows;
        if (!Array.isArray(rows)) throw new Error("El reporte no devolvió una lista de registros.");
        currentPage = page;
        if (excelButton) excelButton.button.disabled = false;
        renderDeposits(rows);
        renderDepositsCharts(rows);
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
        depositsAlertModal.open(statusText.textContent);
    } finally {
        if (request === requestNumber) {
            isLoading = false;
            searchButton.disabled = false;
        }
    }
};

/** Descarga todos los resultados del filtro mediante el endpoint Excel existente. */
const exportDeposits = async () => {
    const errors = depositsValidator(currentFilters);
    if (errors.length) { depositsAlertModal.open(errors[0]); return; }
    const params = buildDepositsParameters(currentFilters);
    excelButton.button.disabled = true;
    try {
        const response = await fetch(`${API_URL}/api/reports/deposits/export?${params.toString()}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
            signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) {
            const result = await response.json();
            if (response.status === 401) auth.authentication.showLogin();
            depositsAlertModal.open(result.message || "No fue posible exportar el reporte.");
            return;
        }
        const file = await response.blob();
        if (!file.size || !file.type.includes("spreadsheetml")) {
            throw new Error("El servidor no devolvió un archivo Excel válido.");
        }
        excelButton.save(file, "perfect-flow-deposits.xlsx");
    } catch (error) {
        depositsAlertModal.open(error.message || "No fue posible descargar el reporte.");
    } finally {
        excelButton.button.disabled = false;
    }
};

/** Conecta búsqueda, navegación y descarga una vez que la página fue autorizada. */
const initializeDeposits = async (session) => {
    currentUser = session.currentUser;
    document.querySelector("#topbarTitle").textContent = "Depósitos";
    currentFilters = readDepositsFilters();
    searchForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (isLoading) return;
        const errors = depositsValidator();
        if (errors.length) { depositsAlertModal.open(errors[0]); return; }
        currentFilters = readDepositsFilters();
        const params = buildDepositsParameters(currentFilters);
        window.history.replaceState(null, "", "deposits.html?" + params.toString());
        void fetchDeposits(1);
    });
    previousButton.addEventListener("click", () => { if (currentPage > 1) void fetchDeposits(currentPage - 1); });
    nextButton.addEventListener("click", () => { void fetchDeposits(currentPage + 1); });
    if (["superadmin", "admin", "moderator", "auditor"].includes(currentUser.role)) {
        excelButton = new ExportExcel({ getFile: exportDeposits });
        excelButton.button.disabled = true;
        excelButton.render(document.querySelector("#depositsActions"));
    }
    if (currentFilters.startDate && currentFilters.endDate) {
        await fetchDeposits(1);
    }
};

auth.protectPage("deposits", initializeDeposits);
