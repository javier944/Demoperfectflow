import { API_URL } from "../config.js";
import { element } from "../components/element.js";
import { Inputs } from "../components/Inputs.js";
import { Headers } from "../components/Headers.js";
import { mexicoDates } from "../utils/MexicoDateFormatter.js";
import "../styles/provider-costs.css";

const money = value => typeof value === "number" && Number.isFinite(value)
    ? new Intl.NumberFormat("es-MX", { style: "currency", currency: "USD", maximumFractionDigits: 6, minimumFractionDigits: 2 }).format(value)
    : "—";

const commercialLabels = {
    bank_account_verification: "Automática",
    manual_bank_account_verification: "Manual",
    pld_identity_verification: "Identidad PLD",
    fiscal_rfc_validation: "Consulta SAT"
};

const today = () => {
    const parts = new Intl.DateTimeFormat("es-MX", {
        timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit"
    }).formatToParts(new Date());
    const date = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return [date.year, date.month, date.day].join("-");
};

/** Los importes de proveedores son estrictamente internos y no modifican la facturación comercial. */
export default class ProviderCostsView {
    constructor({ canEdit = false, showError = () => {} } = {}) {
        this.canEdit = canEdit;
        this.showError = showError;
        this.clientId = null;
        this.generation = 0;
    }

    render(parent) {
        if (!parent) return;
        this.container = element("section", "providers__panel provider-costs");
        this.container.append(element("h3", "", "Costos internos de proveedores"));
        this.container.append(element("p", "providers__note",
            "USD por intento o consumo observado. El costo no confirma una factura ni cambia el precio de venta del comercio."));
        this.form = element("form", "provider-costs__filters");
        this.start = new Inputs({ id: "providerCostStartDate", labelTextContent: "Desde", type: "date" });
        this.end = new Inputs({ id: "providerCostEndDate", labelTextContent: "Hasta", type: "date" });
        this.start.input.value = today();
        this.end.input.value = today();
        this.start.input.required = this.end.input.required = true;
        this.start.render(this.form);
        this.end.render(this.form);
        this.reload = element("button", "button button--primary", "Consultar costos");
        this.reload.type = "submit";
        this.reload.disabled = true;
        this.form.append(this.reload);
        this.form.addEventListener("submit", event => {
            event.preventDefault();
            if (this.clientId) void this.load(this.clientId);
        });
        this.status = element("p", "providers__note", "Selecciona un comercio.");
        this.status.setAttribute("role", "status");
        this.results = element("div", "provider-costs__results");
        this.container.append(this.form, this.status, this.results);
        parent.append(this.container);
    }

    clear() {
        this.generation++;
        this.clientId = null;
        this.controller?.abort();
        if (!this.container) return;
        this.reload.disabled = true;
        this.status.textContent = "Selecciona un comercio.";
        this.results.replaceChildren();
    }

    async request(url, options, signal) {
        const response = await fetch(API_URL + url, {
            ...options,
            headers: {
                Authorization: "Bearer " + (sessionStorage.getItem("backoffice_token") || ""),
                ...(options.method === "PUT" ? { "Content-Type": "application/json" } : {})
            },
            signal
        });
        const data = await response.json();
        if (!response.ok || data.success !== true) {
            const error = new Error(data.message || "No se pudo consultar el costo.");
            error.status = response.status;
            throw error;
        }
        return data.data;
    }

    async load(clientId) {
        if (!this.container || typeof clientId !== "string" || !clientId.trim()) return this.clear();
        this.controller?.abort();
        const controller = new AbortController();
        this.controller = controller;
        const generation = ++this.generation;
        this.clientId = clientId;
        this.reload.disabled = true;
        this.results.replaceChildren();
        this.status.textContent = "Consultando costos observados…";
        const params = new URLSearchParams({
            clientId, startDate: this.start.input.value, endDate: this.end.input.value
        });
        const timer = setTimeout(() => controller.abort(), 20000);
        try {
            const data = await this.request("/api/provider-costs?" + params.toString(), { method: "GET" }, controller.signal);
            if (generation !== this.generation || clientId !== this.clientId) return;
            this.status.textContent = "Costos del comercio " + data.clientId + " · " + mexicoDates.format(data.startDate) + " a " + mexicoDates.format(data.endDate);
            this.renderRows(data.rows || []);
            for (const warning of data.warnings || []) this.results.append(element("p", "providers__note", warning));
        } catch (error) {
            if (generation !== this.generation) return;
            this.status.textContent = "No fue posible cargar los costos.";
            this.showError(error);
        } finally {
            clearTimeout(timer);
            if (generation === this.generation) this.reload.disabled = false;
        }
    }

