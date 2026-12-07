import { API_URL } from "../config.js";
import { element } from "../components/element.js";

const COVERAGE_LABELS = {
    complete: "Cobertura completa",
    warning: "Con advertencias",
    incomplete: "Cobertura incompleta",
    disabled: "Deshabilitada"
};

const OBSERVED_LABELS = {
    configured_local: "Configurado local (sin prueba en vivo)",
    missing_local_config: "Falta configuración local",
    disabled: "Deshabilitado",
    not_contracted: "No contratado",
    pending_integration: "Integración pendiente"
};

const randomUuid = () => {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    return "00000000-0000-4000-8000-000000000000".replace(/0/g, () => Math.floor(Math.random() * 16).toString(16));
};

/**
 * Vista de contratación comercial de servicios individuales y sesiones compuestas por comercio.
 * Acopla toda mutación al comercio del snapshot cargado (loadedClientId) y valida incompatibilidades antes de guardar.
 */
export default class MerchantSessionsView {
    constructor({ canEdit = false, currentClient, onSaved = () => {} }) {
        this.canEdit = Boolean(canEdit);
        this.currentClient = currentClient;
        this.onSaved = onSaved;
        this.data = null;
        this.loadedClientId = "";
        this.serviceInputs = {};
        this.sessionInputs = {};
        this.identityBillingModeSelect = null;
        this.generation = 0;
    }

    render(panel) {
        this.panel = panel;
        this.status = panel.querySelector("#merchantSessionsStatus");
        this.form = panel.querySelector("#merchantSessionsForm");
        this.sessionRows = panel.querySelector("#merchantSessionsRows");
        this.serviceRows = panel.querySelector("#merchantCommercialServicesRows");
        this.validationBox = panel.querySelector("#merchantSessionsValidation");
        this.auditMeta = panel.querySelector("#merchantSessionsAuditMeta");
        this.savePanel = panel.querySelector("#merchantSessionsSavePanel");
        this.reasonInput = panel.querySelector("#merchantSessionsReason");
        this.saveButton = panel.querySelector("#merchantSessionsSave");
        if (this.savePanel) this.savePanel.hidden = !this.canEdit;
        if (this.form) {
            this.form.addEventListener("submit", event => {
                event.preventDefault();
                void this.save();
            });
        }
    }

    clear(message = "Selecciona un comercio para consultar contratación y sesiones compuestas.") {
        this.data = null;
        this.loadedClientId = "";
        this.serviceInputs = {};
        this.sessionInputs = {};
        this.identityBillingModeSelect = null;
        if (this.status) this.status.textContent = message;
        if (this.form) this.form.hidden = true;
        if (this.sessionRows) this.sessionRows.replaceChildren();
        if (this.serviceRows) this.serviceRows.replaceChildren();
        if (this.validationBox) this.validationBox.textContent = "";
        if (this.auditMeta) this.auditMeta.textContent = "";
    }

    /** Detecta cambios del selector de comercio no recargados para impedir guardar sobre otro comercio (#23). */
    onClientInputChanged() {
        if (!this.data || !this.loadedClientId) return;
        this.validateDraft();
    }

    hasUnloadedClientSelection() {
        if (!this.loadedClientId || typeof this.currentClient !== "function") return false;
        const selected = String(this.currentClient() || "").trim();
        return Boolean(selected && selected !== this.loadedClientId);
    }

    async load(clientId) {
        const clean = String(clientId || "").trim();
        if (!clean) return this.clear();
        const current = ++this.generation;
        this.clear("Consultando contratación comercial y sesiones compuestas...");
        try {
            const response = await fetch(`${API_URL}/api/merchant-products?clientId=${encodeURIComponent(clean)}`, {
                headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
                cache: "no-store",
                signal: AbortSignal.timeout(25000)
            });
            const body = await response.json();
            if (current !== this.generation) return;
            if (!response.ok || body?.success !== true) {
                throw new Error(body?.message || "No fue posible consultar la política comercial.");
            }
            const returnedClient = String(body.data?.policy?.clientId || clean).trim();
            if (returnedClient !== clean) {
                throw new Error("La respuesta recibida no coincide con el comercio consultado.");
            }
            this.data = body.data;
            this.loadedClientId = returnedClient;
            this.draw();
        } catch (error) {
            if (current === this.generation) {
                this.clear(error.message || "Error al consultar contratación y sesiones.");
            }
        }
    }

