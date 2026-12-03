import { API_URL } from "../config.js";
import { chart, groupValues, chartGrid } from "../utils/ChartPresentation.js";
import { formatField } from "../utils/ReportFields.js";
import { Headers } from "../components/Headers.js";
import BillingAccount from "../components/BillingAccount.js";
import { element } from "../components/element.js";
import { Inputs } from "../components/Inputs.js";
import { DateInput } from "../components/DateInput.js";
import { BillingEventSelect } from "../utils/BillingEventSelect.js";
import { mexicoDates } from "../utils/MexicoDateFormatter.js";
import { confirmReportAction } from "../components/ReportDialog.js";

/** Agrupa tarifas activas e inactivas con los registros recibidos. */
function TarifasActivasEInactivasChart(rows) { return chart("Tarifas activas e inactivas", groupValues(rows, row => formatField(row.state, "state"), row => 1), "Datos de la consulta actual."); }

/** Agrupa procesadores por estado con los registros recibidos. */
function ProcesadoresPorEstadoChart(rows) { return chart("Procesadores por estado", groupValues(rows, row => formatField(row.status, "status"), row => 1), "Datos de la consulta actual."); }

/** Agrupa empresas por estado de credencial con los registros recibidos. */
function EmpresasPorEstadoDeCredencialChart(rows) { return chart("Empresas por estado de credencial", groupValues(rows, row => formatField(row.credentialStatus, "credentialStatus"), row => 1), "Datos de la consulta actual."); }

/** Gráfica estado de las empresas en esta página de la pantalla administrativa. */
function EstadoDeLasEmpresasEnEstaPaginaChart(series, note = "") { return chart("Estado de las empresas en esta página", series, note); }

/**
    * Edita comercios, tarifas y límites; los cálculos definitivos pertenecen al backend.
    * Las funciones de evento son campos flecha para conservar la instancia al pasarlas al DOM.
    * @param {Object} options Contenedor, sesión y acciones explícitas que necesita esta pantalla.
    */
