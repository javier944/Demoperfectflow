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

/** Prepara y presenta la serie «Clientes asociados por CLABE» a partir del reporte consultado. */
function ClientesAsociadosPorCLABEChart(list) {
    return chart(
        "Clientes asociados por CLABE",
        list.map((row) => ({
            label: `•••• ${String(row.clabe).slice(-4)}`,
            total: row.playerCount,
        })),
        "CLABEs de la página actual; no se muestra el número completo.",
    );
}

/** Prepara y presenta la serie «Horas observadas en verificaciones» a partir del reporte consultado. */
function HorasObservadasEnVerificacionesChart(hourly) {
    return chart(
        "Horas observadas en verificaciones",
        hourly.filter((item) => item.total > 0),
        "Se usan únicamente fechas y horas registradas; no hay geolocalización ni inferencias automáticas.",
    );
}

/** Prepara y presenta la serie «Coincidencias de verificación en la misma hora» a partir del reporte consultado. */
function CoincidenciasDeVerificacionEnLaMismaHoraChart(list, note) {
    return chart(
        "Coincidencias de verificación en la misma hora",
        list.map((row) => ({
            label: `•••• ${String(row.clabe).slice(-4)}`,
            total: row.hourCoincidences || 0,
        })),
        note,
    );
}

/** Coloca las tres gráficas independientes del reporte de CLABEs. */
function SharedClabeCharts(data) {
    const rows = data.rows || [];
    const hourly = Array.from({ length: 24 }, (_, hour) => ({ label: `${String(hour).padStart(2, "0")}:00`, total: 0 }));
    rows.forEach(row => (row.verifiedHourCounts || []).forEach(entry => {
        if (Number.isInteger(entry.hour) && entry.hour >= 0 && entry.hour < 24) hourly[entry.hour].total += Number(entry.count) || 0;
    }));
    return chartGrid(
        ClientesAsociadosPorCLABEChart(rows),
        HorasObservadasEnVerificacionesChart(hourly),
        CoincidenciasDeVerificacionEnLaMismaHoraChart(rows, "Señales descriptivas; no constituyen una prueba de fraude."),
    );
}

/** CLABEs compartidas: controles y columnas propios de esta página. */
const auth = new Auth();
const alertModal = new Modal();
const titleContainer = document.querySelector("#sharedClabesTitle");
const inputsContainer = document.querySelector("#sharedClabesInputs");
const headersContainer = document.querySelector("#sharedClabesHeaders");
const dataContainer = document.querySelector("#sharedClabesRows");
const chartsContainer = document.querySelector("#sharedClabesCharts");
const searchForm = document.querySelector("#sharedClabesFilters");
const searchButton = document.querySelector("#sharedClabesSearch");
const statusText = document.querySelector("#sharedClabesStatus");
const previousButton = document.querySelector("#sharedClabesPrevious");
const nextButton = document.querySelector("#sharedClabesNext");
const pageText = document.querySelector("#sharedClabesPage");
const initial = new URLSearchParams(window.location.search);
let currentPage = 1;
let appliedFilters = {};
let isLoading = false;

new Title({ text: "CLABEs compartidas", className: "report__title" }).render(titleContainer);
new TextContent({ parraf: "Coincidencias entre clientes dentro del alcance autorizado.", className: "report__subtitle" }).render(titleContainer);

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
    "CLABE",
    "Clientes distintos",
    "Apariciones",
    "Coincidencias horarias",
    "Clientes relacionados",
    "Estados de cuentas",
    "Procesadores",
];
headers.forEach(text => new Headers(text).render(headersContainer));

const readSharedClabesFilters = () => ({
    startDate: startDateClass.readDate(),
    endDate: endDateClass.readDate(),
    clientId: clientIdInput.value.trim(),
});

