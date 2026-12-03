import "../styles/index.css";
import Auth from "../components/Auth.js";
import { Title } from "../components/Title.js";
import { TextContent } from "../components/TextContent.js";
import { Headers } from "../components/Headers.js";
import { Modal } from "../components/Modal.js";
import { API_URL } from "../config.js";
import { formatField } from "../utils/ReportFields.js";
import { chart, groupValues } from "../utils/ChartPresentation.js";

/** Cuenta las acciones administrativas recibidas; no cambia el historial de auditoría. */
function AccionesAdministrativasChart(data) {
    return chart("Acciones registradas", groupValues(data.rows, row => row.action), "Datos de la consulta de auditoría.");
}

/** Auditoría: controles y columnas propios de esta página. */
const auth = new Auth();
const alertModal = new Modal();
const titleContainer = document.querySelector("#auditTitle");
const inputsContainer = document.querySelector("#auditInputs");
const headersContainer = document.querySelector("#auditHeaders");
const dataContainer = document.querySelector("#auditRows");
const chartsContainer = document.querySelector("#auditCharts");
const searchForm = document.querySelector("#auditFilters");
const searchButton = document.querySelector("#auditSearch");
const statusText = document.querySelector("#auditStatus");
const previousButton = document.querySelector("#auditPrevious");
const nextButton = document.querySelector("#auditNext");
const pageText = document.querySelector("#auditPage");
const initial = new URLSearchParams(window.location.search);
let currentPage = 1;
let appliedFilters = {};
let isLoading = false;

new Title({ text: "Auditoría", className: "report__title" }).render(titleContainer);
new TextContent({ parraf: "Historial de acciones administrativas con operador y fecha.", className: "report__subtitle" }).render(titleContainer);

const headers = [
    "Operador",
    "Acción",
    "Registro afectado",
    "Detalles",
    "Fecha",
];
headers.forEach(text => new Headers(text).render(headersContainer));

const readAuditFilters = () => ({
});

const auditValidator = (values) => {
    const errors = [];
    return errors;
};

/** Renderiza columnas explícitas; los valores no se interpolan en HTML. */
const renderAudit = (rows) => {
    dataContainer.replaceChildren();
    if (!rows.length) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 5;
        cell.className = "report__empty";
        cell.textContent = "No se encontraron registros con estos filtros.";
        row.appendChild(cell);
        dataContainer.appendChild(row);
        return;
    }
    rows.forEach(item => {
        const row = document.createElement("tr");
        row.className = "report__row";
        const operatorNameCell = document.createElement("td");
        operatorNameCell.className = "data__row";
        operatorNameCell.textContent = formatField(item.operatorName, "operatorName");
        row.appendChild(operatorNameCell);
        const actionCell = document.createElement("td");
        actionCell.className = "data__row";
        actionCell.textContent = formatField(item.action, "action");
        row.appendChild(actionCell);
        const targetCell = document.createElement("td");
        targetCell.className = "data__row";
        targetCell.textContent = formatField(item.target, "target");
        row.appendChild(targetCell);
        const detailsCell = document.createElement("td");
        detailsCell.className = "data__row";
        detailsCell.textContent = formatField(item.details, "details");
        row.appendChild(detailsCell);
        const createdAtCell = document.createElement("td");
        createdAtCell.className = "data__row";
        createdAtCell.textContent = formatField(item.createdAt, "createdAt");
        row.appendChild(createdAtCell);
        dataContainer.appendChild(row);
    });
};

/** Consulta auditoría con parámetros explícitos y manejo local de errores HTTP. */
const fetchAudit = async (page = 1) => {
    if (isLoading) return;
    const errors = auditValidator(appliedFilters);
    if (errors.length) { alertModal.open(errors[0]); return; }
    const params = new URLSearchParams();
    isLoading = true;
    searchButton.disabled = true;
    previousButton.disabled = true;
    nextButton.disabled = true;
    dataContainer.replaceChildren();
    chartsContainer.replaceChildren();
    statusText.textContent = "Consultando información…";
    try {
        const response = await fetch(`${API_URL}/api/audit?${params.toString()}`, {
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
        renderAudit(result.data.rows);
        currentPage = page;
        chartsContainer.appendChild(AccionesAdministrativasChart(result.data));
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

auth.protectPage("audit", async (session) => {
    document.querySelector("#topbarTitle").textContent = "Auditoría";
    appliedFilters = readAuditFilters();
    searchForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (isLoading) return;
        const values = readAuditFilters();
        const errors = auditValidator(values);
        if (errors.length) { alertModal.open(errors[0]); return; }
        appliedFilters = values;
        void fetchAudit(1);
    });
    previousButton.addEventListener("click", () => { if (currentPage > 1) void fetchAudit(currentPage - 1); });
    nextButton.addEventListener("click", () => { void fetchAudit(currentPage + 1); });
    previousButton.hidden = true;
    nextButton.hidden = true;
    await fetchAudit(1);
});
