import { API_URL } from "../config.js";
import { chart, chartGrid } from "../utils/ChartPresentation.js";

// La pantalla presenta las cifras del backend sin estimar importes contractuales por su cuenta.
export const providerCostMoney = value => Number.isFinite(value) ? new Intl.NumberFormat("es-MX", {
    style: "currency", currency: "USD", minimumFractionDigits: 6, maximumFractionDigits: 6
}).format(value) : "No estimable";
const money = providerCostMoney;
const mxnMoney = value => {
    if (!Number.isFinite(value)) return "No estimable";
    const digits = Math.abs(value) > 0 && Math.abs(value) < 1 ? 4 : 2;
    const formatter = new Intl.NumberFormat("es-MX", {
        style: "currency", currency: "MXN", currencyDisplay: "code",
        minimumFractionDigits: digits, maximumFractionDigits: digits
    });
    if (value > 0 && value < 0.0001) return "< " + formatter.format(0.0001);
    return formatter.format(value);
};
const providerLabel = provider => ({
    perfect_flow_ocr: "OCR interno Perfect Flow",
    perfect_flow_liveness: "Biometría interna Perfect Flow",
    aws: "Amazon AWS", verificamex: "Verificamex", apimarket: "API Market", stp: "STP", perfectflow: "Perfect Flow (interno)"
}[provider] || "Sin evidencia");
const statusLabel = status => ({
    accepted: "Aceptado", not_sent: "No enviado", failed: "Fallido (cobro sin confirmar)",
    uncertain: "Incierto", sending: "Pendiente", unattributed: "Sin evidencia"
}[status] || "Sin evidencia");
const issueLabel = issue => ({
    RATE_NOT_AVAILABLE: "Sin tarifa vigente", EVIDENCE_NOT_AVAILABLE: "Sin evidencia",
    CHARGE_NOT_CONFIRMED: "Cobro sin confirmar", AMOUNT_TOO_LARGE: "Monto no estimable",
    USAGE_NOT_AVAILABLE: "Consumo de tokens no disponible"
}[issue] || "");
const visualDate = value => {
    const date = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return date ? date[3] + "/" + date[2] + "/" + date[1] : "—";
};
const effectiveDate = value => {
    const date = new Date(value);
    return value && Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("es-MX", {
        timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit"
    }).format(date) : "—";
};
const addCell = (row, value, className = "") => {
    const cell = document.createElement("td");
    cell.className = "data__row" + (className ? " " + className : "");
    cell.textContent = value;
    row.append(cell);
    return cell;
};
const addRow = (body, values) => {
    const row = document.createElement("tr");
    row.className = "report__row";
    values.forEach(value => addCell(row, value));
    body.append(row);
    return row;
};
const addEmptyRow = (body, text, columns) => {
    const row = addRow(body, []);
    const cell = addCell(row, text, "provider-costs__empty-cell");
    cell.colSpan = columns;
};
const subtext = (cell, value) => {
    const line = document.createElement("small");
    line.className = "provider-costs__subtext";
    line.textContent = value;
    cell.append(line);
};
const setBadge = (node, label, kind) => {
    node.textContent = label;
    node.className = "provider-costs__badge provider-costs__badge--" + kind;
};
const makeBadge = (cell, label, kind) => {
    const badge = document.createElement("span");
    setBadge(badge, label, kind);
    cell.append(badge);
};
const rateKey = item => item.provider + ":" + item.service;
const referenceMoney = value => Number.isFinite(value) ? money(value) : "Consultar contrato";
const referenceMxn = value => Number.isFinite(value) ? mxnMoney(value) : "—";
const displayEstimate = (estimate, known) => Number.isFinite(estimate) ? money(estimate) :
    Number.isFinite(known) ? "Parcial: " + money(known) : "No estimable";