    renderRows(rows) {
        const wrapper = element("div", "providers__table-container");
        const table = element("table", "providers__table provider-costs__table");
        const head = element("thead");
        const headings = element("tr");
        for (const label of ["Proveedor y servicio", "Consumo observado", "Tarifa vigente", "Costo estimado (subtotal)", "Venta vigente", "Margen estimado"]) {
            new Headers(label).render(headings);
        }
        head.append(headings);
        const body = element("tbody");
        for (const row of rows) {
            const tr = element("tr");
            tr.append(element("td", "", row.label));
            const counts = element("td");
            counts.append(element("strong", "", row.accepted + " aceptados / consumidos"));
            const detail = [];
            if (row.uncertain) detail.push(row.uncertain + " inciertos");
            if (row.notSent) detail.push(row.notSent + " no enviados");
            if (row.failed) detail.push(row.failed + " fallidos");
            if (row.unattributed) detail.push(row.unattributed + " sin atribución");
            if (row.unpriced) detail.push(row.unpriced + " sin tarifa al ocurrir");
            counts.append(element("p", "providers__note", detail.join(" · ") || "Sin incidencias observadas"));
            const rate = element("td");
            rate.append(element("strong", "", row.rate ? money(row.rate.unitCostUsd) : "Sin tarifa"));
            if (row.rate) rate.append(element("p", "providers__note",
                "v" + row.rate.version + " · " + mexicoDates.format(row.rate.effectiveAt)));
            if (this.canEdit && row.coverage !== "no_attribution") this.renderRateEditor(rate, row);
            const cost = element("td");
            cost.append(element("strong", "", money(row.estimatedCostUsd)));
            if (row.priced) cost.append(element("p", "providers__note",
                row.priced + " con tarifa · v" + (row.rateVersionsUsed || []).join(", v")));
            const sale = element("td");
            for (const item of row.saleRates || []) sale.append(element("p", "", (commercialLabels[item.eventType] || item.eventType) + ": " + money(item.unitPriceUsd)));
            if (!row.saleRates?.length) sale.append(element("span", "", "—"));
            const margin = element("td", "", money(row.estimatedMarginUsd));
            tr.append(counts, rate, cost, sale, margin);
            body.append(tr);
        }
        if (!rows.length) {
            const tr = element("tr");
            const message = element("td", "", "No hay consumo observado.");
            message.colSpan = 6;
            tr.append(message);
            body.append(tr);
        }
        table.append(head, body);
        wrapper.append(table);
        this.results.append(wrapper);
    }

    renderRateEditor(cell, row) {
        const form = element("form", "provider-costs__rate");
        const field = new Inputs({
            id: "providerCostUnit-" + row.provider + "-" + row.service,
            labelTextContent: "Costo USD por unidad", type: "number"
        });
        field.input.min = "0";
        field.input.max = "1000000";
        field.input.step = "0.000001";
        field.input.required = true;
        field.input.value = row.rate?.unitCostUsd ?? "";
        field.render(form);
        const save = element("button", "button button--secondary", "Guardar tarifa");
        save.type = "submit";
        form.append(save);
        const generation = this.generation;
        const clientId = this.clientId;
        form.addEventListener("submit", async event => {
            event.preventDefault();
            if (generation !== this.generation || !form.reportValidity()) return;
            save.disabled = true;
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 20000);
            try {
                await this.request("/api/provider-costs", {
                    method: "PUT",
                    body: JSON.stringify({ clientId, provider: row.provider, service: row.service,
                        unitCostUsd: Number(field.input.value), expectedVersion: row.rate?.version ?? 0 })
                }, controller.signal);
                if (generation === this.generation) await this.load(clientId);
            } catch (error) {
                if (generation !== this.generation) return;
                this.showError(error);
                save.disabled = false;
            } finally { clearTimeout(timer); }
        });
        cell.append(form);
    }
}
