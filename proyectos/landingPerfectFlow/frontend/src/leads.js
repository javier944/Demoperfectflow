import LoadingIndicator from "./components/LoadingIndicator.js";
import "./styles/loading.css";
LoadingIndicator.install();
import "./styles/index.css";
import "./styles/leads.css";
import "./styles/control-motion.css";
import Title from "./components/Title.js";
import TextContent from "./components/Text.js";
import Headers from "./components/Headers.js";
import Modal from "./components/AlertPopup.js";
import { getPortalBaseUrl } from "./portalApi.js";

/* ========================================================
   CONFIGURACIÓN Y ELEMENTOS DE LA PANTALLA
======================================================== */

const API_URL = getPortalBaseUrl() + "/leads";

const reportTextContainer = document.querySelector(".leads__text-container");
const headersContainer = document.querySelector(".leads__headers-container");
const dataContainer = document.querySelector(".leads__data-container");
const reloadButton = document.querySelector("#reloadLeads");
const previousButton = document.querySelector("#previousLeads");
const nextButton = document.querySelector("#nextLeads");
const reportStatus = document.querySelector("#leadsStatus");
const reportPage = document.querySelector("#leadsPage");
const reportAlertModal = new Modal();

let currentPage = 1;
let totalPages = 1;
let loading = false;

const reportTitle = new Title({
    text: "Contactos comerciales",
    className: "leads__title",
});
reportTitle.render(reportTextContainer);

const reportSubtitle = new TextContent({
    parraf: "Solicitudes recibidas desde el sitio de PerfectFlow.",
    className: "leads__subtitle",
});
reportSubtitle.render(reportTextContainer);

const headers = ["Nombre", "Correo electrónico", "Celular", "Mensaje"];

headers.forEach((text) => {
    const header = new Headers(text);
    header.render(headersContainer);
});

/* ========================================================
   VALIDAR LA CONSULTA
======================================================== */

/** La página se controla localmente; el servidor vuelve a validar los parámetros y el acceso. */
const leadsReportValidator = (page) => {
    const errors = [];

    if (!Number.isInteger(page) || page < 1) {
        errors.push("La página del reporte debe ser un entero mayor a cero.");
    }

    return errors;
};

/* ========================================================
   RENDERIZAR LOS CONTACTOS
======================================================== */

/** Cada columna tiene su asignación explícita; los datos de la API se muestran como texto. */
const renderLeads = (data) => {
    dataContainer.replaceChildren();

    if (data.length === 0) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = 4;
        cell.className = "leads__empty";
        cell.textContent = "No hay contactos para mostrar en esta página.";
        row.appendChild(cell);
        dataContainer.appendChild(row);
        return;
    }

    data.forEach((item) => {
        const row = document.createElement("tr");
        row.className = "leads__row";

        const nameCell = document.createElement("td");
        nameCell.className = "leads__cell";
        nameCell.textContent = item.name ?? "Sin dato";

        const emailCell = document.createElement("td");
        emailCell.className = "leads__cell";
        emailCell.textContent = item.email ?? "Sin dato";

        const mobileCell = document.createElement("td");
        mobileCell.className = "leads__cell";
        mobileCell.textContent = item.mobile ?? "Sin dato";

        const messageCell = document.createElement("td");
        messageCell.className = "leads__cell leads__cell--message";
        messageCell.textContent = item.message ?? "Sin dato";

        row.append(nameCell, emailCell, mobileCell, messageCell);
        dataContainer.appendChild(row);
    });
};

/* ========================================================
   CONSULTAR EL REPORTE
======================================================== */

/** Lee la envoltura real de GET /leads: data contiene las filas y pagination su alcance. */
const getLeads = async (requestedPage = currentPage) => {
    if (loading) {
        return;
    }

    const errors = leadsReportValidator(requestedPage);

    if (errors.length > 0) {
        reportAlertModal.open("Revisa la consulta", errors[0], "error");
        return;
    }

    const params = new URLSearchParams();
    params.append("page", String(requestedPage));
    params.append("limit", "25");

    loading = true;
    reloadButton.disabled = true;
    previousButton.disabled = true;
    nextButton.disabled = true;
    reportStatus.dataset.state = "loading";
    reportStatus.textContent = "Consultando contactos…";

    try {
        const response = await fetch(API_URL + "?" + params.toString(), {
            method: "GET",
            credentials: "include",
            cache: "no-store",
            signal: AbortSignal.timeout(15000),
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data?.message || "No se pudo consultar el reporte de contactos.");
        }

        if (!data || data.success !== true || !Array.isArray(data.data)) {
            throw new Error("El servidor devolvió un reporte de contactos incompleto.");
        }

        currentPage = Number(data.pagination?.page) || requestedPage;
        totalPages = Math.max(1, Number(data.pagination?.totalPages) || 1);

        renderLeads(data.data);
        reportPage.textContent = "Página " + currentPage + " de " + totalPages;
        reportStatus.dataset.state = "ready";
        reportStatus.textContent = String(data.pagination?.total ?? data.data.length) + " contactos registrados.";
    } catch (error) {
        console.error("LEADS_REPORT_ERROR", error.message);
        reportStatus.dataset.state = "error";
        reportStatus.textContent = error.message || "No se pudo consultar el reporte.";
        reportAlertModal.open("No se pudo consultar", reportStatus.textContent, "error");
    } finally {
        loading = false;
        reloadButton.disabled = false;
        previousButton.disabled = currentPage <= 1;
        nextButton.disabled = currentPage >= totalPages;
    }
};

/* ========================================================
   EVENTOS
======================================================== */

reloadButton.addEventListener("click", () => {
    getLeads();
});

previousButton.addEventListener("click", () => {
    if (!loading && currentPage > 1) {
        getLeads(currentPage - 1);
    }
});

nextButton.addEventListener("click", () => {
    if (!loading && currentPage < totalPages) {
        getLeads(currentPage + 1);
    }
});

getLeads();