    validateDraft() {
        const errors = [];
        const services = this.readDraftServices();
        const sessions = this.readDraftSessions();
        const clientMismatch = this.hasUnloadedClientSelection();
        if (clientMismatch) {
            errors.push(`Cambiaste el comercio en el filtro sin recargar (borrador cargado: ${this.loadedClientId}). Pulsa Consultar comercio antes de guardar.`);
        }
        for (const [id, entry] of Object.entries(services)) {
            if (entry.enabled && !entry.contracted) {
                errors.push(`Servicio ${id}: no se puede habilitar sin contratarlo.`);
            }
        }
        for (const [id, entry] of Object.entries(sessions)) {
            if (entry.enabled && !entry.contracted) {
                errors.push(`Sesión ${id}: no se puede habilitar sin contratarla.`);
            }
        }
        if (sessions.account_verification?.enabled && !services.bank_validation?.enabled) {
            errors.push("Sesión de verificación de cuenta requiere habilitar Verificación bancaria.");
        }
        if (sessions.withdrawal?.enabled && (!services.bank_validation?.enabled || !services.rfc_calculation?.enabled || !services.risk_evaluation?.enabled)) {
            errors.push("Sesión de retiro requiere habilitar Verificación bancaria, Cálculo de RFC y Evaluación de riesgo.");
        }
        // Coherencia PLD vs retiro (#38): reflejar la regla del servidor antes de intentar guardar.
        const pldRiskRequired = this.data?.pldRiskEnabled === true ||
            Boolean(this.data?.sessions?.find(s => s.id === "withdrawal")?.createsPldExpedient === true &&
                this.data?.sessions?.find(s => s.id === "pld_expedient")?.enabled === true);
        if (sessions.withdrawal?.enabled && pldRiskRequired && !sessions.pld_expedient?.enabled) {
            errors.push("No se puede deshabilitar pld_expedient mientras el comercio tenga PLD activo en Reglas de riesgo para retiros.");
        }
        const identityIds = ["ine_ocr_front", "ine_ocr_back", "face_comparison", "face_liveness", "ine_nominal", "curp_renapo", "fiscal_rfc_validation"];
        if (sessions.identity_verification?.enabled && !identityIds.some(id => services[id]?.enabled)) {
            errors.push("Sesión de identidad requiere habilitar al menos un servicio individual de identidad.");
        }
        if (this.validationBox) {
            this.validationBox.textContent = errors.length
                ? "Incompatibilidades detectadas: " + errors.join(" · ")
                : "Combinación compatible. Desactivar PLD nunca desactiva servicios de identidad independientes contratados.";
        }
        if (this.saveButton) this.saveButton.disabled = !this.canEdit || errors.length > 0;
        return errors;
    }

    readDraftServices() {
        const result = {};
        for (const [id, controls] of Object.entries(this.serviceInputs)) {
            result[id] = { contracted: controls.contracted.checked, enabled: controls.enabled.checked };
        }
        return result;
    }

    readDraftSessions() {
        const result = {};
        for (const [id, controls] of Object.entries(this.sessionInputs)) {
            result[id] = { contracted: controls.contracted.checked, enabled: controls.enabled.checked };
        }
        return result;
    }

    readDraftSessionBillingModes() {
        const currentMode = this.data?.policy?.sessionBillingModes?.identity_verification || "per_service";
        const selected = this.identityBillingModeSelect ? this.identityBillingModeSelect.value : currentMode;
        return {
            identity_verification: selected === "package" ? "package" : "per_service"
        };
    }

