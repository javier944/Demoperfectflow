import "../styles/index.css";
import Auth from "../components/Auth.js";
import { Title } from "../components/Title.js";
import { TextContent } from "../components/TextContent.js";
import { Headers } from "../components/Headers.js";
import { Modal } from "../components/Modal.js";
import { API_URL } from "../config.js";
import { formatField } from "../utils/ReportFields.js";
import { Inputs } from "../components/Inputs.js";
import { DateInput } from "../components/DateInput.js";
import { getReportPeriodError } from "../utils/ReportDateRange.js";
import { chartGrid, chart } from "../utils/ChartPresentation.js";

/** Clientes registrados por comercio según el resumen del servidor. */
function ClientesPorEmpresaChart(rows) {
    return chart("Clientes por empresa", rows.map(row => ({ label: row.clientId, total: row.customers })));
}

/** Cantidad de depósitos por comercio, sin sumar importes de distintas monedas. */
function DepositosPorEmpresaChart(rows) {
    return chart("Depósitos por empresa", rows.map(row => ({ label: row.clientId, total: row.deposits })));
}

/** Distribuye las gráficas independientes del resumen de empresas. */
function ResumenClientesChart(data) {
    return chartGrid(ClientesPorEmpresaChart(data.rows), DepositosPorEmpresaChart(data.rows));
}

/** Actividad por empresa: controles y columnas propios de esta página. */
const auth = new Auth();
const alertModal = new Modal();
const titleContainer = document.querySelector("#clientsSummaryTitle");
const inputsContainer = document.querySelector("#clientsSummaryInputs");
const headersContainer = document.querySelector("#clientsSummaryHeaders");
const dataContainer = document.querySelector("#clientsSummaryRows");
const chartsContainer = document.querySelector("#clientsSummaryCharts");
const searchForm = document.querySelector("#clientsSummaryFilters");
const searchButton = document.querySelector("#clientsSummarySearch");
const statusText = document.querySelector("#clientsSummaryStatus");
const previousButton = document.querySelector("#clientsSummaryPrevious");
const nextButton = document.querySelector("#clientsSummaryNext");
const pageText = document.querySelector("#clientsSummaryPage");
const initial = new URLSearchParams(window.location.search);
let currentPage = 1;
let appliedFilters = {};
let isLoading = false;

new Title({ text: "Actividad por empresa", className: "report__title" }).render(titleContainer);
new TextContent({ parraf: "Resumen de operaciones por comercio, con período y empresa opcionales según permisos.", className: "report__subtitle" }).render(titleContainer);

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
    "Clientes",
    "Depósitos",
    "Validaciones",
    "Evidencias por depósito",
    "Verificaciones manuales",
    "Cuentas con certeza",
    "Otras validaciones",
    "Retiros",
];
headers.forEach(text => new Headers(text).render(headersContainer));

const readClientsSummaryFilters = () => ({
    startDate: startDateClass.readDate(),
    endDate: endDateClass.readDate(),
    clientId: clientIdInput.value.trim(),
});

const clientsSummaryValidator = (values) => {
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
const renderClientsSummary = (rows) => {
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
    rows.forEach(item => {
        const row = document.createElement("tr");
        row.className = "report__row";
        const clientIdCell = document.createElement("td");
        clientIdCell.className = "data__row";
        clientIdCell.textContent = formatField(item.clientId, "clientId");
        row.appendChild(clientIdCell);
        const customersCell = document.createElement("td");
        customersCell.className = "data__row";
        customersCell.textContent = formatField(item.customers, "customers");
        row.appendChild(customersCell);
        const depositsCell = document.createElement("td");
        depositsCell.className = "data__row";
        depositsCell.textContent = formatField(item.deposits, "deposits");
        row.appendChild(depositsCell);
        const validationsCell = document.createElement("td");
        validationsCell.className = "data__row";
        validationsCell.textContent = formatField(item.validations, "validations");
        row.appendChild(validationsCell);
        const depositValidationsCell = document.createElement("td");
        depositValidationsCell.className = "data__row";
        depositValidationsCell.textContent = formatField(item.depositValidations, "depositValidations");
        row.appendChild(depositValidationsCell);
        const manualValidationsCell = document.createElement("td");
        manualValidationsCell.className = "data__row";
        manualValidationsCell.textContent = formatField(item.manualValidations, "manualValidations");
        row.appendChild(manualValidationsCell);
        const certifiedAccountsCell = document.createElement("td");
        certifiedAccountsCell.className = "data__row";
        certifiedAccountsCell.textContent = formatField(item.certifiedAccounts, "certifiedAccounts");
        row.appendChild(certifiedAccountsCell);
        const otherValidationsCell = document.createElement("td");
        otherValidationsCell.className = "data__row";
        otherValidationsCell.textContent = formatField(item.otherValidations, "otherValidations");
        row.appendChild(otherValidationsCell);
        const withdrawalsCell = document.createElement("td");
        withdrawalsCell.className = "data__row";
        withdrawalsCell.textContent = formatField(item.withdrawals, "withdrawals");
        row.appendChild(withdrawalsCell);
        dataContainer.appendChild(row);
    });
};

/** Consulta actividad por empresa con parámetros explícitos y manejo local de errores HTTP. */
const fetchClientsSummary = async (page = 1) => {
    if (isLoading) return;
    const errors = clientsSummaryValidator(appliedFilters);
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
        const response = await fetch(`${API_URL}/api/enterprise/clients/summary?${params.toString()}`, {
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
        renderClientsSummary(result.data.rows);
        currentPage = page;
        chartsContainer.appendChild(ResumenClientesChart(result.data));
        statusText.textContent = result.data.rows.length ? "Consulta completada." : "Sin registros para estos filtros.";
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

auth.protectPage("clients-summary", async (session) => {
    document.querySelector("#topbarTitle").textContent = "Actividad por empresa";
    appliedFilters = readClientsSummaryFilters();
    searchForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (isLoading) return;
        const values = readClientsSummaryFilters();
        const errors = clientsSummaryValidator(values);
        if (errors.length) { alertModal.open(errors[0]); return; }
        appliedFilters = values;
        void fetchClientsSummary(1);
    });
    previousButton.addEventListener("click", () => { if (currentPage > 1) void fetchClientsSummary(currentPage - 1); });
    nextButton.addEventListener("click", () => { void fetchClientsSummary(currentPage + 1); });
    previousButton.hidden = true;
    nextButton.hidden = true;
    if (appliedFilters.startDate && appliedFilters.endDate) {
        await fetchClientsSummary(1);
    }
});
