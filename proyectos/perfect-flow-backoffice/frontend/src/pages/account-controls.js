import "../styles/index.css";
import Auth from "../components/Auth.js";
import { Title } from "../components/Title.js";
import { TextContent } from "../components/TextContent.js";
import { Headers } from "../components/Headers.js";
import { Modal } from "../components/Modal.js";
import { API_URL } from "../config.js";
import { formatField } from "../utils/ReportFields.js";
import { Inputs } from "../components/Inputs.js";
import { openReportDialog } from "../components/ReportDialog.js";
import AccountControlForm from "../components/AccountControlForm.js";

/** Bloqueos de CLABE: controles y columnas propios de esta página. */
const auth = new Auth();
const alertModal = new Modal();
const titleContainer = document.querySelector("#accountControlsTitle");
const inputsContainer = document.querySelector("#accountControlsInputs");
const headersContainer = document.querySelector("#accountControlsHeaders");
const dataContainer = document.querySelector("#accountControlsRows");
const chartsContainer = document.querySelector("#accountControlsCharts");
const searchForm = document.querySelector("#accountControlsFilters");
const searchButton = document.querySelector("#accountControlsSearch");
const statusText = document.querySelector("#accountControlsStatus");
const previousButton = document.querySelector("#accountControlsPrevious");
const nextButton = document.querySelector("#accountControlsNext");
const pageText = document.querySelector("#accountControlsPage");
const initial = new URLSearchParams(window.location.search);
let currentPage = 1;
let appliedFilters = {};
let isLoading = false;

new Title({ text: "Bloqueos de CLABE", className: "report__title" }).render(titleContainer);
new TextContent({ parraf: "Bloqueos y desbloqueos registrados por comercio; se conserva la evidencia bancaria.", className: "report__subtitle" }).render(titleContainer);

const clientIdClass = new Inputs({ type: "text", id: "clientId", labelTextContent: "ID de empresa" });
clientIdClass.render(inputsContainer);
const clientIdInput = document.querySelector("#clientId");
clientIdInput.value = initial.get("clientId") || "";

const clabeClass = new Inputs({ type: "text", id: "clabe", labelTextContent: "CLABE" });
clabeClass.render(inputsContainer);
const clabeInput = document.querySelector("#clabe");
clabeInput.value = initial.get("clabe") || "";

const headers = [
    "ID de empresa",
    "CLABE",
    "Bloqueada",
    "Motivo",
    "Versión",
    "Actualización",
    "Detalles",
];
headers.forEach(text => new Headers(text).render(headersContainer));

const readAccountControlsFilters = () => ({
    clientId: clientIdInput.value.trim(),
    clabe: clabeInput.value.trim(),
});

const accountControlsValidator = (values) => {
    const errors = [];
    if (values.clabe && !/^\d{18}$/.test(values.clabe)) errors.push("La CLABE debe contener 18 dígitos.");
    return errors;
};

/** Renderiza columnas explícitas; los valores no se interpolan en HTML. */
const renderAccountControls = (rows) => {
    dataContainer.replaceChildren();
    if (!rows.length) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 7;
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
        const clabeCell = document.createElement("td");
        clabeCell.className = "data__row";
        clabeCell.textContent = formatField(item.clabe, "clabe");
        row.appendChild(clabeCell);
        const blockedCell = document.createElement("td");
        blockedCell.className = "data__row";
        blockedCell.textContent = formatField(item.blocked, "blocked");
        row.appendChild(blockedCell);
        const reasonCell = document.createElement("td");
        reasonCell.className = "data__row";
        reasonCell.textContent = formatField(item.reason, "reason");
        row.appendChild(reasonCell);
        const versionCell = document.createElement("td");
        versionCell.className = "data__row";
        versionCell.textContent = formatField(item.version, "version");
        row.appendChild(versionCell);
        const updatedAtCell = document.createElement("td");
        updatedAtCell.className = "data__row";
        updatedAtCell.textContent = formatField(item.updatedAt, "updatedAt");
        row.appendChild(updatedAtCell);
        const detailCell = document.createElement("td");
        const detailButton = document.createElement("button");
        detailButton.type = "button";
        detailButton.className = "table__action";
        detailButton.textContent = "Ver detalles";
        detailButton.addEventListener("click", () => {
            const detail = document.createElement("pre");
            detail.className = "operations-json";
            detail.textContent = JSON.stringify(item, null, 2);
            openReportDialog(document.querySelector("#mainContent"), "Detalle registrado", detail);
        });
        detailCell.appendChild(detailButton);
        row.appendChild(detailCell);
        dataContainer.appendChild(row);
    });
};

/** Consulta bloqueos de clabe con parámetros explícitos y manejo local de errores HTTP. */
const fetchAccountControls = async (page = 1) => {
    if (isLoading) return;
    const errors = accountControlsValidator(appliedFilters);
    if (errors.length) { alertModal.open(errors[0]); return; }
    const params = new URLSearchParams();
    if (appliedFilters.clientId) params.set("clientId", appliedFilters.clientId);
    if (appliedFilters.clabe) params.set("clabe", appliedFilters.clabe);
    params.set("page", String(page));
    params.set("limit", "30");
    isLoading = true;
    searchButton.disabled = true;
    previousButton.disabled = true;
    nextButton.disabled = true;
    dataContainer.replaceChildren();
    chartsContainer.replaceChildren();
    statusText.textContent = "Consultando información…";
    try {
        const response = await fetch(`${API_URL}/api/account-controls?${params.toString()}`, {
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
        renderAccountControls(result.data.rows);
        currentPage = page;
        statusText.textContent = result.data.rows.length ? "Consulta completada." : "Sin registros para estos filtros.";
        const total = Number(result.data.total);
        const limit = Number(result.data.pageSize || result.data.limit) || 30;
        pageText.textContent = `Página ${page} · ${Number.isFinite(total) ? total : result.data.rows.length} registros`;
        previousButton.disabled = page <= 1;
        nextButton.disabled = Number.isFinite(total) ? page * limit >= total : result.data.rows.length < limit;
    } catch (error) {
        console.error("No fue posible consultar el reporte.", error);
        statusText.textContent = error.message;
        alertModal.open(error.message);
    } finally {
        isLoading = false;
        searchButton.disabled = false;
    }
};

auth.protectPage("account-controls", async (session) => {
    document.querySelector("#topbarTitle").textContent = "Bloqueos de CLABE";
    appliedFilters = readAccountControlsFilters();
    searchForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (isLoading) return;
        const values = readAccountControlsFilters();
        const errors = accountControlsValidator(values);
        if (errors.length) { alertModal.open(errors[0]); return; }
        appliedFilters = values;
        void fetchAccountControls(1);
    });
    previousButton.addEventListener("click", () => { if (currentPage > 1) void fetchAccountControls(currentPage - 1); });
    nextButton.addEventListener("click", () => { void fetchAccountControls(currentPage + 1); });
    if (["admin", "superadmin"].includes(session.currentUser.role)) {
        new AccountControlForm({ onSaved: () => fetchAccountControls(currentPage), alertModal }).render(document.querySelector("#accountControlsManagement"));
    }
    await fetchAccountControls(1);
});
