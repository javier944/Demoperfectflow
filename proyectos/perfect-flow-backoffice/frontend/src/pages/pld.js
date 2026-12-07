import "../styles/index.css";
import { startPage } from "../application/startPage.js";
import { API_URL } from "../config.js";
import { element } from "../components/element.js";
import { mexicoDates } from "../utils/MexicoDateFormatter.js";
import PldEvidenceView from "../application/PldEvidenceView.js";
import PldDossierView from "../application/PldDossierView.js";
import PldManagementView from "../application/PldManagementView.js";
import IdentityCorrectionsView from "../application/IdentityCorrectionsView.js";

const IDENTITY_STATES = {
    creating: "Creando",
    open: "Pendiente",
    verifying: "Verificando",
    verified: "Validada",
    review: "Revisión",
    failed: "Rechazada",
    unavailable: "No disponible"
};

const IDENTITY_REASONS = {
    PROVIDER_REJECTED: "Rechazo del proveedor",
    PROVIDER_CHECKS_NOT_APPROVED: "Comprobaciones no aprobadas",
    IDENTITY_DATA_MISMATCH: "Datos de identidad no coinciden",
    AGE_REVIEW: "Revisión de edad",
    PREVIOUS_IDENTITY_CONFLICT: "Conflicto con identidad previa",
    CREATION_NOT_CONFIRMED: "Creación no confirmada",
    RECONCILIATION_PENDING: "Conciliación pendiente"
};

const BILLING_STATES = {
    billable: "Facturable",
    billed: "Facturado"
};

const ARCHIVE_STATES = {
    complete: "Archivadas",
    pending: "Pendientes",
    not_available: "No disponibles"
};

const authHeaders = () => ({
    Authorization: "Bearer " + (sessionStorage.getItem("backoffice_token") || "")
});