const sharedClabesValidator = (values) => {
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
const renderSharedClabes = (rows) => {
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
        const clabeCell = document.createElement("td");
        clabeCell.className = "data__row";
        clabeCell.textContent = formatField(item.clabe, "clabe");
        row.appendChild(clabeCell);
        const playerCountCell = document.createElement("td");
        playerCountCell.className = "data__row";
        playerCountCell.textContent = formatField(item.playerCount, "playerCount");
        row.appendChild(playerCountCell);
        const occurrencesCell = document.createElement("td");
        occurrencesCell.className = "data__row";
        occurrencesCell.textContent = formatField(item.occurrences, "occurrences");
        row.appendChild(occurrencesCell);
        const hourCoincidencesCell = document.createElement("td");
        hourCoincidencesCell.className = "data__row";
        hourCoincidencesCell.textContent = formatField(item.hourCoincidences, "hourCoincidences");
        row.appendChild(hourCoincidencesCell);
        const ownersCell = document.createElement("td");
        ownersCell.className = "data__row";
        ownersCell.textContent = formatField((item.owners || []).map(owner => `${owner.clientId || ""}/${owner.websiteUsernameId} · ${owner.customerName || ""}`).join(" | "), "owners");
        row.appendChild(ownersCell);
        const accountStatusesCell = document.createElement("td");
        accountStatusesCell.className = "data__row";
        accountStatusesCell.textContent = formatField((item.accountStatuses || []).join(", "), "accountStatuses");
        row.appendChild(accountStatusesCell);
        const processorsCell = document.createElement("td");
        processorsCell.className = "data__row";
        processorsCell.textContent = formatField((item.processors || []).join(", "), "processors");
        row.appendChild(processorsCell);
        dataContainer.appendChild(row);
    });
};

/** Consulta clabes compartidas con parámetros explícitos y manejo local de errores HTTP. */
const fetchSharedClabes = async (page = 1) => {
    if (isLoading) return;
    const errors = sharedClabesValidator(appliedFilters);
    if (errors.length) { alertModal.open(errors[0]); return; }
    const params = new URLSearchParams();
    if (appliedFilters.startDate) params.set("startDate", appliedFilters.startDate);
    if (appliedFilters.endDate) params.set("endDate", appliedFilters.endDate);
    if (appliedFilters.clientId) params.set("clientId", appliedFilters.clientId);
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
        const response = await fetch(`${API_URL}/api/reports/shared-clabes?${params.toString()}`, {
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
        renderSharedClabes(result.data.rows);
        currentPage = page;
        chartsContainer.appendChild(SharedClabeCharts(result.data));
        statusText.textContent = result.data.rows.length ? "Consulta completada." : "Sin registros para estos filtros.";
        statusText.textContent = `${result.data.summary?.sharedClabeCount ?? 0} CLABEs compartidas · ${result.data.summary?.affectedPlayers ?? 0} relaciones con clientes.`;
        const total = Number(result.data.summary?.sharedClabeCount);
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

auth.protectPage("shared-clabes", async (session) => {
    document.querySelector("#topbarTitle").textContent = "CLABEs compartidas";
    appliedFilters = readSharedClabesFilters();
    searchForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (isLoading) return;
        const values = readSharedClabesFilters();
        const errors = sharedClabesValidator(values);
        if (errors.length) { alertModal.open(errors[0]); return; }
        appliedFilters = values;
        void fetchSharedClabes(1);
    });
    previousButton.addEventListener("click", () => { if (currentPage > 1) void fetchSharedClabes(currentPage - 1); });
    nextButton.addEventListener("click", () => { void fetchSharedClabes(currentPage + 1); });
    const allButton = document.querySelector("#allSharedClabes");
    allButton.addEventListener("click", () => {
        if (isLoading) return;
        clientIdInput.value = "";
        appliedFilters = readSharedClabesFilters();
        void fetchSharedClabes(1);
    });
    if (appliedFilters.startDate && appliedFilters.endDate) {
        await fetchSharedClabes(1);
    }
});