// Consulta privada de costos externos. No altera los reportes ni los precios de venta.
export default class ProviderCostView {
    constructor({ user, readFilters, validateFilters, onUnauthorized }) {
        this.user = user;
        this.readFilters = readFilters;
        this.validateFilters = validateFilters;
        this.onUnauthorized = onUnauthorized;
        if (!["admin", "auditor"].includes(user.role)) return;
        for (const [name, id] of Object.entries({
            report: "providerCostReport", search: "providerCostSearch", month: "providerCostMonth", status: "providerCostStatus",
            summary: "providerCostSummary", activity: "providerCostActivity", empty: "providerCostEmpty",
            costNote: "providerCostNote", flows: "providerCostFlows", groups: "providerCostGroups",
            rows: "providerCostRows", previous: "providerCostPrevious", next: "providerCostNext",
            pageText: "providerCostPage", detail: "providerCostDetail", catalog: "providerRateCatalog",
            rateCount: "providerRateCount", rateExchange: "providerRateExchange", rateActionsHeader: "providerRateActionHeader",
            rateForm: "providerRateForm", rateSelect: "providerRateService", rateCost: "providerRateCost",
            rateActive: "providerRateActive", rateReason: "providerRateReason", rateNote: "providerRateNote",
            rateSave: "providerRateSave", useReference: "providerUseReference",
            referenceActions: "providerReferenceActions", applyReferences: "providerApplyReferences",
            referenceHint: "providerReferenceHint", referenceConfirmation: "providerReferenceConfirmation",
            referenceScope: "providerReferenceScope", referenceReason: "providerReferenceReason",
            referenceConfirm: "providerReferenceConfirm", referenceCancel: "providerReferenceCancel",
            referenceStatus: "providerReferenceStatus",
            filterProvider: "providerCostFilterProvider", filterService: "providerCostFilterService",
            filterEngine: "providerCostFilterEngine", filterStatus: "providerCostFilterStatus",
            charts: "providerCostCharts", exportCsv: "providerCostExportCsv"
        })) this[name] = document.querySelector("#" + id);
        this.report.classList.remove("hidden");
        this.page = 1;
        this.loading = false;
        this.search.addEventListener("click", () => this.query());
        this.month.addEventListener("click", () => this.queryMonth());
        this.previous.addEventListener("click", () => this.load(this.page - 1));
        this.next.addEventListener("click", () => this.load(this.page + 1));
        for (const control of [this.filterProvider, this.filterService, this.filterEngine, this.filterStatus].filter(Boolean)) {
            control.addEventListener("change", () => { if (this.filters) void this.load(1); });
        }
        if (this.exportCsv) {
            this.exportCsv.addEventListener("click", () => this.downloadCsv());
        }
        if (user.role === "admin") {
            this.rateForm.classList.remove("hidden");
            this.rateActionsHeader.classList.remove("hidden");
            this.referenceActions.classList.remove("hidden");
            this.rateSelect.addEventListener("change", () => this.renderRate());
            this.useReference.addEventListener("click", () => this.prefillReference());
            this.rateForm.addEventListener("submit", event => {
                event.preventDefault();
                void this.saveRate();
            });
            this.applyReferences.addEventListener("click", () => this.openReferenceConfirmation());
            this.referenceCancel.addEventListener("click", () => this.closeReferenceConfirmation(true));
            this.referenceConfirmation.addEventListener("submit", event => {
                event.preventDefault();
                void this.saveReferences();
            });
        }
    }

    request = async (path, options = {}) => {
        const response = await fetch(API_URL + path, {
            ...options, headers: {
                Authorization: "Bearer " + (sessionStorage.getItem("backoffice_token") || ""),
                ...(options.body ? { "Content-Type": "application/json" } : {})
            }, signal: AbortSignal.timeout(60000)
        });
        if (response.status === 401) this.onUnauthorized();
        const result = await response.json();
        if (!response.ok || result.success !== true) throw new Error(result.message || "No fue posible consultar los costos.");
        return result.data;
    };

    query = async () => {
        if (this.loading) return;
        const filters = this.readFilters();
        const errors = this.validateFilters(filters);
        if (!filters.clientId || errors.length) {
            this.status.textContent = !filters.clientId ? "Indica el ID de empresa en los filtros de esta página." : errors[0];
            return;
        }
        this.filters = { clientId: filters.clientId, startDate: filters.startDate, endDate: filters.endDate };
        await this.load(1);
    };

