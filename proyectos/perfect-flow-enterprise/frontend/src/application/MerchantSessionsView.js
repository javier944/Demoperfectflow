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

const SERVICE_LABELS = {
    rfc_calculation: "Cálculo de RFC",
    fiscal_rfc_validation: "Consulta fiscal SAT",
    bank_validation: "Validación bancaria automática",
    bank_validation_manual: "Validación bancaria manual",
    ine_ocr_front: "OCR frontal INE",
    ine_ocr_back: "OCR reverso INE",
    ine_document_math: "Validación matemática INE (CURP/MRZ)",
    name_matching: "Match de nombres (v3.1)",
    face_comparison: "Comparación facial 1:1",
    face_liveness: "Prueba de vida en vivo",
    ine_nominal: "Lista Nominal INE",
    curp_renapo: "CURP RENAPO",
    risk_evaluation: "Evaluación de riesgo",
    withdrawal_management: "Gestión de retiro",
    evidence_storage: "Custodia cifrada",
    pld_expedient: "Expediente PLD"
};

const CATEGORY_BADGES = {
    core_validation: { label: "Núcleo obligatorio · Motor interno $0", kind: "mandatory" },
    identity: { label: "Identidad / Biometría", kind: "info" },
    fiscal: { label: "Fiscal / SAT", kind: "info" },
    bank: { label: "Bancario asíncrono / manual", kind: "bank" },
    risk: { label: "Riesgo · Motor interno $0", kind: "info" },
    withdrawal: { label: "Retiro · Motor interno $0", kind: "info" },
    compliance: { label: "Cumplimiento", kind: "info" }
};

const SESSION_BLOCKS = [
    { id: "kyc", title: "Bloque 1 · Sesión KYC (Identidad independiente · /api/v1/kyc-sessions)" },
    { id: "kyc_pld", title: "Bloque 2 · Sesión KYC + PLD (Expediente regulatorio · /api/v1/kyc/session)" },
    { id: "additional", title: "Bloque 3 · Otros flujos operativos (Validación bancaria asíncrona y Retiro)" }
];

const DEFAULT_KYC_PRESETS = {
    kyc_basic: {
        id: "kyc_basic",
        label: "KYC Básico",
        requiredServices: ["ine_ocr_front", "ine_ocr_back", "ine_document_math", "name_matching"]
    },
    kyc_biometric: {
        id: "kyc_biometric",
        label: "KYC Biométrico",
        requiredServices: ["ine_ocr_front", "ine_ocr_back", "ine_document_math", "name_matching", "face_liveness", "face_comparison"]
    },
    kyc_official: {
        id: "kyc_official",
        label: "KYC Oficial",
        requiredServices: ["ine_ocr_front", "ine_ocr_back", "ine_document_math", "name_matching", "face_liveness", "face_comparison", "ine_nominal", "curp_renapo"]
    }
};

const KYC_STEP_META = [
    { id: "name_matching", label: "Match de nombres (v3.1)", mandatory: true, hint: "Obligatorio en toda sesión KYC." },
    { id: "ine_document_math", label: "Validación matemática INE (CURP / MRZ)", mandatoryWithOcr: true, hint: "Obligatorio cuando KYC incluye OCR." },
    { id: "ine_ocr_front", label: "Captura + OCR frente INE", hint: "Lectura de datos y foto del frente." },
    { id: "ine_ocr_back", label: "Captura + OCR reverso INE", hint: "Lectura MRZ, CIC e identificador ciudadano." },
    { id: "face_liveness", label: "Prueba de vida en vivo", hint: "Motor interno ONNX o Amazon AWS." },
    { id: "face_comparison", label: "Comparación facial 1:1", hint: "Requiere OCR frontal + Prueba de vida." },
    { id: "ine_nominal", label: "Lista Nominal INE (oficial)", hint: "Consulta vigencia oficial ante el INE." },
    { id: "curp_renapo", label: "CURP RENAPO (oficial)", hint: "Consulta oficial ante RENAPO." },
    { id: "fiscal_rfc_validation", label: "Consulta fiscal SAT", hint: "Validación oficial del RFC ante el SAT." }
];