    draw() {
        const data = this.data;
        if (!data) return;
        const policy = data.policy || {};
        this.loadedClientId = String(policy.clientId || this.loadedClientId || "").trim();
        this.serviceInputs = {};
        this.sessionInputs = {};
        this.identityBillingModeSelect = null;
        this.sessionRows.replaceChildren();
        this.serviceRows.replaceChildren();

        const currentBillingMode = policy.sessionBillingModes?.identity_verification === "package" ? "package" : "per_service";
        this.status.textContent = `Comercio ${this.loadedClientId} · Política comercial versión ${policy.version ?? 0} (${policy.explicit ? "explícita" : "compatibilidad predeterminada"}) · Cobro sesión identidad: ${currentBillingMode === "package" ? "Paquete" : "Por servicio"}.`;
        this.auditMeta.textContent = policy.changedAt
            ? `Último cambio: versión ${policy.version} · Usuario: ${policy.actor?.username || "—"} · Fecha UTC: ${new Date(policy.changedAt).toISOString()} · Motivo: ${policy.reason || "—"}`
            : "Sin modificaciones comerciales registradas todavía; se aplican valores compatibles sin activar servicios no contratados.";

        for (const sess of data.sessions || []) {
            const tr = element("tr");
            const policyEntry = policy.sessions?.[sess.id] || { contracted: Boolean(sess.contracted), enabled: Boolean(sess.enabled) };

            const contractedBox = document.createElement("input");
            contractedBox.type = "checkbox";
            contractedBox.checked = policyEntry.contracted === true;
            contractedBox.disabled = !this.canEdit;

            const enabledBox = document.createElement("input");
            enabledBox.type = "checkbox";
            enabledBox.checked = policyEntry.enabled === true;
            enabledBox.disabled = !this.canEdit || !contractedBox.checked;

            contractedBox.addEventListener("change", () => {
                if (!contractedBox.checked) enabledBox.checked = false;
                enabledBox.disabled = !this.canEdit || !contractedBox.checked;
                this.validateDraft();
            });
            enabledBox.addEventListener("change", () => this.validateDraft());
            this.sessionInputs[sess.id] = { contracted: contractedBox, enabled: enabledBox };

            const contractedCell = element("td");
            contractedCell.append(contractedBox);
            const enabledCell = element("td");
            enabledCell.append(enabledBox);

            const reqText = `Obligatorios: ${(sess.requiredServices || []).join(", ") || "ninguno"}`;
            const condText = (sess.conditionalServices || []).length ? ` · Condicionales: ${sess.conditionalServices.join(", ")}` : "";
            const warnText = (sess.warnings || []).length ? ` · Advertencias: ${sess.warnings.join(" | ")}` : "";
            const detailCell = element("td", "", `${reqText}${condText}${warnText}`);
            detailCell.append(element("p", "providers__note", `${sess.endpoint || "—"} · ${sess.createsPldExpedient ? "Crea expediente PLD" : "Independiente de PLD"}`));

            if (sess.id === "identity_verification") {
                const modeLabel = document.createElement("label");
                modeLabel.className = "providers__note";
                modeLabel.textContent = "Modalidad comercial: ";
                const modeSelect = document.createElement("select");
                modeSelect.id = "merchantIdentitySessionBillingMode";
                modeSelect.disabled = !this.canEdit;
                for (const [val, txt] of [
                    ["per_service", "Por servicio ejecutado (tarifas individuales)"],
                    ["package", "Paquete de sesión compuesta (1 venta al concluir)"]
                ]) {
                    const opt = document.createElement("option");
                    opt.value = val;
                    opt.textContent = txt;
                    modeSelect.append(opt);
                }
                modeSelect.value = currentBillingMode;
                this.identityBillingModeSelect = modeSelect;
                modeLabel.append(modeSelect);
                detailCell.append(modeLabel);
            }

            tr.append(
                element("td", "", sess.label),
                contractedCell,
                enabledCell,
                element("td", "", COVERAGE_LABELS[sess.coverageStatus] || sess.coverageStatus || "—"),
                detailCell
            );
            this.sessionRows.append(tr);
        }

        for (const svc of data.individualServices || []) {
            const tr = element("tr");
            const isCommercial = svc.kind !== "internal_capability" && svc.integrated !== false;
            const policyEntry = policy.services?.[svc.id] || { contracted: Boolean(svc.contracted), enabled: Boolean(svc.enabled) };

            const contractedCell = element("td");
            const enabledCell = element("td");
            if (isCommercial) {
                const contractedBox = document.createElement("input");
                contractedBox.type = "checkbox";
                contractedBox.checked = policyEntry.contracted === true;
                contractedBox.disabled = !this.canEdit;

                const enabledBox = document.createElement("input");
                enabledBox.type = "checkbox";
                enabledBox.checked = policyEntry.enabled === true;
                enabledBox.disabled = !this.canEdit || !contractedBox.checked;

                contractedBox.addEventListener("change", () => {
                    if (!contractedBox.checked) enabledBox.checked = false;
                    enabledBox.disabled = !this.canEdit || !contractedBox.checked;
                    this.validateDraft();
                });
                enabledBox.addEventListener("change", () => this.validateDraft());
                this.serviceInputs[svc.id] = { contracted: contractedBox, enabled: enabledBox };
                contractedCell.append(contractedBox);
                enabledCell.append(enabledBox);
            } else {
                contractedCell.textContent = svc.kind === "internal_capability" ? "Capacidad interna" : "No integrada";
                enabledCell.textContent = svc.integrated === false ? "Pendiente" : "Interna";
            }

            tr.append(
                element("td", "", svc.label),
                contractedCell,
                enabledCell,
                element("td", "", OBSERVED_LABELS[svc.observedStatus] || svc.observedStatus || "—"),
                element("td", "", svc.notes || "—")
            );
            this.serviceRows.append(tr);
        }

        this.form.hidden = false;
        this.validateDraft();
    }

