import { API_URL } from "../config.js";

const services = [
    ["ine_ocr_front", "OCR frontal del INE"],
    ["ine_ocr_back", "OCR reverso del INE"],
    ["face_comparison", "Comparación facial"],
    ["face_liveness", "Prueba de vida"],
    ["ine_nominal", "INE Lista Nominal"],
    ["curp_renapo", "CURP RENAPO"],
    ["fiscal_rfc_validation", "Consulta de datos fiscales SAT"]
];
const providerLabel = provider => ({
    perfect_flow_ocr: "OCR interno Perfect Flow",
    aws: "Amazon AWS",
    verificamex: "Verificamex"
})[provider] || "Sin respaldo";

export default class IndependentIdentityServicesView {
    constructor({ canEdit, currentClient, onSaved }) {
        this.canEdit = canEdit;
        this.currentClient = currentClient;
        this.onSaved = onSaved;
        this.generation = 0;
        this.saving = false;
    }

    render(container) {
        this.container = container;
        this.form = container.querySelector("#independentServicesForm");
        this.body = container.querySelector("#independentServicesRows");
        this.status = container.querySelector("#independentServicesStatus");
        this.savePanel = container.querySelector("#independentServicesSavePanel");
        this.reason = container.querySelector("#independentServicesReason");
        this.saveButton = container.querySelector("#independentServicesSave");
        this.savePanel.hidden = !this.canEdit;
        this.form.addEventListener("submit", event => {
            event.preventDefault();
            void this.save();
        });
        this.clear();
    }

    clear() {
        this.generation++;
        this.data = null;
        this.clientId = null;
        this.pendingChange = null;
        this.body.replaceChildren();
        this.form.hidden = true;
        this.reason.value = "";
        this.status.textContent = "Consulta el comercio para conocer sus servicios independientes.";
    }

    async request(clientId, method = "GET", body) {
        const response = await fetch(API_URL + "/api/identity-services?clientId=" + encodeURIComponent(clientId), {
            method,
            headers: {
                Authorization: "Bearer " + (sessionStorage.getItem("backoffice_token") || ""),
                ...(method === "PUT" ? { "Content-Type": "application/json" } : {})
            },
            ...(method === "PUT" ? { body: JSON.stringify(body) } : {}),
            signal: AbortSignal.timeout(20000)
        });
        const result = await response.json();
        if (!response.ok || result.success !== true) throw new Error(result.message || "No fue posible consultar los servicios.");
        return result.data;
    }

    async load(clientId) {
        this.clear();
        if (!clientId) return;
        const generation = this.generation;
        this.status.textContent = "Consultando servicios independientes…";
        try {
            const data = await this.request(clientId);
            if (generation !== this.generation || clientId !== this.currentClient()) return false;
            if (!data?.policy?.services || data.policy.clientId !== clientId || !data.supported || !data.configured) throw new Error("Respuesta de configuración incompleta.");
            this.clientId = clientId;
            this.data = data;
            this.renderRows();
            this.form.hidden = false;
            this.status.textContent = "Comercio " + clientId + " · Versión " + data.policy.version + (this.canEdit ? "" : " · Solo lectura");
            return true;
        } catch (error) {
            if (generation === this.generation && clientId === this.currentClient()) this.status.textContent = error.message;
            return false;
        }
    }

    cell(row, text) {
        const cell = document.createElement("td");
        if (text !== undefined) cell.textContent = text;
        row.append(cell);
        return cell;
    }

    options(select, values, chosen, includeEmpty = false) {
        select.replaceChildren();
        if (includeEmpty) {
            const none = document.createElement("option");
            none.value = "";
            none.textContent = "Sin respaldo";
            select.append(none);
        }
        for (const provider of values) {
            const option = document.createElement("option");
            option.value = provider;
            option.textContent = providerLabel(provider);
            select.append(option);
        }
        if ([...select.options].some(option => option.value === chosen)) select.value = chosen;
    }