const randomUuid = () => {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    return "00000000-0000-4000-8000-000000000000".replace(/0/g, () => Math.floor(Math.random() * 16).toString(16));
};

const labelOf = id => SERVICE_LABELS[id] || id;

/**
 * Vista de contratación comercial de servicios individuales y sesiones (KYC, KYC + PLD y Adicionales).
 * Acopla toda mutación al comercio del snapshot cargado (loadedClientId) y valida dependencias obligatorias antes de guardar.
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
        this.kycStepInputs = {};
        this.kycPresetButtons = {};
        this.activeKycPreset = "custom";
        this.identityBillingModeSelect = null;
        this.generation = 0;
    }

    render(panel) {
        this.panel = panel;
        this.status = panel.querySelector("#merchantSessionsStatus");
        this.form = panel.querySelector("#merchantSessionsForm");
        this.kycComposer = panel.querySelector("#merchantKycComposer");
        this.kycPresetsHost = panel.querySelector("#merchantKycPresets");
        this.kycStepsGrid = panel.querySelector("#merchantKycStepsGrid");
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
        this.kycStepInputs = {};
        this.kycPresetButtons = {};
        this.activeKycPreset = "custom";
        this.identityBillingModeSelect = null;
        if (this.status) this.status.textContent = message;
        if (this.form) this.form.hidden = true;
        if (this.kycComposer) this.kycComposer.hidden = true;
        if (this.kycPresetsHost) this.kycPresetsHost.replaceChildren();
        if (this.kycStepsGrid) this.kycStepsGrid.replaceChildren();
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
        this.clear("Consultando contratación comercial y sesiones...");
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

    setServiceEnabled(id, enabled) {
        const ctrl = this.serviceInputs[id];
        if (!ctrl) return;
        if (enabled) {
            ctrl.contracted.checked = true;
            ctrl.enabled.disabled = !this.canEdit;
            ctrl.enabled.checked = true;
        } else {
            ctrl.enabled.checked = false;
        }
    }

    applyKycPreset(presetId) {
        const presets = this.data?.sessions?.find(s => s.id === "identity_verification")?.presets || DEFAULT_KYC_PRESETS;
        const preset = presets[presetId];
        if (!preset || !this.canEdit) return;
        const selectedSet = new Set(preset.requiredServices || []);
        const kycSession = this.sessionInputs.identity_verification;
        if (kycSession) {
            kycSession.contracted.checked = true;
            kycSession.enabled.disabled = !this.canEdit;
            kycSession.enabled.checked = true;
        }
        for (const [stepId, checkbox] of Object.entries(this.kycStepInputs)) {
            const active = selectedSet.has(stepId);
            checkbox.checked = active;
            if (active) this.setServiceEnabled(stepId, true);
        }
        this.activeKycPreset = presetId;
        this.syncKycComposerVisuals();
        this.validateDraft();
    }

    syncKycComposerVisuals() {
        const selected = this.readDraftKycServices();
        const kycEnabled = this.sessionInputs.identity_verification?.enabled?.checked === true;
        const hasOcr = selected.includes("ine_ocr_front") || selected.includes("ine_ocr_back");
        if (kycEnabled && this.kycStepInputs.name_matching) {
            this.kycStepInputs.name_matching.checked = true;
            this.kycStepInputs.name_matching.disabled = true;
        } else if (this.kycStepInputs.name_matching) {
            this.kycStepInputs.name_matching.disabled = !this.canEdit;
        }
        if (kycEnabled && hasOcr && this.kycStepInputs.ine_document_math) {
            this.kycStepInputs.ine_document_math.checked = true;
            this.kycStepInputs.ine_document_math.disabled = true;
        } else if (this.kycStepInputs.ine_document_math) {
            this.kycStepInputs.ine_document_math.disabled = !this.canEdit;
        }

        const presets = this.data?.sessions?.find(s => s.id === "identity_verification")?.presets || DEFAULT_KYC_PRESETS;
        const currentSet = new Set(this.readDraftKycServices());
        let matched = "custom";
        for (const preset of Object.values(presets)) {
            if (preset.requiredServices.length === currentSet.size && preset.requiredServices.every(id => currentSet.has(id))) {
                matched = preset.id;
                break;
            }
        }
        this.activeKycPreset = matched;
        for (const [pid, btn] of Object.entries(this.kycPresetButtons)) {
            if (btn.dataset) btn.dataset.active = pid === matched ? "true" : "false";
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
                errors.push(`Servicio ${labelOf(id)}: no se puede habilitar sin contratarlo.`);
            }
        }
        for (const [id, entry] of Object.entries(sessions)) {
            if (entry.enabled && !entry.contracted) {
                errors.push(`Sesión ${id}: no se puede habilitar sin contratarla.`);
            }
        }
        const hasAnyBank = services.bank_validation?.enabled === true || services.bank_validation_manual?.enabled === true;
        if (sessions.account_verification?.enabled && !hasAnyBank) {
            errors.push("Verificación bancaria requiere habilitar validación bancaria automática o manual.");
        }
        if (sessions.account_verification?.enabled && Object.hasOwn(services, "name_matching") && !services.name_matching.enabled) {
            errors.push("Verificación bancaria requiere habilitar el servicio obligatorio Match de nombres.");
        }
        if (sessions.withdrawal?.enabled && (!hasAnyBank || !services.rfc_calculation?.enabled || !services.risk_evaluation?.enabled)) {
            errors.push("Sesión de retiro requiere habilitar validación bancaria (automática o manual), Cálculo de RFC y Evaluación de riesgo.");
        }
        if (sessions.withdrawal?.enabled && Object.hasOwn(services, "name_matching") && !services.name_matching.enabled) {
            errors.push("Sesión de retiro requiere habilitar el servicio obligatorio Match de nombres.");
        }
        if (sessions.withdrawal?.enabled && Object.hasOwn(services, "withdrawal_management") && !services.withdrawal_management.enabled) {
            errors.push("Sesión de retiro requiere habilitar el servicio obligatorio Gestión de retiro.");
        }
        // Coherencia PLD vs retiro (#38): reflejar la regla del servidor antes de intentar guardar.
        const pldRiskRequired = this.data?.pldRiskEnabled === true ||
            Boolean(this.data?.sessions?.find(s => s.id === "withdrawal")?.createsPldExpedient === true &&
                this.data?.sessions?.find(s => s.id === "pld_expedient")?.enabled === true);
        if (sessions.withdrawal?.enabled && pldRiskRequired && !sessions.pld_expedient?.enabled) {
            errors.push("No se puede deshabilitar pld_expedient mientras el comercio tenga PLD activo en Reglas de riesgo para retiros.");
        }
        if (sessions.pld_expedient?.enabled && Object.hasOwn(services, "name_matching") && !services.name_matching.enabled) {
            errors.push("Sesión KYC + PLD requiere mantener habilitado el servicio obligatorio Match de nombres.");
        }
        if (sessions.pld_expedient?.enabled && Object.hasOwn(services, "ine_document_math") && !services.ine_document_math.enabled) {
            errors.push("Sesión KYC + PLD requiere mantener habilitada la Validación matemática INE (CURP/MRZ).");
        }
        const identityIds = ["ine_ocr_front", "ine_ocr_back", "face_comparison", "face_liveness", "ine_nominal", "curp_renapo", "fiscal_rfc_validation"];
        if (sessions.identity_verification?.enabled && !identityIds.some(id => services[id]?.enabled)) {
            errors.push("Sesión KYC requiere habilitar al menos un servicio individual de identidad.");
        }
        if (sessions.identity_verification?.enabled && Object.keys(this.kycStepInputs).length > 0) {
            const kycSteps = this.readDraftKycServices();
            if (!kycSteps.length) {
                errors.push("Selecciona al menos un paso en el Constructor de Sesión KYC.");
            }
            if (Object.hasOwn(services, "name_matching") && (!services.name_matching.enabled || !kycSteps.includes("name_matching"))) {
                errors.push("Match de nombres es obligatorio dentro de la Sesión KYC.");
            }
            const hasOcr = kycSteps.includes("ine_ocr_front") || kycSteps.includes("ine_ocr_back");
            if (hasOcr && Object.hasOwn(services, "ine_document_math") && (!services.ine_document_math.enabled || !kycSteps.includes("ine_document_math"))) {
                errors.push("Validación matemática INE (CURP/MRZ) es obligatoria cuando la Sesión KYC incluye OCR.");
            }
            if (kycSteps.includes("face_comparison") && (!kycSteps.includes("ine_ocr_front") || !kycSteps.includes("face_liveness"))) {
                errors.push("Comparación facial dentro de KYC requiere incluir OCR frontal del INE y Prueba de vida.");
            }
            for (const stepId of kycSteps) {
                if (Object.hasOwn(services, stepId) && !services[stepId].enabled) {
                    errors.push(`El paso KYC "${labelOf(stepId)}" debe estar contratado y habilitado en Servicios adicionales.`);
                }
            }
        }
        if (this.validationBox) {
            this.validationBox.textContent = errors.length
                ? "Incompatibilidades detectadas: " + errors.join(" · ")
                : "Combinación compatible. Los servicios obligatorios están cubiertos y desactivar PLD no desactiva tu Sesión KYC.";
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

    readDraftKycServices() {
        return Object.entries(this.kycStepInputs)
            .filter(([, box]) => box.checked)
            .map(([id]) => id);
    }

    readDraftSessionCompositions() {
        if (!Object.keys(this.kycStepInputs).length) return undefined;
        return {
            identity_verification: {
                preset: this.activeKycPreset || "custom",
                requiredServices: this.readDraftKycServices()
            }
        };
    }

    drawKycComposer(data, policy) {
        if (!this.kycComposer || !this.kycPresetsHost || !this.kycStepsGrid) return;
        const kycSession = (data.sessions || []).find(s => s.id === "identity_verification");
        const availableIds = new Set((data.individualServices || []).map(s => s.id));
        const composableAvailable = KYC_STEP_META.filter(step => availableIds.has(step.id));
        if (!kycSession || composableAvailable.length === 0) {
            this.kycComposer.hidden = true;
            return;
        }

        this.kycPresetsHost.replaceChildren();
        this.kycStepsGrid.replaceChildren();
        this.kycStepInputs = {};
        this.kycPresetButtons = {};

        const presets = kycSession.presets || DEFAULT_KYC_PRESETS;
        for (const preset of Object.values(presets)) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "button button--secondary providers__preset-btn";
            btn.textContent = preset.label;
            btn.disabled = !this.canEdit;
            btn.addEventListener("click", () => this.applyKycPreset(preset.id));
            this.kycPresetButtons[preset.id] = btn;
            this.kycPresetsHost.append(btn);
        }

        const storedSteps = policy.sessionCompositions?.identity_verification?.requiredServices
            || kycSession.composition?.requiredServices
            || kycSession.requiredServices
            || [];
        const selectedSet = new Set(storedSteps);

        for (const step of composableAvailable) {
            const card = element("label", "providers__kyc-step");
            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.checked = selectedSet.has(step.id);
            checkbox.disabled = !this.canEdit;
            checkbox.addEventListener("change", () => {
                if (checkbox.checked) {
                    this.setServiceEnabled(step.id, true);
                    if (step.id === "ine_ocr_front" || step.id === "ine_ocr_back") {
                        this.setServiceEnabled("ine_document_math", true);
                        if (this.kycStepInputs.ine_document_math) this.kycStepInputs.ine_document_math.checked = true;
                    }
                    if (step.id === "face_comparison") {
                        this.setServiceEnabled("ine_ocr_front", true);
                        this.setServiceEnabled("face_liveness", true);
                        this.setServiceEnabled("ine_document_math", true);
                        if (this.kycStepInputs.ine_ocr_front) this.kycStepInputs.ine_ocr_front.checked = true;
                        if (this.kycStepInputs.face_liveness) this.kycStepInputs.face_liveness.checked = true;
                        if (this.kycStepInputs.ine_document_math) this.kycStepInputs.ine_document_math.checked = true;
                    }
                    this.setServiceEnabled("name_matching", true);
                    if (this.kycStepInputs.name_matching) this.kycStepInputs.name_matching.checked = true;
                }
                this.syncKycComposerVisuals();
                this.validateDraft();
            });
            this.kycStepInputs[step.id] = checkbox;

            const body = element("span", "providers__kyc-step-body");
            const titleRow = element("span", "providers__kyc-step-title");
            titleRow.append(element("strong", "", step.label));
            const tag = element(
                "span",
                "providers__pill " + (step.mandatory || step.mandatoryWithOcr ? "providers__pill--mandatory" : "providers__pill--optional"),
                step.mandatory ? "Obligatorio" : (step.mandatoryWithOcr ? "Obligatorio con OCR" : "Opcional")
            );
            titleRow.append(tag);
            body.append(titleRow, element("small", "providers__note", step.hint));
            card.append(checkbox, body);
            this.kycStepsGrid.append(card);
        }

        this.kycComposer.hidden = false;
        this.syncKycComposerVisuals();
    }

    draw() {
        const data = this.data;
        if (!data) return;
        const policy = data.policy || {};
        this.loadedClientId = String(policy.clientId || this.loadedClientId || "").trim();
        this.serviceInputs = {};
        this.sessionInputs = {};
        this.kycStepInputs = {};
        this.kycPresetButtons = {};
        this.identityBillingModeSelect = null;
        this.sessionRows.replaceChildren();
        this.serviceRows.replaceChildren();

        const currentBillingMode = policy.sessionBillingModes?.identity_verification === "package" ? "package" : "per_service";
        this.status.textContent = `Comercio ${this.loadedClientId} · Política comercial versión ${policy.version ?? 0} (${policy.explicit ? "explícita" : "compatibilidad predeterminada"}) · Cobro Sesión KYC: ${currentBillingMode === "package" ? "Paquete único" : "Por servicio"}.`;
        this.auditMeta.textContent = policy.changedAt
            ? `Último cambio: versión ${policy.version} · Usuario: ${policy.actor?.username || "—"} · Fecha UTC: ${new Date(policy.changedAt).toISOString()} · Motivo: ${policy.reason || "—"}`
            : "Sin modificaciones comerciales registradas todavía; se aplican valores compatibles sin activar servicios no contratados.";

        const sessionsList = data.sessions || [];
        const hasBlocks = sessionsList.some(s => Boolean(s.block));
        const renderSessionRow = sess => {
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
                this.syncKycComposerVisuals();
                this.validateDraft();
            });
            enabledBox.addEventListener("change", () => {
                if (enabledBox.checked && sess.id === "identity_verification") {
                    this.setServiceEnabled("name_matching", true);
                }
                if (enabledBox.checked && (sess.id === "account_verification" || sess.id === "withdrawal")) {
                    this.setServiceEnabled("name_matching", true);
                }
                this.syncKycComposerVisuals();
                this.validateDraft();
            });
            this.sessionInputs[sess.id] = { contracted: contractedBox, enabled: enabledBox };

            const contractedCell = element("td");
            contractedCell.append(contractedBox);
            const enabledCell = element("td");
            enabledCell.append(enabledBox);

            const nameCell = element("td");
            nameCell.append(element("strong", "", sess.label));
            if (sess.executionModelLabel) {
                const pillRow = element("div", "providers__pill-row");
                pillRow.append(element("span", "providers__pill providers__pill--mode", sess.executionModelLabel));
                nameCell.append(pillRow);
            }

            const reqLabels = (sess.requiredServices || []).map(labelOf);
            const condLabels = (sess.conditionalServices || []).map(labelOf);
            const reqText = `Incluidos: ${reqLabels.join(", ") || "ninguno"}`;
            const condText = condLabels.length ? ` · Opcionales: ${condLabels.join(", ")}` : "";
            const warnText = (sess.warnings || []).length ? ` · Advertencias: ${sess.warnings.join(" | ")}` : "";
            const detailCell = element("td", "", `${reqText}${condText}${warnText}`);
            const endpointSummary = sess.aliasEndpoint
                ? `${sess.aliasEndpoint} (y ${sess.endpoint})`
                : (sess.endpoint || "—");
            detailCell.append(element("p", "providers__note", `${endpointSummary} · ${sess.createsPldExpedient ? "Crea expediente PLD" : "Independiente de PLD"}`));
            if (sess.notes) {
                detailCell.append(element("p", "providers__note", sess.notes));
            }

            if (sess.id === "identity_verification") {
                const modeLabel = document.createElement("label");
                modeLabel.className = "providers__note";
                modeLabel.textContent = "Modalidad comercial KYC: ";
                const modeSelect = document.createElement("select");
                modeSelect.id = "merchantIdentitySessionBillingMode";
                modeSelect.disabled = !this.canEdit;
                for (const [val, txt] of [
                    ["per_service", "Por servicio ejecutado (tarifas individuales)"],
                    ["package", "Paquete único KYC (1 evento identity_verification_session)"]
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
                nameCell,
                contractedCell,
                enabledCell,
                element("td", "", COVERAGE_LABELS[sess.coverageStatus] || sess.coverageStatus || "—"),
                detailCell
            );
            this.sessionRows.append(tr);
        };

        if (hasBlocks) {
            for (const block of SESSION_BLOCKS) {
                const items = sessionsList.filter(s => s.block === block.id);
                if (!items.length) continue;
                const groupRow = element("tr", "providers__group-row");
                const groupCell = element("td", "providers__group-cell", block.title);
                groupCell.colSpan = 5;
                groupRow.append(groupCell);
                this.sessionRows.append(groupRow);
                for (const sess of items) renderSessionRow(sess);
            }
            for (const sess of sessionsList.filter(s => !SESSION_BLOCKS.some(b => b.id === s.block))) {
                renderSessionRow(sess);
            }
        } else {
            for (const sess of sessionsList) renderSessionRow(sess);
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

            const nameCell = element("td");
            nameCell.append(element("strong", "", svc.label));
            const cat = CATEGORY_BADGES[svc.category];
            if (cat) {
                const row = element("div", "providers__pill-row");
                row.append(element("span", "providers__pill providers__pill--" + cat.kind, cat.label));
                nameCell.append(row);
            }

            const detailCell = element("td", "", svc.notes || "—");
            if (Array.isArray(svc.mandatoryInSessions) && svc.mandatoryInSessions.length) {
                const sessNames = svc.mandatoryInSessions.map(id => ({
                    identity_verification: "Sesión KYC",
                    account_verification: "Verificación bancaria",
                    pld_expedient: "KYC + PLD",
                    withdrawal: "Retiro"
                }[id] || id));
                detailCell.append(element("p", "providers__note", "Obligatorio en: " + sessNames.join(", ") + "."));
            }

            tr.append(
                nameCell,
                contractedCell,
                enabledCell,
                element("td", "", OBSERVED_LABELS[svc.observedStatus] || svc.observedStatus || "—"),
                detailCell
            );
            this.serviceRows.append(tr);
        }

        this.drawKycComposer(data, policy);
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
            const sessionCompositions = this.readDraftSessionCompositions();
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
                    sessionBillingModes: this.readDraftSessionBillingModes(),
                    ...(sessionCompositions ? { sessionCompositions } : {})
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