export const renderPage = async ({ mainContent, setTitle, session }) => {
    mainContent.replaceChildren();
    setTitle(
        "Expedientes PLD",
        "Consulta identidad, prueba de vida, datos fiscales y evidencias del cliente. La verificación de identidad no implica cumplimiento integral."
    );

    const panel = element("section", "risk-panel");
    const customerList = element("div");
    const status = element("p");
    status.setAttribute("role", "status");
    const details = element("div");
    panel.append(element("h3", "", "Consultar expediente"), customerList, status, details);
    mainContent.append(panel);

    let detailGeneration = 0;

    const showExpedient = async (id, identitySessionId) => {
        const current = ++detailGeneration;
        details.replaceChildren(element("p", "", "Consultando expediente..."));

        try {
            const query = identitySessionId ? "?" + new URLSearchParams({ identitySessionId }) : "";
            const response = await fetch(API_URL + "/api/pld/expedients/" + encodeURIComponent(id) + query, {
                headers: authHeaders(),
                cache: "no-store",
                signal: AbortSignal.timeout(25000)
            });
            const body = await response.json();
            if (!response.ok || body.success !== true) {
                throw new Error(body.message || "No fue posible consultar el expediente.");
            }
            if (current !== detailGeneration) {
                return;
            }

            const data = body.data;
            details.replaceChildren();

            new PldDossierView({
                customerId: id,
                apiUrl: API_URL,
                headers: authHeaders,
                isCurrent: () => current === detailGeneration,
                onError: message => {
                    if (current === detailGeneration) {
                        status.textContent = message;
                    }
                }
            }).render(details, data);

            const canManage = ["admin", "superadmin"].includes(session.currentUser?.role);
            const renderReview = canManage
                ? (container, file) => {
                    const select = element("select", "pld-control");
                    select.setAttribute("aria-label", "Decisión de revisión");
                    for (const [value, label] of [["accepted", "Aceptar"], ["rejected", "Rechazar"]]) {
                        const option = element("option", "", label);
                        option.value = value;
                        select.append(option);
                    }

                    const reason = element("input", "pld-control");
                    reason.placeholder = "Motivo de revisión";
                    reason.maxLength = 500;
                    reason.setAttribute("aria-label", "Motivo de revisión");

                    const reviewButton = element("button", "button button--secondary", "Guardar revisión");
                    reviewButton.type = "button";
                    reviewButton.onclick = async () => {
                        if (!reason.value.trim()) {
                            status.textContent = "Indica el motivo.";
                            return;
                        }
                        reviewButton.disabled = true;
                        try {
                            const patchResponse = await fetch(
                                API_URL +
                                    "/api/pld/expedients/" +
                                    encodeURIComponent(id) +
                                    "/documents/" +
                                    encodeURIComponent(file.documentId),
                                {
                                    method: "PATCH",
                                    headers: { ...authHeaders(), "Content-Type": "application/json" },
                                    body: JSON.stringify({
                                        status: select.value,
                                        reason: reason.value.trim()
                                    })
                                }
                            );
                            const result = await patchResponse.json();
                            if (!patchResponse.ok || !result.success) {
                                throw new Error(result.message || "No fue posible guardar.");
                            }
                            if (current === detailGeneration) {
                                await showExpedient(id, identitySessionId);
                            }
                        } catch (error) {
                            if (current === detailGeneration) {
                                status.textContent = error.message;
                            }
                        } finally {
                            reviewButton.disabled = false;
                        }
                    };
                    container.append(select, reason, reviewButton);
                }
                : null;

            const evidence = new PldEvidenceView({
                customerId: id,
                apiUrl: API_URL,
                headers: authHeaders,
                renderReview,
                onError: message => {
                    if (current === detailGeneration) {
                        status.textContent = message;
                    }
                }
            });
            evidence.render(details, data, identitySessionId);

            if (canManage) {
                new PldManagementView({
                    customerId: id,
                    apiUrl: API_URL,
                    headers: authHeaders,
                    isCurrent: () => current === detailGeneration,
                    onSaved: () => showExpedient(id, identitySessionId)
                }).render(details, data, identitySessionId);
            }
        } catch (error) {
            if (current === detailGeneration) {
                details.textContent = error.message;
            }
        }
    };

    // Reporte de cada intento de identidad; no descarga datos personales ni genera consultas al proveedor.
    const report = element("section", "risk-panel");
    report.append(element("h3", "", "Reporte de validaciones de identidad PLD"));

    const reportForm = element("form", "pld-report-form");
    const filters = {};
    for (const [key, label, type] of [
        ["websiteUsernameId", "ID del jugador", "text"],
        ["startDate", "Desde", "date"],
        ["endDate", "Hasta", "date"]
    ]) {
        const wrapper = element("label", "pld-field", label);
        const control = element("input", "pld-control");
        control.type = type;
        control.setAttribute("aria-label", label);
        filters[key] = control;
        wrapper.append(control);
        reportForm.append(wrapper);
    }

    const stateField = element("label", "pld-field", "Estado de identidad");
    const state = element("select", "pld-control");
    state.setAttribute("aria-label", "Estado de identidad");
    for (const [value, label] of [["", "Todos los estados"], ...Object.entries(IDENTITY_STATES)]) {
        const option = element("option", "", label);
        option.value = value;
        state.append(option);
    }
    filters.status = state;

    const submitReport = element("button", "button button--primary", "Consultar reporte");
    submitReport.type = "submit";
    stateField.append(state);
    reportForm.append(stateField, submitReport);

    const reportStatus = element("p");
    reportStatus.setAttribute("role", "status");

    const tableContainer = element("div", "report__table-container");
    const table = element("table", "report__table");
    table.setAttribute("aria-label", "Validaciones de identidad PLD");
    tableContainer.append(table);

    const head = element("thead");
    const titles = element("tr");
    const columns = [
        "Usuario",
        "Sesión",
        "Estado",
        "Resultado",
        "Coincidencia facial",
        "Motivo",
        "Fecha",
        "Facturación",
        "Evidencias",
        "Expediente"
    ];
    for (const label of columns) {
        titles.append(element("th", "", label));
    }
    head.append(titles);

    const body = element("tbody");
    table.append(head, body);

    const previous = element("button", "button button--secondary", "Anterior");
    const next = element("button", "button button--secondary", "Siguiente");
    previous.type = "button";
    next.type = "button";

    report.append(reportForm, reportStatus, tableContainer, previous, next);
    mainContent.append(report);

    let page = 1;
    let total = 0;
    let applied = {};
    let generation = 0;

    const loadReport = async () => {
        const current = ++generation;
        reportStatus.textContent = "Consultando validaciones...";
        body.replaceChildren();
        previous.disabled = true;
        next.disabled = true;

        try {
            const params = new URLSearchParams({ ...applied, page });
            const response = await fetch(API_URL + "/api/pld/identity-sessions?" + params, {
                headers: authHeaders(),
                cache: "no-store",
                signal: AbortSignal.timeout(25000)
            });
            const payload = await response.json();
            if (!response.ok || payload.success !== true) {
                throw new Error(payload.message || "No fue posible consultar el expediente.");
            }
            if (current !== generation) {
                return;
            }

            const data = payload.data;
            total = data.total;
            for (const row of data.rows || []) {
                const tr = element("tr");
                const evidenceLabel = ARCHIVE_STATES[row.evidenceStatus]
                    ? (row.evidenceCount ?? 0) + " · " + ARCHIVE_STATES[row.evidenceStatus]
                    : "No informado";
                const billingLabel = row.billingStatus
                    ? row.quantity + " · " + (BILLING_STATES[row.billingStatus] || row.billingStatus)
                    : "Sin consumo registrado";

                const values = [
                    row.websiteUsernameId,
                    row.sessionId,
                    IDENTITY_STATES[row.status] || row.status,
                    row.result ?? "Pendiente",
                    row.faceMatch == null ? "Pendiente" : row.faceMatch + "%",
                    IDENTITY_REASONS[row.reason] || row.reason || "—",
                    row.createdAt ? mexicoDates.format(row.createdAt) : "—",
                    billingLabel,
                    evidenceLabel
                ];
                for (const value of values) {
                    tr.append(element("td", "", String(value ?? "—")));
                }

                const actionCell = element("td");
                const detailButton = element("button", "button button--secondary", "Consultar expediente");
                detailButton.type = "button";
                detailButton.onclick = () => showExpedient(row.websiteUsernameId, row.sessionId);
                actionCell.append(detailButton);
                tr.append(actionCell);
                body.append(tr);
            }

            reportStatus.textContent = total + " validaciones · página " + page;
            previous.disabled = page <= 1;
            next.disabled = page * data.limit >= total;
        } catch (error) {
            if (current === generation) {
                reportStatus.textContent = error.message;
            }
        }
    };

    reportForm.addEventListener("submit", event => {
        event.preventDefault();
        page = 1;
        applied = Object.fromEntries(
            Object.entries(filters)
                .map(([key, field]) => [key, field.value.trim()])
                .filter(([, value]) => value)
        );
        void loadReport();
    });

    previous.onclick = () => {
        if (page > 1) {
            page--;
            void loadReport();
        }
    };

    next.onclick = () => {
        if (page * 30 < total) {
            page++;
            void loadReport();
        }
    };

    void loadReport();

    const search = element("form", "pld-search-form");
    const label = element("label", "pld-field", "ID del jugador");
    const input = element("input", "pld-control");
    input.required = true;
    input.value = new URLSearchParams(location.search).get("websiteUsernameId") || "";
    const submit = element("button", "button button--primary", "Consultar expediente");
    submit.type = "submit";
    label.append(input);
    search.append(label, submit);
    search.addEventListener("submit", event => {
        event.preventDefault();
        const id = input.value.trim();
        if (id) void showExpedient(id);
    });
    const link = element("a", "button button--secondary", "Volver a clientes PLD");
    link.href = "risk-rules.html#clientes-pld";
    customerList.append(search, link);

    const canManageCorrections = ["admin", "superadmin"].includes(session.currentUser?.role);
    new IdentityCorrectionsView({
        apiUrl: API_URL,
        headers: authHeaders,
        canManage: canManageCorrections
    }).render(mainContent);

    if (input.value.trim()) await showExpedient(input.value.trim());
};

startPage("pld", renderPage);