    renderRows() {
        this.body.replaceChildren();
        this.rows = [];
        for (const [id, label] of services) {
            const supported = Array.isArray(this.data.supported[id]) ? this.data.supported[id] : [];
            const configured = this.data.configured[id] || {};
            const previous = this.data.policy.services[id] || {};
            const row = document.createElement("tr");
            const name = this.cell(row, label);
            name.className = "providers__independent-name";
            const enabled = document.createElement("input");
            enabled.type = "checkbox";
            enabled.checked = previous.enabled === true;
            enabled.setAttribute("aria-label", "Habilitar " + label);
            const switchLabel = document.createElement("label");
            switchLabel.className = "providers__switch";
            const enabledText = document.createElement("span");
            enabledText.textContent = enabled.checked ? "Sí" : "No";
            switchLabel.append(enabled, enabledText);
            this.cell(row).append(switchLabel);
            const primary = document.createElement("select");
            primary.className = "filter__input";
            primary.setAttribute("aria-label", "Proveedor principal de " + label);
            this.options(primary, supported, previous.primaryProvider);
            this.cell(row).append(primary);
            const fallback = document.createElement("select");
            fallback.className = "filter__input";
            fallback.setAttribute("aria-label", "Respaldo de " + label);
            this.options(fallback, supported.filter(value => value !== primary.value), previous.fallbackProvider || "", true);
            this.cell(row).append(fallback);
            const timeout = document.createElement("input");
            timeout.type = "number";
            timeout.min = "5";
            timeout.max = "60";
            timeout.step = "1";
            timeout.value = previous.timeoutSeconds ?? 20;
            timeout.className = "filter__input providers__independent-timeout";
            timeout.setAttribute("aria-label", "Espera de " + label);
            this.cell(row).append(timeout);
            const state = this.cell(row);
            const badge = document.createElement("strong");
            badge.className = "providers__badge";
            const note = document.createElement("p");
            note.className = "providers__note";
            state.append(badge, note);
            const update = () => {
                enabledText.textContent = enabled.checked ? "Sí" : "No";
                const primaryReady = configured[primary.value] === true;
                const fallbackReady = !fallback.value || configured[fallback.value] === true;
                if (!enabled.checked) {
                    badge.textContent = "Desactivado";
                    badge.className = "providers__badge";
                    note.textContent = "No se ofrecerá como servicio independiente.";
                } else if (!primaryReady || !fallbackReady) {
                    badge.textContent = "Configuración pendiente";
                    badge.className = "providers__badge providers__badge--accent";
                    note.textContent = "El proveedor seleccionado no tiene configuración local válida.";
                } else {
                    badge.textContent = "Configurado";
                    badge.className = "providers__badge";
                    note.textContent = fallback.value ? "Respaldo solo si se confirma que no hubo envío. No es una prueba de conectividad." : "Sin respaldo automático; configuración local.";
                }
                enabled.disabled = !this.canEdit || !supported.length;
                primary.disabled = !this.canEdit || !enabled.checked;
                fallback.disabled = !this.canEdit || !enabled.checked || supported.length < 2;
                timeout.disabled = !this.canEdit || !enabled.checked;
            };
            enabled.addEventListener("change", update);
            primary.addEventListener("change", () => {
                this.options(fallback, supported.filter(value => value !== primary.value), "", true);
                update();
            });
            fallback.addEventListener("change", update);
            update();
            [...row.children].forEach((cell, index) => cell.dataset.label = ["Servicio", "Habilitado", "Principal", "Respaldo", "Espera (s)", "Disponibilidad"][index]);
            this.rows.push({ id, label, enabled, primary, fallback, timeout, configured, supported });
            this.body.append(row);
        }
    }

    readServices() {
        return Object.fromEntries(this.rows.map(row => [row.id, {
            enabled: row.enabled.checked,
            primaryProvider: row.primary.value || null,
            fallbackProvider: row.fallback.value || null,
            timeoutSeconds: Number(row.timeout.value)
        }]));
    }

    async save() {
        if (!this.canEdit || this.saving || !this.data || this.clientId !== this.currentClient()) return;
        const reason = this.reason.value.trim();
        if (reason.length < 10 || reason.length > 500) {
            this.status.textContent = "Indica un motivo entre 10 y 500 caracteres.";
            return;
        }
        const selected = this.readServices();
        for (const row of this.rows) {
            const value = selected[row.id];
            if (value.enabled && (!row.supported.includes(value.primaryProvider) || row.configured[value.primaryProvider] !== true ||
                (value.fallbackProvider && (value.fallbackProvider === value.primaryProvider || row.configured[value.fallbackProvider] !== true)))) {
                this.status.textContent = "Comprueba los proveedores de " + row.label + ".";
                return;
            }
            if (!Number.isInteger(value.timeoutSeconds) || value.timeoutSeconds < 5 || value.timeoutSeconds > 60) {
                this.status.textContent = "La espera debe ser entre 5 y 60 segundos.";
                return;
            }
        }
        const clientId = this.clientId;
        const generation = this.generation;
        const value = { clientId, expectedVersion: this.data.policy.version, services: selected, reason };
        const fingerprint = JSON.stringify(value);
        if (this.pendingChange?.fingerprint !== fingerprint) this.pendingChange = { fingerprint, changeId: crypto.randomUUID() };
        this.saving = true;
        this.saveButton.disabled = true;
        this.status.textContent = "Guardando servicios independientes…";
        try {
            const saved = await this.request(clientId, "PUT", { ...value, changeId: this.pendingChange.changeId });
            if (generation !== this.generation || clientId !== this.currentClient()) return;
            if (await this.load(clientId)) {
                if (clientId === this.currentClient()) this.status.textContent = "Configuración guardada · Versión " + saved.policy.version + ".";
                await this.onSaved?.();
            }
        } catch (error) {
            if (generation === this.generation && clientId === this.currentClient()) this.status.textContent = error.message;
        } finally {
            this.saving = false;
            this.saveButton.disabled = false;
        }
    }
}