export default class CompaniesView {
    constructor({
        session,
        alertModal,
        showError,
        mainContent,
        setTitle,
        navigate,
        ensureReportPeriod,
        openProcessors
    }) {
        this.session = session;
        this.alertModal = alertModal;
        this.showError = showError;
        this.mainContent = mainContent;
        this.setTitle = setTitle;
        this.navigate = navigate;
        this.ensureReportPeriod = ensureReportPeriod;
        this.openProcessors = openProcessors;
    }
    /** Configuración comercial administrada solo por Enterprise. */
    appendCommercialFeatures = async (panel, company) => {
        const clientId = encodeURIComponent(company.clientId);
        const canEdit = this.session.currentUser.role === "admin";
        const section = element("section", "commercial-settings");
        const _httpResponse = await fetch(API_URL + `/api/companies/${clientId}/billing-rates/history`, {
            method: "GET",
            headers: {
                Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`
            },
            signal: AbortSignal.timeout(20000)
        });
        const _responseData = await _httpResponse.json();
        if (!_httpResponse.ok) {
            const error = new Error(_responseData.message || "No fue posible completar la operación.");
            error.status = _httpResponse.status;
            error.code = _responseData.code;
            error.requestId = _responseData.requestId || _httpResponse.headers.get("x-request-id");
            error.upstreamRequestId = _responseData.upstreamRequestId;
            throw error;
        }
        if (!_responseData || _responseData.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
        const _httpResponse2 = await fetch(API_URL + `/api/companies/${clientId}/user-limit`, {
            method: "GET",
            headers: {
                Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`
            },
            signal: AbortSignal.timeout(20000)
        });
        const _responseData2 = await _httpResponse2.json();
        if (!_httpResponse2.ok) {
            const error = new Error(_responseData2.message || "No fue posible completar la operación.");
            error.status = _httpResponse2.status;
            error.code = _responseData2.code;
            error.requestId = _responseData2.requestId || _httpResponse2.headers.get("x-request-id");
            error.upstreamRequestId = _responseData2.upstreamRequestId;
            throw error;
        }
        if (!_responseData2 || _responseData2.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
        const [history, limits] = [_responseData, _responseData2];
        section.appendChild(element("h4", "users__card-title", "Historial de precios"));
        section.appendChild(this.renderPriceHistory(history.data || []));
        section.appendChild(element("p", "infoText", `Usuarios activos permitidos: ${limits.data?.maxActiveUsers ?? "Sin límite configurado"}.`));
        if (canEdit) {
            // La cuota de usuarios mantiene su ruta y comportamiento original.
            const quotaForm = element("form", "adminForm");
            const quota = new Inputs({
                id: `maxUsers-${clientId}`,
                type: "number",
                labelTextContent: "Máximo de usuarios activos"
            });
            quota.render(quotaForm);
            quota.input.min = "1";
            quota.input.step = "1";
            quota.input.value = limits.data?.maxActiveUsers || "";
            const saveLimit = element("button", "button button--secondary", "Guardar cuota");
            saveLimit.type = "submit";
            quotaForm.appendChild(saveLimit);
            quotaForm.addEventListener("submit", async event => {
                event.preventDefault();
                saveLimit.disabled = true;
                try {
                    const _httpResponse3 = await fetch(API_URL + `/api/companies/${clientId}/user-limit`, {
                        method: "PUT",
                        headers: {
                            Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`,
                            "Content-Type": "application/json"
                        },
                        body: JSON.stringify({
                            maxActiveUsers: Number(quota.input.value)
                        }),
                        signal: AbortSignal.timeout(20000)
                    });
                    const _responseData3 = await _httpResponse3.json();
                    if (!_httpResponse3.ok) {
                        const error = new Error(_responseData3.message || "No fue posible completar la operación.");
                        error.status = _httpResponse3.status;
                        error.code = _responseData3.code;
                        error.requestId = _responseData3.requestId || _httpResponse3.headers.get("x-request-id");
                        error.upstreamRequestId = _responseData3.upstreamRequestId;
                        throw error;
                    }
                    if (!_responseData3 || _responseData3.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
                    this.alertModal.open("Límite configurado. Los usuarios existentes permanecen activos.");
                } catch (error) {
                    this.showError(error);
                } finally {
                    saveLimit.disabled = false;
                }
            });
            section.appendChild(quotaForm);
            const closingForm = element("form", "adminForm");
            const month = new Inputs({
                id: `closeMonth-${clientId}`,
                type: "month",
                labelTextContent: "Mes a cerrar"
            });
            const today = mexicoDates.dayKey(new Date());
            const previous = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
            previous.setUTCDate(0);
            month.input.value = previous.toISOString().slice(0, 7);
            month.input.max = month.input.value;
            month.input.required = true;
            month.render(closingForm);
            const close = element("button", "button button--primary", "Cerrar mes");
            close.type = "submit";
            closingForm.append(close);
            closingForm.addEventListener("submit", async event => {
                event.preventDefault();
                if (!await confirmReportAction("Cerrar mes", "¿Cerrar el mes seleccionado con los precios actuales? El cálculo quedará fijo.")) {
                    return;
                }
                close.disabled = true;
                try {
                    const _httpResponse4 = await fetch(API_URL + `/api/companies/${clientId}/billing-closings`, {
                        method: "POST",
                        headers: {
                            Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`,
                            "Content-Type": "application/json"
                        },
                        body: JSON.stringify({
                            month: month.input.value
                        }),
                        signal: AbortSignal.timeout(20000)
                    });
                    const _responseData4 = await _httpResponse4.json();
                    if (!_httpResponse4.ok) {
                        const error = new Error(_responseData4.message || "No fue posible completar la operación.");
                        error.status = _httpResponse4.status;
                        error.code = _responseData4.code;
                        error.requestId = _responseData4.requestId || _httpResponse4.headers.get("x-request-id");
                        error.upstreamRequestId = _responseData4.upstreamRequestId;
                        throw error;
                    }
                    if (!_responseData4 || _responseData4.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
                    this.alertModal.open("Cierre mensual guardado. Todavía no se ha marcado como pagado.");
                    section.remove();
                    await this.appendCommercialFeatures(panel, company);
                } catch (error) {
                    this.showError(error);
                } finally {
                    close.disabled = false;
                }
            });
            section.appendChild(closingForm);
        }
        await this.appendCommercialLedger(section, company, canEdit);
        panel.appendChild(section);
    };
    /** Consulta los cierres y permite confirmar su pago sin emitir documentos intermedios. */
    appendCommercialLedger = async (section, company, canEdit) => {
        const clientId = encodeURIComponent(company.clientId);
        const _httpResponse5 = await fetch(API_URL + `/api/companies/${clientId}/billing-account`, {
            method: "GET",
            headers: {
                Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`
            },
            signal: AbortSignal.timeout(20000)
        });
        const _responseData5 = await _httpResponse5.json();
        if (!_httpResponse5.ok) {
            const error = new Error(_responseData5.message || "No fue posible completar la operación.");
            error.status = _httpResponse5.status;
            error.code = _responseData5.code;
            error.requestId = _responseData5.requestId || _httpResponse5.headers.get("x-request-id");
            error.upstreamRequestId = _responseData5.upstreamRequestId;
            throw error;
        }
        if (!_responseData5 || _responseData5.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
        const response = _responseData5;
        section.querySelector(".billingAccount")?.remove();
        const view = new BillingAccount({
            account: response.data,
            onError: this.showError,
            onMarkPaid: canEdit ? async (closing, reference) => {
                const _httpResponse6 = await fetch(API_URL + `/api/companies/${clientId}/billing-closings/${encodeURIComponent(closing.id)}/paid`, {
                    method: "POST",
                    headers: {
                        Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`,
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        reference
                    }),
                    signal: AbortSignal.timeout(20000)
                });
                const _responseData6 = await _httpResponse6.json();
                if (!_httpResponse6.ok) {
                    const error = new Error(_responseData6.message || "No fue posible completar la operación.");
                    error.status = _httpResponse6.status;
                    error.code = _responseData6.code;
                    error.requestId = _responseData6.requestId || _httpResponse6.headers.get("x-request-id");
                    error.upstreamRequestId = _responseData6.upstreamRequestId;
                    throw error;
                }
                if (!_responseData6 || _responseData6.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
                this.alertModal.open("Pago total confirmado.");
                await this.appendCommercialLedger(section, company, canEdit);
            } : null
        });
        view.render(section);
    };
    /**
        * Construye la pantalla de empresas y su configuración administrativa.
        */
    renderCompanies = async ({
        clientId = "",
        page = 1
    } = {}) => {
        this.mainContent.replaceChildren();
        this.setTitle("Empresas", "Empresas dadas de alta en Enterprise. Consulta por clientId y administra credenciales, procesadores y tarifas de cada comercio.");
        const companySearch = this.createCompaniesFilters({
            clientId
        }, values => {
            this.renderCompanies({
                clientId: values.clientId,
                page: 1
            });
        });
        this.mainContent.appendChild(companySearch.form);
        if (this.session.currentUser.role === "admin") {
            const form = element("form", "adminForm");
            const companyClientIdClass = new Inputs({
                id: "companyClientId",
                labelTextContent: "clientId del comercio (opcional, se genera)"
            });
            const legalNameClass = new Inputs({
                id: "legalName",
                labelTextContent: "Razón social"
            });
            const tradeNameClass = new Inputs({
                id: "tradeName",
                labelTextContent: "Nombre comercial"
            });
            const contactEmailClass = new Inputs({
                id: "contactEmail",
                labelTextContent: "Correo de contacto"
            });
            companyClientIdClass.render(form);
            legalNameClass.render(form);
            tradeNameClass.render(form);
            contactEmailClass.render(form);
            const button = element("button", "button button--primary", "Registrar empresa");
            button.type = "submit";
            form.appendChild(button);
            form.addEventListener("submit", async event => {
                event.preventDefault();
                button.disabled = true;
                try {
                    const _httpResponse7 = await fetch(API_URL + "/api/companies", {
                        method: "POST",
                        headers: {
                            Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`,
                            "Content-Type": "application/json"
                        },
                        body: JSON.stringify({
                            clientId: companyClientIdClass.input.value.trim(),
                            legalName: legalNameClass.input.value.trim(),
                            tradeName: tradeNameClass.input.value.trim(),
                            contactEmail: contactEmailClass.input.value.trim()
                        }),
                        signal: AbortSignal.timeout(20000)
                    });
                    const _responseData7 = await _httpResponse7.json();
                    if (!_httpResponse7.ok) {
                        const error = new Error(_responseData7.message || "No fue posible completar la operación.");
                        error.status = _httpResponse7.status;
                        error.code = _responseData7.code;
                        error.requestId = _responseData7.requestId || _httpResponse7.headers.get("x-request-id");
                        error.upstreamRequestId = _responseData7.upstreamRequestId;
                        throw error;
                    }
                    if (!_responseData7 || _responseData7.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
                    this.alertModal.open("Empresa registrada.");
                    await this.renderCompanies();
                } catch (error) {
                    this.showError(error);
                } finally {
                    button.disabled = false;
                }
            });
            this.mainContent.appendChild(form);
        }
        const results = element("div", "companies__results");
        this.mainContent.appendChild(results);
        try {
            const companyQuery = new URLSearchParams();
            companyQuery.set("page", String(page));
            companyQuery.set("limit", "30");
            if (String(clientId).trim()) companyQuery.set("clientId", String(clientId).trim());
            const _httpResponse8 = await fetch(API_URL + `/api/companies?${companyQuery}`, {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`
                },
                signal: AbortSignal.timeout(20000)
            });
            const _responseData8 = await _httpResponse8.json();
            if (!_httpResponse8.ok) {
                const error = new Error(_responseData8.message || "No fue posible completar la operación.");
                error.status = _httpResponse8.status;
                error.code = _responseData8.code;
                error.requestId = _responseData8.requestId || _httpResponse8.headers.get("x-request-id");
                error.upstreamRequestId = _responseData8.upstreamRequestId;
                throw error;
            }
            if (!_responseData8 || _responseData8.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
            const response = _responseData8;
            const companies = response.data.rows || [];
            results.appendChild(element("p", "infoText", `${response.data.total || 0} empresas registradas en Enterprise.`));
            results.appendChild(chartGrid(EstadoDeLasEmpresasEnEstaPaginaChart([{
                label: "Activas",
                total: companies.filter(company => company.active).length
            }, {
                label: "Suspendidas",
                total: companies.filter(company => !company.active).length
            }], "La gráfica corresponde a las empresas cargadas en la página actual."), EmpresasPorEstadoDeCredencialChart(companies)));
            for (const company of companies) {
                const section = element("section", "users__card");
                section.appendChild(element("h3", "users__card-title", `${company.legalName} (${company.clientId})`));
                section.appendChild(element("p", "infoText", `Contacto: ${company.contactEmail} · Estado: ${company.active ? "Activo" : "Suspendido"} · Credencial: ${company.credentialStatus}`));
                const actions = element("div", "filters__actions");
                if (this.session.currentUser.role === "admin") {
                    const toggle = element("button", "button button--secondary", company.active ? "Suspender" : "Activar");
                    toggle.addEventListener("click", async () => {
                        try {
                            const _httpResponse0 = await fetch(API_URL + `/api/companies/${encodeURIComponent(company.clientId)}`, {
                                method: "PATCH",
                                headers: {
                                    Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`,
                                    "Content-Type": "application/json"
                                },
                                body: JSON.stringify({
                                    active: !company.active
                                }),
                                signal: AbortSignal.timeout(20000)
                            });
                            const _responseData0 = await _httpResponse0.json();
                            if (!_httpResponse0.ok) {
                                const error = new Error(_responseData0.message || "No fue posible completar la operación.");
                                error.status = _httpResponse0.status;
                                error.code = _responseData0.code;
                                error.requestId = _responseData0.requestId || _httpResponse0.headers.get("x-request-id");
                                error.upstreamRequestId = _responseData0.upstreamRequestId;
                                throw error;
                            }
                            if (!_responseData0 || _responseData0.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
                            await this.renderCompanies();
                        } catch (error) {
                            this.showError(error);
                        }
                    });
                    actions.appendChild(toggle);
                }
                if (this.session.currentUser.role === "admin") {
                    const superadminLink = element("button", "button button--secondary", "Aprovisionar empresa");
                    superadminLink.type = "button";
                    superadminLink.addEventListener("click", () => {
                        this.navigate("provisioning");
                        const input = document.querySelector("#provisionClientId");
                        if (input) {
                            input.value = company.clientId;
                            input.closest("form")?.requestSubmit();
                        }
                    });
                    actions.appendChild(superadminLink);
                }
                if (["admin", "auditor"].includes(this.session.currentUser.role)) {
                    const providersLink = element("button", "button button--secondary", "Proveedores");
                    providersLink.type = "button";
                    providersLink.addEventListener("click", () => this.navigate("validation-providers", { clientId: company.clientId }));
                    actions.appendChild(providersLink);
                }
                // Permisos y tarifas se cargan únicamente al solicitarlo.
                const settingsButton = element("button", "button button--secondary", "Procesadores y tarifas");
                settingsButton.addEventListener("click", async () => {
                    const existing = section.querySelector(".companies__settings");
                    if (existing) {
                        existing.remove();
                        return;
                    }
                    const panel = element("section", "companies__settings");
                    panel.appendChild(element("h4", "users__card-title", "Administración comercial"));
                    try {
                        const _httpResponse1 = await fetch(API_URL + `/api/companies/${encodeURIComponent(company.clientId)}/processors`, {
                            method: "GET",
                            headers: {
                                Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`
                            },
                            signal: AbortSignal.timeout(20000)
                        });
                        const _responseData1 = await _httpResponse1.json();
                        if (!_httpResponse1.ok) {
                            const error = new Error(_responseData1.message || "No fue posible completar la operación.");
                            error.status = _httpResponse1.status;
                            error.code = _responseData1.code;
                            error.requestId = _responseData1.requestId || _httpResponse1.headers.get("x-request-id");
                            error.upstreamRequestId = _responseData1.upstreamRequestId;
                            throw error;
                        }
                        if (!_responseData1 || _responseData1.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
                        const _httpResponse10 = await fetch(API_URL + `/api/companies/${encodeURIComponent(company.clientId)}/billing-rates`, {
                            method: "GET",
                            headers: {
                                Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`
                            },
                            signal: AbortSignal.timeout(20000)
                        });
                        const _responseData10 = await _httpResponse10.json();
                        if (!_httpResponse10.ok) {
                            const error = new Error(_responseData10.message || "No fue posible completar la operación.");
                            error.status = _httpResponse10.status;
                            error.code = _responseData10.code;
                            error.requestId = _responseData10.requestId || _httpResponse10.headers.get("x-request-id");
                            error.upstreamRequestId = _responseData10.upstreamRequestId;
                            throw error;
                        }
                        if (!_responseData10 || _responseData10.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
                        const [permissions, tariffs] = [_responseData1, _responseData10];
                        panel.appendChild(element("p", "infoText", "Procesadores autorizados y demás reglas:"));
                        panel.appendChild(chartGrid(ProcesadoresPorEstadoChart(permissions.data || []), TarifasActivasEInactivasChart((tariffs.data || []).map(rate => ({
                            state: rate.active ? "Activa" : "Inactiva"
                        })))));
                        panel.appendChild(this.renderProcessorPermissions(permissions.data || []));
                        panel.appendChild(element("p", "infoText", "Tarifas por evento:"));
                        panel.appendChild(this.renderCompanyRates(tariffs.data || []));
                        if (this.session.currentUser.role === "admin") {
                            const permissionForm = element("form", "adminForm");
                            const processor = new Inputs({
                                id: `processor-${company.clientId}`,
                                labelTextContent: "Procesador"
                            });
                            const permissionStatus = new Inputs({
                                id: `permission-${company.clientId}`,
                                labelTextContent: "Estado",
                                options: [{
                                    value: "active",
                                    text: "Autorizado"
                                }, {
                                    value: "suspended",
                                    text: "Suspendido"
                                }, {
                                    value: "revoked",
                                    text: "Revocado"
                                }]
                            });
                            const reason = new Inputs({
                                id: `reason-${company.clientId}`,
                                labelTextContent: "Motivo (mín. 12 caracteres)"
                            });
                            [processor, permissionStatus, reason].forEach(input => input.render(permissionForm));
                            const savePermission = element("button", "button button--primary", "Guardar permiso");
                            savePermission.type = "submit";
                            permissionForm.appendChild(savePermission);
                            permissionForm.addEventListener("submit", async event => {
                                event.preventDefault();
                                savePermission.disabled = true;
                                try {
                                    const _httpResponse11 = await fetch(API_URL + `/api/companies/${encodeURIComponent(company.clientId)}/processors`, {
                                        method: "PUT",
                                        headers: {
                                            Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`,
                                            "Content-Type": "application/json"
                                        },
                                        body: JSON.stringify({
                                            paymentProcessor: processor.input.value.trim(),
                                            status: permissionStatus.input.value,
                                            reason: reason.input.value.trim()
                                        }),
                                        signal: AbortSignal.timeout(20000)
                                    });
                                    const _responseData11 = await _httpResponse11.json();
                                    if (!_httpResponse11.ok) {
                                        const error = new Error(_responseData11.message || "No fue posible completar la operación.");
                                        error.status = _httpResponse11.status;
                                        error.code = _responseData11.code;
                                        error.requestId = _responseData11.requestId || _httpResponse11.headers.get("x-request-id");
                                        error.upstreamRequestId = _responseData11.upstreamRequestId;
                                        throw error;
                                    }
                                    if (!_responseData11 || _responseData11.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
                                    this.alertModal.open("Permiso actualizado. Vuelve a abrir el panel para consultar el estado.");
                                    panel.remove();
                                } catch (error) {
                                    this.showError(error);
                                } finally {
                                    savePermission.disabled = false;
                                }
                            });
                            panel.appendChild(permissionForm);
                            const rateForm = element("form", "adminForm");
                            const eventType = new BillingEventSelect({
                                id: `event-${company.clientId}`,
                                includeAll: false
                            });
                            const unitPrice = new Inputs({
                                id: `price-${company.clientId}`,
                                type: "number",
                                labelTextContent: "Precio unitario"
                            });
                            unitPrice.input.min = "0";
                            unitPrice.input.step = "0.01";
                            [eventType, unitPrice].forEach(input => input.render(rateForm));
                            unitPrice.input.required = true;
                            rateForm.appendChild(element("p", "infoText", "El precio se aplica a los eventos correspondientes. Los cierres anteriores conservan sus importes."));
                            const saveRate = element("button", "button button--primary", "Guardar tarifa");
                            saveRate.type = "submit";
                            rateForm.appendChild(saveRate);
                            rateForm.addEventListener("submit", async event => {
                                event.preventDefault();
                                saveRate.disabled = true;
                                try {
                                    const _httpResponse12 = await fetch(API_URL + `/api/companies/${encodeURIComponent(company.clientId)}/billing-rates`, {
                                        method: "PUT",
                                        headers: {
                                            Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`,
                                            "Content-Type": "application/json"
                                        },
                                        body: JSON.stringify({
                                            eventType: eventType.input.value.trim(),
                                            unitPrice: Number(unitPrice.input.value),
                                            currency: "USD",
                                            active: true
                                        }),
                                        signal: AbortSignal.timeout(20000)
                                    });
                                    const _responseData12 = await _httpResponse12.json();
                                    if (!_httpResponse12.ok) {
                                        const error = new Error(_responseData12.message || "No fue posible completar la operación.");
                                        error.status = _httpResponse12.status;
                                        error.code = _responseData12.code;
                                        error.requestId = _responseData12.requestId || _httpResponse12.headers.get("x-request-id");
                                        error.upstreamRequestId = _responseData12.upstreamRequestId;
                                        throw error;
                                    }
                                    if (!_responseData12 || _responseData12.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
                                    this.alertModal.open("Tarifa actualizada. Vuelve a abrir el panel para consultar el estado.");
                                    panel.remove();
                                } catch (error) {
                                    this.showError(error);
                                } finally {
                                    saveRate.disabled = false;
                                }
                            });
                            panel.appendChild(rateForm);
                        }
                        const previewStart = new DateInput({
                            id: `billStart-${company.clientId}`,
                            labelTextContent: "Desde"
                        });
                        const previewEnd = new DateInput({
                            id: `billEnd-${company.clientId}`,
                            labelTextContent: "Hasta"
                        });
                        previewStart.render(panel);
                        previewEnd.render(panel);
                        const previewButton = element("button", "button button--secondary", "Previsualizar facturación");
                        previewButton.addEventListener("click", async () => {
                            const period = { startDate: previewStart.readDate(), endDate: previewEnd.readDate() };
                            if (!this.ensureReportPeriod(period)) return;
                            try {
                                const query = new URLSearchParams(period);
                                const _httpResponse13 = await fetch(API_URL + `/api/companies/${encodeURIComponent(company.clientId)}/billing-preview?${query}`, {
                                    method: "GET",
                                    headers: {
                                        Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`
                                    },
                                    signal: AbortSignal.timeout(20000)
                                });
                                const _responseData13 = await _httpResponse13.json();
                                if (!_httpResponse13.ok) {
                                    const error = new Error(_responseData13.message || "No fue posible completar la operación.");
                                    error.status = _httpResponse13.status;
                                    error.code = _responseData13.code;
                                    error.requestId = _responseData13.requestId || _httpResponse13.headers.get("x-request-id");
                                    error.upstreamRequestId = _responseData13.upstreamRequestId;
                                    throw error;
                                }
                                if (!_responseData13 || _responseData13.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
                                const result = _responseData13;
                                panel.querySelector(".companies__preview")?.remove();
                                const output = element("div", "companies__preview");
                                output.appendChild(this.renderBillingPreview(result.data.rows));
                                const totals = result.data.totals;
                                if (totals) {
                                    output.appendChild(element("p", "infoText", `Total del período: ${Number(totals.amountUsd || 0).toFixed(2)} · Eventos sin tarifa: ${totals.unpricedEvents}.`));
                                }
                                output.appendChild(element("p", "infoText", result.data.note));
                                panel.appendChild(output);
                            } catch (error) {
                                this.showError(error);
                            }
                        });
                        panel.appendChild(previewButton);
                        await this.appendCommercialFeatures(panel, company);
                    } catch (error) {
                        this.showError(error);
                        return;
                    }
                    section.appendChild(panel);
                });
                actions.appendChild(settingsButton);
                const allPermissions = element("button", "button button--secondary", "Consultar permisos autorizados");
                allPermissions.type = "button";
                allPermissions.addEventListener("click", () => this.openProcessors({
                    clientId: company.clientId,
                    searched: true
                }));
                actions.appendChild(allPermissions);
                const reportSelect = new Inputs({
                    id: `report-${company.clientId}`,
                    labelTextContent: "Reporte",
                    options: [{
                        value: "clients",
                        text: "Clientes"
                    }, {
                        value: "deposits",
                        text: "Depósitos"
                    }, {
                        value: "validations",
                        text: "Validaciones"
                    }, {
                        value: "withdrawals",
                        text: "Retiros"
                    }, {
                        value: "billing",
                        text: "Facturación"
                    }, {
                        value: "accounts",
                        text: "Cuentas bancarias"
                    }]
                });
                const start = new DateInput({
                    id: `start-${company.clientId}`,
                    labelTextContent: "Fecha inicial"
                });
                const end = new DateInput({
                    id: `end-${company.clientId}`,
                    labelTextContent: "Fecha final"
                });
                reportSelect.render(section);
                start.render(section);
                end.render(section);
                const view = element("button", "button button--primary", "Buscar reporte");
                view.addEventListener("click", async () => {
                    const period = { startDate: start.readDate(), endDate: end.readDate() };
                    if (!this.ensureReportPeriod(period)) return;
                    // Abre el reporte concreto con el comercio y el período elegidos.
                    this.navigate(reportSelect.input.value, {
                        clientId: company.clientId,
                        ...period
                    });
                });
                actions.appendChild(view);
                section.appendChild(actions);
                results.appendChild(section);
            }
            if (!companies.length) {
                results.appendChild(element("p", "infoText", "No hay empresas registradas con este filtro."));
            }
            const footer = element("div", "report__pagination");
            const previous = element("button", "button button--secondary", "← Anterior");
            const next = element("button", "button button--secondary", "Siguiente →");
            previous.type = next.type = "button";
            previous.disabled = page <= 1;
            next.disabled = page * 30 >= (response.data.total || 0);
            previous.addEventListener("click", () => this.renderCompanies({
                clientId,
                page: page - 1
            }));
            next.addEventListener("click", () => this.renderCompanies({
                clientId,
                page: page + 1
            }));
            footer.append(previous, element("span", "report__count", `Página ${page}`), next);
            results.appendChild(footer);
        } catch (error) {
            this.showError(error);
        }
    };
    /* Presenta las columnas explícitas de PriceHistory con texto seguro. */
    renderPriceHistory(rows) {
        const wrapper = document.createElement("div");
        wrapper.className = "report__table-container";
        const table = document.createElement("table");
        table.className = "report__table";
        const heading = table.createTHead().insertRow();
        const headers = ["Tipo de evento facturable", "Precio unitario", "Activo", "Fecha", "time", "createdBy"];
        headers.forEach(text => new Headers(text).render(heading));
        const body = table.createTBody();
        if (!rows.length) {
            const cell = body.insertRow().insertCell();
            cell.colSpan = 6;
            cell.className = "report__empty";
            cell.textContent = "Sin registros para esta consulta.";
        }
        for (const item of rows) {
            const row = body.insertRow();
            const eventTypeCell = row.insertCell();
            eventTypeCell.className = "data__row";
            eventTypeCell.textContent = formatField(item.eventType, "eventType");
            const unitPriceCell = row.insertCell();
            unitPriceCell.className = "data__row";
            unitPriceCell.textContent = formatField(item.unitPrice, "unitPrice");
            const activeCell = row.insertCell();
            activeCell.className = "data__row";
            activeCell.textContent = formatField(item.active, "active");
            const dateCell = row.insertCell();
            dateCell.className = "data__row";
            dateCell.textContent = formatField(item.date, "date");
            const timeCell = row.insertCell();
            timeCell.className = "data__row";
            timeCell.textContent = formatField(item.time, "time");
            const createdByCell = row.insertCell();
            createdByCell.className = "data__row";
            createdByCell.textContent = formatField(item.createdBy, "createdBy");
        }
        wrapper.appendChild(table);
        return wrapper;
    }
    /* Crea los controles propios de esta pantalla y recoge sus valores al buscar. */
    createCompaniesFilters(values, onSearch) {
        const form = document.createElement("form");
        form.className = "filters";
        const clientIdClass = new Inputs({
            id: "CompaniesView-clientId",
            type: "text",
            labelTextContent: "ID de empresa"
        });
        clientIdClass.render(form);
        const clientIdInput = clientIdClass.input;
        clientIdInput.value = values.clientId || "";
        const actions = document.createElement("div");
        actions.className = "filters__actions";
        const search = document.createElement("button");
        search.type = "submit";
        search.className = "button button--primary";
        search.textContent = "Buscar";
        actions.appendChild(search);
        form.appendChild(actions);
        form.addEventListener("submit", event => {
            event.preventDefault();
            const filters = {
                clientId: clientIdInput.value.trim()
            };
            onSearch(filters);
        });
        return {
            form,
            actions
        };
    }
    /* Presenta las columnas explícitas de ProcessorPermissions con texto seguro. */
    renderProcessorPermissions(rows) {
        const wrapper = document.createElement("div");
        wrapper.className = "report__table-container";
        const table = document.createElement("table");
        table.className = "report__table";
        const heading = table.createTHead().insertRow();
        const headers = ["Procesador de pagos", "Estado", "Motivo", "Modificado por"];
        headers.forEach(text => new Headers(text).render(heading));
        const body = table.createTBody();
        if (!rows.length) {
            const cell = body.insertRow().insertCell();
            cell.colSpan = 4;
            cell.className = "report__empty";
            cell.textContent = "Sin registros para esta consulta.";
        }
        for (const item of rows) {
            const row = body.insertRow();
            const paymentProcessorCell = row.insertCell();
            paymentProcessorCell.className = "data__row";
            paymentProcessorCell.textContent = formatField(item.paymentProcessor, "paymentProcessor");
            const statusCell = row.insertCell();
            statusCell.className = "data__row";
            statusCell.textContent = formatField(item.status, "status");
            const reasonCell = row.insertCell();
            reasonCell.className = "data__row";
            reasonCell.textContent = formatField(item.reason, "reason");
            const updatedByCell = row.insertCell();
            updatedByCell.className = "data__row";
            updatedByCell.textContent = formatField(item.updatedBy, "updatedBy");
        }
        wrapper.appendChild(table);
        return wrapper;
    }
    /* Presenta las columnas explícitas de CompanyRates con texto seguro. */
    renderCompanyRates(rows) {
        const wrapper = document.createElement("div");
        wrapper.className = "report__table-container";
        const table = document.createElement("table");
        table.className = "report__table";
        const heading = table.createTHead().insertRow();
        const headers = ["Tipo de evento facturable", "Precio unitario", "Activo"];
        headers.forEach(text => new Headers(text).render(heading));
        const body = table.createTBody();
        if (!rows.length) {
            const cell = body.insertRow().insertCell();
            cell.colSpan = 3;
            cell.className = "report__empty";
            cell.textContent = "Sin registros para esta consulta.";
        }
        for (const item of rows) {
            const row = body.insertRow();
            const eventTypeCell = row.insertCell();
            eventTypeCell.className = "data__row";
            eventTypeCell.textContent = formatField(item.eventType, "eventType");
            const unitPriceCell = row.insertCell();
            unitPriceCell.className = "data__row";
            unitPriceCell.textContent = formatField(item.unitPrice, "unitPrice");
            const activeCell = row.insertCell();
            activeCell.className = "data__row";
            activeCell.textContent = formatField(item.active, "active");
        }
        wrapper.appendChild(table);
        return wrapper;
    }
    /* Presenta las columnas explícitas de BillingPreview con texto seguro. */
    renderBillingPreview(rows) {
        const wrapper = document.createElement("div");
        wrapper.className = "report__table-container";
        const table = document.createElement("table");
        table.className = "report__table";
        const heading = table.createTHead().insertRow();
        const headers = ["Tipo de evento facturable", "Cantidad", "Precio unitario", "Importe", "Tarifa no configurada"];
        headers.forEach(text => new Headers(text).render(heading));
        const body = table.createTBody();
        if (!rows.length) {
            const cell = body.insertRow().insertCell();
            cell.colSpan = 5;
            cell.className = "report__empty";
            cell.textContent = "Sin registros para esta consulta.";
        }
        for (const item of rows) {
            const row = body.insertRow();
            const eventTypeCell = row.insertCell();
            eventTypeCell.className = "data__row";
            eventTypeCell.textContent = formatField(item.eventType, "eventType");
            const quantityCell = row.insertCell();
            quantityCell.className = "data__row";
            quantityCell.textContent = formatField(item.quantity, "quantity");
            const unitPriceCell = row.insertCell();
            unitPriceCell.className = "data__row";
            unitPriceCell.textContent = formatField(item.unitPrice, "unitPrice");
            const amountUsdCell = row.insertCell();
            amountUsdCell.className = "data__row";
            amountUsdCell.textContent = formatField(item.amountUsd, "amountUsd");
            const missingRateCell = row.insertCell();
            missingRateCell.className = "data__row";
            missingRateCell.textContent = formatField(item.missingRate, "missingRate");
        }
        wrapper.appendChild(table);
        return wrapper;
    }
}