    queryMonth = async () => {
        if (this.loading) return;
        const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
            timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit"
        }).formatToParts(new Date()).map(part => [part.type, part.value]));
        const month = parts.year + "-" + parts.month;
        const values = { ...this.readFilters(), startDate: month + "-01", endDate: month + "-" + parts.day };
        const errors = this.validateFilters(values);
        if (!values.clientId || errors.length) {
            this.status.textContent = !values.clientId ? "Indica el ID de empresa en los filtros de esta página." : errors[0];
            return;
        }
        // Atajo independiente del reporte comercial: las fechas de los filtros superiores no cambian.
        this.filters = { clientId: values.clientId, startDate: values.startDate, endDate: values.endDate };
        await this.load(1);
    };

    setLoading = loading => {
        this.loading = loading;
        this.report.setAttribute("aria-busy", String(loading));
        this.search.disabled = this.month.disabled = loading;
        this.previous.disabled = loading || !this.data || this.page <= 1;
        this.next.disabled = loading || !this.data || this.page * this.data.limit >= this.data.total;
        if (this.user.role !== "admin") return;
        this.rateSave.disabled = loading || !this.selectedRate();
        this.useReference.disabled = loading || !Number.isFinite(this.selectedRate()?.referenceUsd);
        this.applyReferences.disabled = loading || !this.pendingReferences().length;
        this.referenceConfirm.disabled = this.referenceCancel.disabled = loading;
        this.rateSelect.disabled = this.rateCost.disabled = this.rateActive.disabled = this.rateReason.disabled = loading;
        this.referenceReason.disabled = loading;
        for (const button of this.catalog.querySelectorAll("button")) button.disabled = loading;
    };

    load = async page => {
        if (this.loading || !this.filters || page < 1) return;
        this.data = null;
        this.setLoading(true);
        this.closeReferenceConfirmation();
        this.referenceStatus.classList.add("hidden");
        this.detail.classList.add("hidden");
        this.status.textContent = "Consultando costos y tarifas por comercio…";
        try {
            const extra = {};
            if (this.filterProvider?.value) extra.provider = this.filterProvider.value;
            if (this.filterService?.value) extra.service = this.filterService.value;
            if (this.filterEngine?.value) extra.engine = this.filterEngine.value;
            if (this.filterStatus?.value) extra.status = this.filterStatus.value;
            const query = new URLSearchParams({ ...this.filters, ...extra, page: String(page), limit: "30" });
            this.data = await this.request("/api/billing/provider-costs?" + query);
            this.page = page;
            this.render();
        } catch (error) {
            this.status.textContent = error.message;
        } finally {
            this.setLoading(false);
        }
    };

    render = () => {
        const data = this.data;
        const environment = data.environment === "development" ? "Desarrollo" :
            data.environment === "production" ? "Producción" : data.environment;
        this.status.textContent = "Comercio " + data.clientId + " · " + environment + " · " +
            visualDate(data.startDate) + " a " + visualDate(data.endDate);
        this.renderFlows();
        this.renderCatalog();
        this.renderConsumption();
        this.detail.classList.remove("hidden");
        if (this.user.role === "admin") {
            const selected = this.rateSelect.value;
            this.rateSelect.replaceChildren();
            for (const rate of data.rates) {
                const option = document.createElement("option");
                option.value = rateKey(rate);
                option.textContent = providerLabel(rate.provider) + " · " + rate.label;
                this.rateSelect.append(option);
            }
            if (data.rates.some(rate => rateKey(rate) === selected)) this.rateSelect.value = selected;
            this.renderRate();
        }
    };

    renderFlows = () => {
        const flows = this.data.referenceFlows || [];
        this.flows.replaceChildren();
        if (!flows.length) addEmptyRow(this.flows, "No hay referencias de eventos disponibles.", 6);
        for (const flow of flows) {
            const row = addRow(this.flows, [flow.label, flow.providerLabel]);
            if (flow.id === "pld_identity_verification_aws:hybrid") row.classList.add("provider-costs__flow--hybrid");
            if (Array.isArray(flow.components) && flow.components.length > 1) {
                const componentLabels = flow.components.map(component => component.label || component.service).filter(Boolean);
                if (componentLabels.length) subtext(row.children[1], componentLabels.join(" · "));
            }
            if (flow.variableEngineNote) {
                subtext(row.children[1], flow.variableEngineNote);
            }
            addCell(row, referenceMoney(flow.referenceUsd), "provider-costs__money provider-costs__money--reference");
            addCell(row, referenceMxn(flow.referenceMxn), "provider-costs__money");
            addCell(row, Number.isFinite(flow.currentUsd) ? money(flow.currentUsd) : "Sin tarifa completa", "provider-costs__money");
            addCell(row, referenceMxn(flow.currentMxn), "provider-costs__money");
        }
    };

    buildQueryParams = (page, limit = 30) => {
        const extra = {};
        if (this.filterProvider?.value) extra.provider = this.filterProvider.value;
        if (this.filterService?.value) extra.service = this.filterService.value;
        if (this.filterEngine?.value) extra.engine = this.filterEngine.value;
        if (this.filterStatus?.value) extra.status = this.filterStatus.value;
        return new URLSearchParams({ ...this.filters, ...extra, page: String(page), limit: String(limit) });
    };

    downloadCsv = async () => {
        if (!this.data?.groups?.length && !this.data?.rows?.length) return;
        if (this.exportCsv) this.exportCsv.disabled = true;
        try {
            let allRows = Array.isArray(this.data.rows) ? [...this.data.rows] : [];
            const expectedTotal = Number(this.data.total ?? allRows.length);
            let exportComplete = allRows.length >= expectedTotal;
            if (!exportComplete && this.filters && expectedTotal > 0) {
                const pageLimit = 100;
                const totalPages = Math.min(Math.ceil(expectedTotal / pageLimit), 500);
                const collected = [];
                const seenIds = new Set();
                for (let p = 1; p <= totalPages; p++) {
                    const pageData = await this.request("/api/billing/provider-costs?" + this.buildQueryParams(p, pageLimit));
                    for (const row of pageData?.rows || []) {
                        if (row?.id && seenIds.has(row.id)) continue;
                        if (row?.id) seenIds.add(row.id);
                        collected.push(row);
                    }
                    if (!pageData?.rows?.length || collected.length >= (pageData.total ?? expectedTotal)) break;
                }
                if (collected.length) {
                    allRows = collected;
                    exportComplete = allRows.length >= expectedTotal;
                }
            }
            const escapeCell = value => `"${String(value ?? "").replace(/"/g, '""')}"`;
            const usdOrUnknown = value => Number.isFinite(value) ? value.toFixed(6) : "No estimable";
            const tokensOrNA = (engine, value) => engine === "bedrock"
                ? (Number.isInteger(value) && value > 0 ? String(value) : "No disponible")
                : "No aplica";
            const scopeNote = exportComplete
                ? `Detalle completo filtrado (${allRows.length} de ${expectedTotal} operaciones del período ${this.data.startDate || ""} a ${this.data.endDate || ""})`
                : `Detalle parcial (${allRows.length} de ${expectedTotal} operaciones filtradas)`;
            const lines = [
                ["SECCION", "Resumen por proveedor, servicio y motor (estimado interno; no conciliado con factura del proveedor)"].map(escapeCell).join(","),
                ["Proveedor", "Servicio", "Motor", "Modelo", "Principal", "Complemento", "Respaldo/Rescate", "Aceptados", "No enviados", "Sin confirmar", "Tokens entrada", "Tokens salida", "Costo USD estimado", "Costo USD conocido"].map(escapeCell).join(",")
            ];
            for (const g of this.data.groups || []) {
                lines.push([
                    providerLabel(g.provider),
                    g.service || "No disponible",
                    g.engine || "default",
                    g.modelId || "No aplica",
                    g.primaryAttempts ?? 0,
                    g.complementAttempts ?? 0,
                    g.fallbackAttempts ?? 0,
                    g.accepted ?? 0,
                    g.notSent ?? 0,
                    g.unconfirmed ?? 0,
                    tokensOrNA(g.engine, g.inputTokens),
                    tokensOrNA(g.engine, g.outputTokens),
                    usdOrUnknown(g.estimatedCostUsd),
                    usdOrUnknown(g.knownCostUsd)
                ].map(escapeCell).join(","));
            }
            lines.push("");
            lines.push(["SECCION", `${scopeNote} — asociación a evento comercial != conciliación con factura del proveedor`].map(escapeCell).join(","));
            lines.push(["Fecha", "Evento comercial", "Referencia", "Referencia de sesión", "Asociación comercial", "Proveedores", "Respaldo/Rescate", "Venta USD", "Costo USD estimado", "Costo USD conocido", "Margen comparable USD", "Pasos (servicio/motor/rol/tokens/estado)"].map(escapeCell).join(","));
            for (const r of allRows) {
                const stepSummary = (r.steps || []).map(st => {
                    const tok = st.engine === "bedrock"
                        ? (st.usage ? `${st.usage.inputTokens ?? "?"}in/${st.usage.outputTokens ?? "?"}out` : "tokens:No disponible")
                        : "n/a";
                    return `${st.service || "sin_servicio"}[${st.provider || "?"}/${st.engine || "default"}/${st.attemptRole || "primary"}/${tok}/${st.status}]`;
                }).join(" ; ");
                lines.push([
                    visualDate(r.date),
                    r.label || r.eventType || "Intento sin evento comercial",
                    r.reference || "No disponible",
                    r.sessionReference || "No aplica",
                    r.eventType ? "Asociado a evento comercial (no conciliado con factura externa)" : "Sin evento comercial asociado",
                    (r.providers || []).map(providerLabel).join(" + ") || "Sin evidencia",
                    r.fallbackUsed ? "Sí" : "No",
                    usdOrUnknown(r.saleUsd),
                    usdOrUnknown(r.estimatedCostUsd),
                    usdOrUnknown(r.knownCostUsd),
                    usdOrUnknown(r.marginUsd),
                    stepSummary || "No disponible"
                ].map(escapeCell).join(","));
            }
            lines.push("");
            lines.push([
                "TOTALES",
                `Operaciones exportadas: ${allRows.length} de ${this.data.totals?.rows ?? expectedTotal}`,
                `Incompletas: ${this.data.totals?.partialRows ?? 0}`,
                `Venta comparable USD: ${usdOrUnknown(this.data.totals?.comparableSaleUsd)}`,
                `Costo estimado USD: ${usdOrUnknown(this.data.totals?.estimatedCostUsd)}`,
                `Costo conocido USD: ${usdOrUnknown(this.data.totals?.knownCostUsd)}`,
                `Margen comparable USD: ${usdOrUnknown(this.data.totals?.comparableMarginUsd)}`
            ].map(escapeCell).join(","));
            const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = `costos-proveedores-${this.data.clientId || "comercio"}-${this.data.startDate || ""}-${this.data.endDate || ""}.csv`;
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (error) {
            if (this.status) this.status.textContent = error?.message || "No fue posible exportar el archivo CSV completo.";
        } finally {
            if (this.exportCsv) this.exportCsv.disabled = !this.data || this.data.total === 0;
        }
    };

    renderCatalog = () => {
        const rates = this.data.rates;
        const exchange = this.data.referenceExchangeRate;
        if (Number.isFinite(exchange?.mxnPerUsd)) {
            const rate = new Intl.NumberFormat("es-MX", { minimumFractionDigits: 4, maximumFractionDigits: 6 }).format(exchange.mxnPerUsd);
            this.rateExchange.textContent = "Conversión informativa: 1 USD = " + rate + " MXN · " + visualDate(exchange.date) +
                ". No es tipo de cambio en tiempo real; las tarifas se registran en USD.";
        } else this.rateExchange.textContent = "Conversión informativa a MXN no disponible. Las tarifas se registran en USD.";
        const activeCount = rates.filter(rate => rate.current?.active).length;
        this.rateCount.textContent = activeCount + " de " + rates.length + " tarifas vigentes";
        const pending = this.pendingReferences().length;
        this.referenceHint.textContent = pending
            ? pending + " referencias con importe disponible y sin tarifa registrada."
            : "No quedan referencias con importe conocido por registrar.";
        this.catalog.replaceChildren();
        if (!rates.length) addEmptyRow(this.catalog, "No hay servicios disponibles.", this.user.role === "admin" ? 7 : 6);
        for (const rate of rates) {
            const row = addRow(this.catalog, [providerLabel(rate.provider), rate.label]);
            addCell(row, referenceMoney(rate.referenceUsd), "provider-costs__money provider-costs__money--reference");
            addCell(row, referenceMxn(rate.referenceMxn), "provider-costs__money");
            const current = addCell(row, rate.current ? money(rate.current.unitCostUsd) : "Sin registrar", "provider-costs__money");
            if (rate.current && Number.isFinite(rate.current.unitCostMxn)) subtext(current, "≈ " + mxnMoney(rate.current.unitCostMxn));
            const state = addCell(row, "");
            if (rate.current) {
                makeBadge(state, rate.current.active ? "Vigente" : "Desactivada", rate.current.active ? "success" : "warning");
                subtext(state, "Versión " + rate.current.version + " · " + effectiveDate(rate.current.effectiveAt));
            } else makeBadge(state, Number.isFinite(rate.referenceUsd) ? "Por registrar" : "Requiere contrato", "warning");
            if (this.user.role !== "admin") continue;
            const action = addCell(row, "");
            const button = document.createElement("button");
            const prefill = !rate.current && Number.isFinite(rate.referenceUsd);
            button.type = "button";
            button.className = "button button--secondary provider-costs__row-action";
            button.textContent = prefill ? "Usar referencia" : rate.current ? "Editar tarifa" : "Registrar costo";
            button.setAttribute("aria-label", button.textContent + ": " + providerLabel(rate.provider) + " · " + rate.label);
            button.addEventListener("click", () => this.editRate(rate, prefill));
            action.append(button);
        }
    };

    addKpi = (title, value, caption, tone) => {
        const card = document.createElement("article");
        card.className = "provider-costs__kpi" + (tone ? " provider-costs__kpi--" + tone : "");
        const label = document.createElement("p");
        label.className = "provider-costs__kpi-label";
        label.textContent = title;
        const amount = document.createElement("strong");
        amount.className = "provider-costs__kpi-value";
        amount.textContent = value;
        const hint = document.createElement("span");
        hint.className = "provider-costs__kpi-caption";
        hint.textContent = caption;
        card.append(label, amount, hint);
        this.summary.append(card);
    };

    renderConsumption = () => {
        const data = this.data, totals = data.totals;
        const noActivity = totals.consumptionStatus === "no_activity" || data.total === 0;
        const partial = totals.consumptionStatus === "partial" || totals.partialRows > 0;
        this.empty.classList.toggle("hidden", !noActivity);
        if (this.exportCsv) {
            this.exportCsv.disabled = noActivity;
        }
        if (this.charts) {
            this.charts.replaceChildren();
            if (!noActivity) {
                const engineSeries = [
                    { label: "Principal", total: totals.primarySteps || 0 },
                    { label: "Complemento oficial", total: totals.complementSteps || 0 },
                    { label: "Respaldo / rescate", total: totals.fallbackSteps || 0 },
                    { label: "Textract OCR", total: totals.textractSteps || 0 },
                    { label: "Bedrock OCR", total: totals.bedrockSteps || 0 },
                    { label: "Sin evento comercial", total: totals.unreconciledAttempts || 0 }
                ].filter(item => item.total > 0);
                const groupSeries = (data.groups || []).map(g => ({
                    label: providerLabel(g.provider) + (g.engine === "bedrock" ? " (Bedrock)" : ""),
                    total: (g.accepted || 0) + (g.unconfirmed || 0)
                }));
                const trendSeries = (data.dailyTrends || []).map(d => ({
                    label: `${visualDate(d.date)}${d.costComplete ? "" : " (parcial/sin costo)"}`,
                    total: d.rows || 0
                }));
                const cards = [];
                if (engineSeries.length) {
                    cards.push(chart("Motores, respaldos y asociación comercial", engineSeries, "Asociación con evento comercial (costo estimado; no conciliado con factura del proveedor)."));
                }
                if (groupSeries.length) {
                    cards.push(chart("Pasos por proveedor y motor", groupSeries, "Separa AWS Textract, Bedrock por tokens, Verificamex y STP."));
                }
                if (trendSeries.length) {
                    cards.push(chart("Tendencia diaria de operaciones", trendSeries, "Días marcados como parcial/sin costo conservan semántica No estimable (jamás costo cero)."));
                }
                if (cards.length) this.charts.append(chartGrid(...cards));
            }
        }
        this.costNote.textContent = data.note;
        setBadge(this.activity, noActivity ? "Sin consumo" : partial ? "Estimación parcial" : "Consumo estimado",
            noActivity ? "neutral" : partial ? "warning" : "success");
        this.summary.replaceChildren();
        this.addKpi("Costo externo estimado", noActivity ? "Sin consumo" : money(totals.estimatedCostUsd),
            noActivity ? "No hay operaciones en estas fechas." : "Total de costos no conciliados.", "featured");
        this.addKpi("Consumo según referencias", noActivity ? "—" : displayEstimate(totals.referenceEstimatedCostUsd, totals.referenceKnownCostUsd),
            "Orientativo; no es tarifa contractual ni cargo conciliado.", "reference");
        this.addKpi("Subtotal con evidencia y tarifa", noActivity ? "—" : money(totals.knownCostUsd),
            "Sólo cargos que se pueden estimar.");
        this.addKpi("Operaciones del período", String(data.total), totals.partialRows + " registros incompletos", partial ? "warning" : "");
        this.addKpi("Venta comparable", totals.comparableEvents ? money(totals.comparableSaleUsd) : "Sin comparación",
            totals.comparableEvents + " eventos con costo y venta");
        this.addKpi("Margen directo comparable", totals.comparableEvents ? money(totals.comparableMarginUsd) : "Sin comparación",
            "Diferencia entre venta y costo estimado.", "margin");
        const serviceLabel = (provider, service, engine = null, modelId = null) => {
            if (provider === "aws" && engine === "bedrock") {
                const side = service === "ine_ocr_front" ? "frente" : service === "ine_ocr_back" ? "reverso" : service || "OCR";
                return `Bedrock OCR ${side}${modelId ? ` (${modelId})` : ""}`;
            }
            return data.rates.find(item => item.provider === provider && item.service === service)?.label || service || "Sin atribución";
        };
        this.groups.replaceChildren();
        if (!data.groups.length) addEmptyRow(this.groups, "No hay consumo registrado para el período.", 8);
        for (const group of data.groups) {
            const label = serviceLabel(group.provider, group.service, group.engine, group.modelId) +
                (group.engine === "bedrock" && (group.inputTokens || group.outputTokens)
                    ? ` · ${group.inputTokens || 0} in / ${group.outputTokens || 0} out tokens`
                    : "");
            addRow(this.groups, [
                providerLabel(group.provider), label, group.accepted,
                group.notSent, group.unconfirmed, group.missingRate,
                displayEstimate(group.estimatedCostUsd, group.knownCostUsd), displayEstimate(group.referenceEstimatedCostUsd, group.referenceKnownCostUsd)
            ]);
        }
        this.rows.replaceChildren();
        if (!data.rows.length) addEmptyRow(this.rows, "No hay operaciones para mostrar.", 10);
        for (const item of data.rows) {
            const row = addRow(this.rows, [
                visualDate(item.date), item.label, item.reference || item.id,
                item.providers.length ? item.providers.map(providerLabel).join(" + ") : "Sin evidencia",
                item.fallbackUsed ? "Sí" : "No", money(item.saleUsd), money(item.estimatedCostUsd), 
                displayEstimate(item.referenceEstimatedCostUsd, item.referenceKnownCostUsd), money(item.marginUsd)
            ]);
            const cell = addCell(row, "", "provider-costs__steps");
            const disclosure = document.createElement("details");
            const title = document.createElement("summary");
            title.textContent = item.attributionConflict ? "Atribución duplicada" : "Ver pasos";
            disclosure.append(title);
            for (const step of item.steps) {
                const text = document.createElement("p");
                const usageTag = step.engine === "bedrock" && step.usage
                    ? ` · ${step.usage.inputTokens ?? "?"} in / ${step.usage.outputTokens ?? "?"} out tokens`
                    : "";
                const roleTag = step.attemptRole === "fallback" ? " · Rescate" : "";
                text.textContent = providerLabel(step.provider) + " · " + serviceLabel(step.provider, step.service, step.engine, step.modelId) +
                    roleTag + usageTag +
                    " · " + statusLabel(step.status) + " · " + money(step.estimatedCostUsd) +
                    (step.issue ? " · " + issueLabel(step.issue) : "") +
                    (step.rateVersion ? " · Tarifa v" + step.rateVersion : "");
                disclosure.append(text);
            }
            cell.append(disclosure);
        }
        this.pageText.textContent = "Página " + data.page + " · " + data.total + " registros";
    };

    selectedRate = () => this.data?.rates.find(rate => rateKey(rate) === this.rateSelect.value);

    pendingReferences = () => this.data?.rates.filter(rate => !rate.current && Number.isFinite(rate.referenceUsd)) || [];

    renderRate = () => {
        const rate = this.selectedRate();
        this.rateCost.value = rate?.current?.unitCostUsd ?? "";
        this.rateActive.checked = rate?.current?.active ?? true;
        this.rateReason.value = "";
        this.rateSave.disabled = this.loading || !rate;
        this.useReference.disabled = this.loading || !Number.isFinite(rate?.referenceUsd);
        this.rateNote.textContent = rate ? (
            (rate.current ? "Tarifa v" + rate.current.version + " " + (rate.current.active ? "vigente" : "desactivada") : "Sin tarifa interna registrada") +
            ". Referencia orientativa: " + referenceMoney(rate.referenceUsd) +
            (Number.isFinite(rate.referenceMxn) ? " (≈ " + mxnMoney(rate.referenceMxn) + ")." : ".") +
            " Guardar una versión sólo aplica a operaciones posteriores; confirma el valor según contrato."
        ) : "";
    };

    editRate = (rate, prefill) => {
        if (this.loading || this.user.role !== "admin" || !this.data) return;
        this.rateSelect.value = rateKey(rate);
        this.renderRate();
        this.rateForm.scrollIntoView({ block: "start", behavior: "auto" });
        if (prefill) this.prefillReference();
        else this.rateCost.focus({ preventScroll: true });
    };

    prefillReference = () => {
        const rate = this.selectedRate();
        if (this.loading || this.user.role !== "admin" || !Number.isFinite(rate?.referenceUsd)) return;
        this.rateCost.value = rate.referenceUsd.toFixed(6);
        this.rateActive.checked = true;
        this.rateNote.textContent = "Referencia orientativa cargada en el formulario. Revisa el importe, indica el motivo y guarda explícitamente; aún no se registró ninguna tarifa.";
        this.rateReason.focus({ preventScroll: true });
    };

    isCurrentCommerce = () => this.data && this.readFilters().clientId === this.data.clientId;

    saveRate = async () => {
        const rate = this.selectedRate();
        if (this.user.role !== "admin" || this.loading || !rate) return;
        if (!this.isCurrentCommerce()) {
            this.rateNote.textContent = "El comercio cambió en los filtros. Consulta nuevamente los costos antes de guardar.";
            return;
        }
        const amount = this.rateCost.value.trim(), reason = this.rateReason.value.trim();
        if (!/^\d+(\.\d{1,6})?$/.test(amount) || reason.length < 10 || reason.length > 500) {
            this.rateNote.textContent = "Indica costo USD (hasta seis decimales) y un motivo de 10 a 500 caracteres.";
            return;
        }
        this.setLoading(true);
        try {
            await this.request("/api/billing/provider-rates", {
                method: "PUT", body: JSON.stringify({
                    clientId: this.data.clientId, provider: rate.provider, service: rate.service,
                    unitCostUsd: Number(amount), active: this.rateActive.checked, reason,
                    expectedVersion: rate.current?.version || 0
                })
            });
            this.setLoading(false);
            await this.load(this.page);
            if (this.data) this.rateNote.textContent += " Tarifa guardada.";
        } catch (error) {
            this.rateNote.textContent = error.message;
        } finally {
            this.setLoading(false);
        }
    };

    openReferenceConfirmation = () => {
        if (this.loading || this.user.role !== "admin" || !this.pendingReferences().length) return;
        if (!this.isCurrentCommerce()) {
            this.showReferenceStatus("El comercio cambió. Consulta nuevamente antes de registrar referencias.");
            return;
        }
        this.referenceScope.textContent = "Comercio " + this.data.clientId + " · " + this.pendingReferences().length +
            " tarifas sin registrar con referencia disponible.";
        this.referenceStatus.classList.add("hidden");
        this.referenceConfirmation.classList.remove("hidden");
        this.applyReferences.setAttribute("aria-expanded", "true");
        this.referenceReason.focus();
    };

    closeReferenceConfirmation = (restoreFocus = false) => {
        this.referenceConfirmation.classList.add("hidden");
        this.applyReferences.setAttribute("aria-expanded", "false");
        this.referenceReason.value = "";
        if (restoreFocus) this.applyReferences.focus();
    };

    showReferenceStatus = message => {
        this.referenceStatus.textContent = message;
        this.referenceStatus.classList.remove("hidden");
    };

    saveReferences = async () => {
        if (this.loading || this.user.role !== "admin" || !this.pendingReferences().length) return;
        if (!this.isCurrentCommerce()) {
            this.closeReferenceConfirmation();
            this.showReferenceStatus("El comercio cambió. Consulta nuevamente antes de registrar referencias.");
            return;
        }
        const reason = this.referenceReason.value.trim();
        if (reason.length < 10 || reason.length > 500) {
            this.showReferenceStatus("Indica un motivo del registro de 10 a 500 caracteres.");
            return;
        }
        this.setLoading(true);
        try {
            const result = await this.request("/api/billing/provider-rates/apply-references", {
                method: "POST", body: JSON.stringify({ clientId: this.data.clientId, reason })
            });
            this.setLoading(false);
            await this.load(this.page);
            const created = result.created || [], skipped = result.skipped || [], failed = result.failed || [];
            this.showReferenceStatus("Tarifas registradas: " + created.length + ". Omitidas sin cambios: " + skipped.length +
                ". Fallidas: " + failed.length + "." +
                (failed.length ? " Revisa las pendientes: " + failed.map(item => providerLabel(item.provider) + " / " + item.service).join(", ") + "." : ""));
        } catch (error) {
            this.showReferenceStatus(error.message);
        } finally {
            this.setLoading(false);
        }
    };
}