    async save() {
        if (!this.canEdit || !this.data || !this.loadedClientId) return;
        const errors = this.validateDraft();
        if (errors.length) return;
        const reason = String(this.reasonInput?.value || "").trim();
        if (reason.length < 10 || reason.length > 500) {
            this.validationBox.textContent = "Indica un motivo de 10 a 500 caracteres para auditar el cambio.";
            return;
        }
        // Siempre mutar el comercio del snapshot cargado (loadedClientId), nunca un valor editable sin consultar (#23).
        const targetClientId = this.loadedClientId;
        const saveGen = ++this.generation;
        this.saveButton.disabled = true;
        this.status.textContent = `Guardando contratación comercial y sesiones para ${targetClientId}...`;
        try {
            const response = await fetch(`${API_URL}/api/merchant-products?clientId=${encodeURIComponent(targetClientId)}`, {
                method: "PUT",
                headers: {
                    Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    clientId: targetClientId,
                    expectedVersion: this.data.policy?.version ?? 0,
                    changeId: randomUuid(),
                    reason,
                    services: this.readDraftServices(),
                    sessions: this.readDraftSessions(),
                    sessionBillingModes: this.readDraftSessionBillingModes()
                }),
                signal: AbortSignal.timeout(25000)
            });
            const body = await response.json();
            if (saveGen !== this.generation) return;
            if (!response.ok || body?.success !== true) {
                throw new Error(body?.message || "No fue posible guardar la política comercial.");
            }
            this.data = body.data;
            this.loadedClientId = String(body.data?.policy?.clientId || targetClientId).trim();
            if (this.reasonInput) this.reasonInput.value = "";
            this.draw();
            this.status.textContent = `Política comercial guardada para ${this.loadedClientId} (versión ${this.data.policy?.version ?? 0}).`;
            this.onSaved();
        } catch (error) {
            if (saveGen === this.generation) {
                this.status.textContent = error.message || "Error al guardar contratación.";
                this.validateDraft();
            }
        }
    }
}
