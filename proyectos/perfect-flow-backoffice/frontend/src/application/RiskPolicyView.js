import { API_URL } from "../config.js";
import RiskPreviewView from "./RiskPreviewView.js";
import { element } from "../components/element.js";
import { Modal } from "../components/Modal.js";

const identityControls = [
    { id: "ine_ocr_front", label: "OCR frontal del INE", note: "Comparar los datos del documento con el perfil registrado.", requires: [] },
    { id: "ine_ocr_back", label: "OCR reverso del INE", note: "Leer identificadores del reverso.", requires: ["ine_ocr_front"] },
    { id: "face_liveness", label: "Prueba de vida", note: "Captura mediante la cámara en tiempo real.", requires: ["ine_ocr_front"] },
    { id: "face_comparison", label: "Comparación facial", note: "Relaciona el rostro vivo con la identificación.", requires: ["ine_ocr_front", "face_liveness"] },
    { id: "ine_nominal", label: "Validación oficial INE", note: "Consulta de la Lista Nominal.", requires: ["ine_ocr_front", "ine_ocr_back"] },
    { id: "curp_renapo", label: "Validación CURP RENAPO", note: "Consulta la CURP leída del documento.", requires: ["ine_ocr_front"] }
];
const identityParameters = ["withdrawalIdentityNumber", "withdrawalIdentityAccumulatedAmount", "withdrawalIdentityValidityDays"];
const identityMatchModes = [
    { id: "strict", label: "Estricto", example: "Ejemplo: una diferencia ortográfica en un apellido requiere revisión, aunque los demás datos sean compatibles." },
    { id: "balanced", label: "Equilibrado (recomendado)", example: "Ejemplo: una errata menor como ISAS / ISLAS puede resolverse con evidencia independiente. Si falta, permite aportar las comprobaciones configuradas para revisar el mismo retiro." },
    { id: "flexible", label: "Flexible", example: "Ejemplo: si faltan comprobaciones confiables para resolver una diferencia menor, solicita las validaciones adicionales disponibles y conserva la revisión hasta confirmarlas." }
];

/** Configura condición, acción y mensaje público. La API define las reglas y realiza los cálculos. */
export default class RiskPolicyView {
    constructor({
        url,
        editable = false,
        renderCustomers = null
    }) {
        this.url = url;
        this.editable = editable;
        this.renderCustomers = renderCustomers;
        this.saving = false;
        this.fields = {};
        this.fieldLabels = {};
        this.rules = {};
    }

    /** Carga la versión guardada sin activar reglas ni elegir acciones por el cliente. */
    render = async container => {
        this.panel = element("section", "risk-panel", "Consultando las reglas del comercio…");
        container.append(this.panel);
        try {
            const httpResponse1 = await fetch(API_URL + this.url, {
                method: 'GET',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer ' + (sessionStorage.getItem('backoffice_token') || '')
                },
                signal: AbortSignal.timeout(20000)
            });
            let responseData1;
            try {
                responseData1 = await httpResponse1.json();
                if (!responseData1 || typeof responseData1 !== 'object' || Array.isArray(responseData1) || httpResponse1.ok && responseData1.success !== true) {
                    throw new Error('Contrato no válido');
                }
            } catch {
                const error = new Error('El servidor devolvió una respuesta no válida. Consulta el estado de la operación antes de repetirla.');
                error.status = 502;
                error.code = 'INVALID_SERVER_RESPONSE';
                error.requestId = httpResponse1.headers.get('x-request-id') || null;
                throw error;
            }
            if (!httpResponse1.ok) {
                const error = new Error(responseData1.message || 'La solicitud no pudo completarse.');
                error.status = httpResponse1.status;
                error.code = responseData1.code;
                error.requestId = responseData1.requestId || httpResponse1.headers.get('x-request-id') || null;
                error.upstreamRequestId = responseData1.upstreamRequestId || null;
                throw error;
            }
            const response = responseData1;
            if (!this.panel.isConnected) return;
            this.record = response.data;
            this.renderForm();
        } catch (error) {
            this.panel.textContent = error.message;
        }
    };

    /** Crea un dato numérico con límites y etiqueta; conserva su valor como borrador. */
    numberField = (container, definition, settings, disabled = false) => {
        const wrapper = element("label", "risk-field");
        const caption = element("span", "", definition.label);
        const input = element("input");
        input.type = "number";
        input.min = String(definition.min);
        input.max = String(definition.max);
        input.step = String(definition.step || 1);
        input.value = String(settings[definition.key] ?? this.record.ruleDefaults?.[definition.key] ?? definition.min);
        input.required = true;
        input.disabled = disabled || !this.editable;
        wrapper.append(caption, input);
        container.append(wrapper);
        this.fields[definition.key] = input;
        this.fieldLabels[definition.key] = caption;
        return input;
    };

    /** Conserva políticas anteriores hasta que el cliente elija y guarde sus nuevas reglas. */
    renderLegacy = () => {
        const note = element("section", "risk-legacy");
        note.append(element("h4", "", "Configuración anterior por score"));
        note.append(element("p", "infoText", "Esta política conserva su funcionamiento. Preparar reglas sencillas no la cambia: el cambio se aplica únicamente al guardar."));
        note.append(element("p", "infoText", this.editable ? "Esta política usa rangos de score. Los operadores (=, ≠, >, ≥, <, ≤, BETWEEN) aparecen al pulsar «Preparar reglas sencillas»; no afectan la política actual hasta guardar." : "Esta política aún utiliza rangos de score, no comparadores por regla. El comercio puede activar esos operadores únicamente desde Backoffice."));
        let minimum = 0;
        for (const range of this.record.settings.ranges || []) {
            note.append(element("p", "", `${minimum} a ${range.maxScore}: ${this.record.actions[range.action]}`));
            minimum = range.maxScore + 1;
        }
        if (this.editable) {
            const button = element("button", "button button--secondary", "Preparar reglas sencillas");
            button.type = "button";
            button.addEventListener("click", () => {
                this.draft = JSON.parse(JSON.stringify(this.record.ruleDefaults));
                for (const field of ["pldWithdrawalNumber", "pldAccumulatedAmount"]) this.draft[field] = this.fields[field] ? Number(this.fields[field].value) : this.record.settings[field] ?? this.draft[field];
                this.draft.pldEnabled = this.pldEnabled ? this.pldEnabled.checked : this.record.settings.pldEnabled !== false;
                this.draft.pldPrivacyNoticeVersion = this.pldPrivacyNoticeVersion?.value || "";
                Object.assign(this.draft, this.readWithdrawalIdentitySettings());
                this.draft.identityMatchMode = this.identityMatchMode.value;
                for (const key of identityParameters) this.draft[key] = Number(this.fields[key].value);
                this.draft.currency = this.record.settings.currency;
                this.draft.periodDays = this.record.settings.periodDays;
                this.renderForm();
            });
            note.append(button);
        }
        this.panel.append(note);
        this.baseSettings = this.record.settings;
        const form = element("form", "risk-form risk-policy-simple");
        this.renderPldPolicy(form);
        this.renderWithdrawalIdentityPolicy(form);
        this.renderIdentityMatchPolicy(form);
        this.message = element("p", "infoText");
        this.message.setAttribute("role", "status");
        form.append(this.message);
        if (this.editable) {
            this.saveButton = element("button", "button button--primary", "Guardar parámetros de identidad");
            this.saveButton.type = "submit";
            form.append(this.saveButton);
            form.addEventListener("submit", this.save);
        }
        this.panel.append(form);
    };

    /** Presenta el catálogo único de la API con ejemplos, requisitos y efectos de cada acción. */
    renderForm = () => {
        this.preview?.invalidate();
        this.fields = {};
        this.fieldLabels = {};
        this.rules = {};
        this.panel.replaceChildren(element("h3", "", "Reglas de riesgo del comercio"));
        this.panel.append(element("p", "infoText", `Comercio ${this.record.clientId} · versión ${this.record.version} · actualizó ${this.record.updatedBy || "sin configuración guardada"}.`));
        this.panel.append(element("p", "risk-policy-summary", "Tú decides: activa una señal, indica cuándo se cumple y elige qué pasará en la sesión. Los cambios solo se aplican al guardar."));
        if (!this.draft && this.record.settings.engine !== "rules") {
            this.renderLegacy();
            return;
        }
        this.baseSettings = this.draft || this.record.settings;
        const form = element("form", "risk-form risk-policy-simple");
        this.renderPldPolicy(form);
        this.renderWithdrawalIdentityPolicy(form);
        this.renderIdentityMatchPolicy(form);
        const enabledLabel = element("label", "risk-enable", "Activar análisis de riesgo");
        this.enabled = element("input");
        this.enabled.type = "checkbox";
        this.enabled.checked = this.baseSettings.enabled;
        this.enabled.disabled = !this.editable;
        enabledLabel.prepend(this.enabled);
        form.append(enabledLabel);
        const general = element("div", "risk-rule-fields");
        this.numberField(general, {
            key: "periodDays",
            label: "Días de historial",
            min: 1,
            max: 90
        }, this.baseSettings);
        form.append(general, element("p", "infoText", "Sin monto de retiro se omiten los cálculos monetarios. KYC, bloqueos y comprobación bancaria siguen siendo obligatorios."));
        for (const definition of this.record.ruleCatalog) this.renderRule(form, definition);
        form.append(element("p", "infoText", "Si coinciden varias reglas prevalece: rechazar, revisar, avisar y continuar. El score es informativo, no una probabilidad de fraude ni saldo disponible. Las señales parecidas aportan solo el máximo de su grupo."));
        form.append(element("p", "infoText", "Cada alerta indica el depósito relacionado y si fue el primero registrado. Sin datos suficientes se informa cobertura parcial; no se inventa un historial."));
        this.message = element("p", "infoText");
        this.message.setAttribute("role", "status");
        form.append(this.message);
        if (this.editable) {
            this.saveButton = element("button", "button button--primary", "Guardar mis reglas");
            this.saveButton.type = "submit";
            form.append(this.saveButton);
            form.addEventListener("submit", this.save);
        } else form.append(element("p", "infoText", "Solo consulta. El cliente configura las acciones y condiciones en su Backoffice."));
        form.addEventListener("input", () => this.preview?.invalidate());
        this.panel.append(form);
        this.preview = new RiskPreviewView({
            url: this.url.split("?")[0] + "/preview" + (this.url.includes("?") ? "?" + this.url.split("?")[1] : ""),
            settings: this.serialize
        });
        this.preview.render(this.panel);
    };

    /** Configura el expediente por comercio, independiente del score. */
    renderPldPolicy = form => {
        const section = element("section", "risk-rule-card");
        section.append(element("h3", "", "Identificación y expediente PLD · Casino en línea"),
            element("p", "", "Estos parámetros controlan la verificación adicional en retiros de Perfect Flow. El casino debe integrar previamente el expediente cuando corresponda a la actividad vulnerable por internet; los umbrales de 325 y 645 UMA no se limitan a retiros. Desactivar esta función no elimina las obligaciones del casino."));
        section.append(element("p", "infoText", "La consulta de datos fiscales SAT se realiza sólo cuando el RFC necesita corrección. No se ejecuta por el número de retiro ni se marca el RFC declarado como verificado ante el SAT."));
        const label = element("label", "risk-enable", "Activar identificación y expediente PLD en retiros");
        this.pldEnabled = element("input");
        this.pldEnabled.type = "checkbox";
        this.pldEnabled.checked = this.baseSettings.pldEnabled !== false;
        this.pldEnabled.disabled = !this.editable;
        this.pldEnabled.hidden = true;
        const toggle = element("button", "button button--primary");
        toggle.type = "button";
        toggle.disabled = !this.editable;
        label.prepend(this.pldEnabled);
        section.append(label, toggle);
        const fields = element("div", "risk-rule-fields");
        this.numberField(fields, { key: "pldWithdrawalNumber", label: "A partir del retiro número", min: 1, max: 1000000 }, this.baseSettings);
        this.numberField(fields, { key: "pldAccumulatedAmount", label: "Monto acumulado de retiros (" + this.baseSettings.currency + ")", min: 0, max: 100000000, step: 0.01 }, this.baseSettings);
        const noticeFields = element("div", "risk-rule-fields");
        for (const [key, labelText, type, maximum] of [
            ["pldPrivacyNoticeVersion", "Versión del aviso del casino (opcional)", "text", 128]
        ]) {
            const wrapper = element("label", "", labelText);
            const input = element("input");
            input.type = type;
            input.maxLength = maximum;
            input.value = this.baseSettings[key] || "";
            input.disabled = !this.editable;
            wrapper.append(input);
            noticeFields.append(wrapper);
            this[key] = input;
        }
        const update = () => {
            toggle.textContent = this.pldEnabled.checked ? "Desactivar PLD" : "Activar PLD";
            toggle.setAttribute("aria-pressed", String(this.pldEnabled.checked));
            for (const field of ["pldWithdrawalNumber", "pldAccumulatedAmount"]) this.fields[field].disabled = !this.editable || !this.pldEnabled.checked;
        };
        this.pldEnabled.addEventListener("change", update);
        toggle.addEventListener("click", () => {
            if (!this.editable) return;
            this.pldEnabled.checked = !this.pldEnabled.checked;
            update();
        });
        update();
        section.append(fields, element("p", "infoText", "Cuenta retiros pagados, autorizados o devueltos y la solicitud actual, durante todo el historial. 0 desactiva el criterio de monto; el número de retiro siempre aplica."));
        section.append(noticeFields, element("p", "infoText", "El titular acepta el aviso de privacidad con el casino. Perfect Flow registra su confirmación durante el retiro; no requiere una URL ni una versión configurada."));
        if (this.record.pldIdentityEnabled === false) section.append(element("p", "infoText", "El módulo de identidad aún no está habilitado en la instalación de este comercio."));
        if (this.renderCustomers && this.record.settings.pldEnabled !== false) {
            const customers = element("section", "pld-policy__customers");
            customers.id = "clientes-pld";
            customers.append(element("h4", "", "Clientes PLD"));
            section.append(customers);
            void this.renderCustomers(customers);
        } else if (this.renderCustomers) {
            section.append(element("p", "infoText", "Activa PLD y guarda la política para consultar los clientes verificados y no verificados."));
        }
        form.append(section);
    };

    /** Configura controles de retiro independientes de PLD y del análisis de riesgo. */
    renderWithdrawalIdentityPolicy = form => {
        const section = element("section", "risk-rule-card");
        section.id = "withdrawal-identity-policy";
        section.append(element("h3", "", "Verificación adicional de identidad en retiros"),
            element("p", "infoText", "Compara el documento y los controles elegidos con el perfil y la cuenta bancaria durante la misma sesión de retiro. No genera ni sustituye el expediente PLD y no altera las reglas de riesgo."));
        const availability = this.record.withdrawalIdentityAvailability;
        this.withdrawalIdentityEnabled = element("input");
        this.withdrawalIdentityEnabled.type = "checkbox";
        this.withdrawalIdentityEnabled.id = "withdrawalIdentityEnabled";
        this.withdrawalIdentityEnabled.checked = this.baseSettings.withdrawalIdentityEnabled === true;
        const enableLabel = element("label", "risk-enable", "Activar verificación adicional de identidad");
        enableLabel.prepend(this.withdrawalIdentityEnabled);
        section.append(enableLabel);
        if (!availability) section.append(element("p", "risk-condition-note", "No se confirmó qué servicios están disponibles para esta empresa. Recarga la configuración o desactiva la exigencia si ya estaba activada."));
        const controls = element("div", "risk-rule-fields withdrawal-identity-controls");
        this.withdrawalIdentityControls = {};
        for (const definition of identityControls) {
            const status = availability?.[definition.id];
            const card = element("div", "withdrawal-identity-control");
            const checkbox = element("input");
            checkbox.type = "checkbox";
            checkbox.id = "withdrawalIdentityService_" + definition.id;
            checkbox.checked = this.baseSettings.withdrawalIdentityServices?.[definition.id] === true;
            const label = element("label", "risk-enable", definition.label);
            label.prepend(checkbox);
            const serviceState = !status ? "Disponibilidad no confirmada" : status.available === true
                ? "Contratado · configuración local disponible" : status.contracted === true
                    ? "Contratado · proveedor no configurado" : "No habilitado en Enterprise";
            card.append(label, element("p", "infoText", serviceState), element("p", "infoText", definition.note));
            this.withdrawalIdentityControls[definition.id] = checkbox;
            controls.append(card);
        }
        section.append(controls, element("p", "infoText", "La lectura frontal es necesaria para el match. Comparación facial requiere prueba de vida, y la consulta oficial del INE requiere reverso. OCR no acredita autenticidad del documento y la prueba de vida no acredita por sí sola al titular."));
        const fields = element("div", "risk-rule-fields");
        this.numberField(fields, { key: identityParameters[0], label: "A partir del retiro número", min: 1, max: 1000000 }, this.baseSettings);
        this.numberField(fields, { key: identityParameters[1], label: "Monto acumulado de retiros (" + this.baseSettings.currency + ")", min: 0, max: 100000000, step: 0.01 }, this.baseSettings);
        this.numberField(fields, { key: identityParameters[2], label: "Vigencia de la evidencia anterior (días)", min: 0, max: 365 }, this.baseSettings);
        section.append(fields, element("p", "infoText", "Se aplica al alcanzar el número de retiro o el monto acumulado. Cero desactiva el criterio de monto; vigencia cero solicita una verificación por retiro. Solo se reutiliza evidencia válida que corresponde a la identidad y cuenta actuales."));
        const autoReplaceStatus = availability?.trusted_ocr_auto_replace;
        const autoReplaceStateText = !availability
            ? "Disponibilidad no confirmada"
            : autoReplaceStatus?.available === true
                ? "Activo desde Enterprise · actualización automática habilitada"
                : autoReplaceStatus?.contracted === true
                    ? "Autorizado en Enterprise · requiere OCR frontal configurado"
                    : "No habilitado en Enterprise";
        const autoReplaceCard = element("div", "withdrawal-identity-control");
        autoReplaceCard.id = "withdrawalIdentityAutoReplaceStatus";
        this.withdrawalIdentityAutoReplaceStatus = autoReplaceCard;
        autoReplaceCard.append(
            element("strong", "", "Reemplazo automático de perfil y recálculo de RFC con OCR confiable"),
            element("p", "infoText", autoReplaceStateText),
            element("p", "infoText", "Esta política se administra únicamente desde Enterprise. Cuando está activa y el OCR del INE supera las validaciones matemáticas de 3 vías (CURP RENAPO, MRZ ICAO-9303 y cruce frente/reverso) con coincidencia bancaria, actualiza diferencias menores del perfil, recalcula el RFC con auditoría y continúa el retiro sin exigir padrones oficiales.")
        );
        section.append(autoReplaceCard);
        const warning = element("p", "risk-condition-note");
        warning.setAttribute("role", "status");
        section.append(warning);
        const update = () => {
            const enabled = this.withdrawalIdentityEnabled.checked;
            const selected = this.withdrawalIdentityControls;
            const ready = id => availability?.[id]?.available === true;
            this.withdrawalIdentityEnabled.disabled = !this.editable || (!enabled && !ready("ine_ocr_front"));
            for (const definition of identityControls) {
                const checkbox = selected[definition.id];
                // Una selección antigua deja de exigirse únicamente cuando el administrador la desmarca o desactiva esta política.
                checkbox.disabled = !this.editable || !enabled || (!checkbox.checked &&
                    (!ready(definition.id) || !definition.requires.every(id => selected[id].checked)));
            }
            for (const key of identityParameters) this.fields[key].disabled = !this.editable || !enabled;
            const problems = [];
            if (enabled) {
                if (!selected.ine_ocr_front.checked) problems.push("Selecciona el OCR frontal.");
                if (identityControls.some(definition => selected[definition.id].checked && !ready(definition.id))) problems.push("Hay servicios no disponibles; revisa Enterprise o desactiva esos controles.");
                if (identityControls.some(definition => selected[definition.id].checked && !definition.requires.every(id => selected[id].checked))) problems.push("Selecciona los controles requeridos por cada comprobación.");
            }
            warning.textContent = problems.join(" ");
            warning.hidden = problems.length === 0;
            this.withdrawalIdentityValid = problems.length === 0;
        };
        this.withdrawalIdentityEnabled.addEventListener("change", update);
        for (const control of Object.values(this.withdrawalIdentityControls)) control.addEventListener("change", update);
        update();
        form.append(section);
    };

    readWithdrawalIdentitySettings = () => ({
        withdrawalIdentityEnabled: this.withdrawalIdentityEnabled.checked,
        withdrawalIdentityServices: Object.fromEntries(Object.entries(this.withdrawalIdentityControls).map(([id, control]) => [id, control.checked])),
        withdrawalIdentityAutoReplaceFromOcr: this.baseSettings.withdrawalIdentityAutoReplaceFromOcr === true
    });

    /** La flexibilidad cambia cómo se resuelven discrepancias, nunca qué evidencia es auténtica. */
    renderIdentityMatchPolicy = form => {
        const section = element("section", "risk-rule-card");
        section.id = "identity-match-mode-policy";
        section.append(element("h3", "", "Coincidencia de identidad"),
            element("p", "infoText", "Elige el tratamiento de diferencias menores entre el perfil y el titular bancario. Es independiente de PLD y del análisis de riesgo."));
        const label = element("label", "risk-field");
        label.append(element("span", "", "Modo de coincidencia"));
        this.identityMatchMode = element("select");
        this.identityMatchMode.id = "identityMatchMode";
        this.identityMatchMode.disabled = !this.editable;
        this.identityMatchMode.required = true;
        for (const definition of identityMatchModes) {
            const option = element("option", "", definition.label);
            option.value = definition.id;
            this.identityMatchMode.append(option);
        }
        const stored = this.baseSettings.identityMatchMode;
        this.identityMatchMode.value = stored === undefined ? "balanced" :
            identityMatchModes.some(definition => definition.id === stored) ? stored : "strict";
        label.append(this.identityMatchMode);
        const fields = element("div", "risk-rule-fields");
        fields.append(label);
        const examples = element("div", "risk-rule-fields identity-match-mode-examples");
        for (const definition of identityMatchModes) {
            const item = element("div", "withdrawal-identity-control");
            item.append(element("strong", "", definition.label), element("p", "infoText", definition.example));
            examples.append(item);
        }
        section.append(fields, examples, element("p", "risk-condition-note",
            "En ningún modo la similitud del nombre, un RFC calculado o una declaración del usuario autorizan por sí solos un retiro. Los datos incompatibles, los bloqueos y la falta de evidencia confiable impiden la autorización."));
        form.append(section);
    };

    /** Una tarjeta contiene la condición, su acción elegida y el mensaje que aparecerá en sesión. */
    renderRule = (form, definition) => {
        const section = element("section", "risk-rule-card");
        section.dataset.rule = definition.id;
        const amountRatio = definition.id === "amountRatio";
        const selected = this.baseSettings.rules[definition.id] || { enabled: false, action: null };
        const title = element("label", "risk-enable", definition.label);
        const enabled = element("input");
        enabled.type = "checkbox";
        enabled.checked = selected.enabled;
        enabled.disabled = !this.editable;
        title.prepend(enabled);
        section.append(title, element("p", "", definition.description));
        if (!amountRatio) section.append(element("p", "risk-example", definition.example));
        const condition = element("p", "risk-condition-summary");
        const period = element("p", "infoText");
        const caution = element("p", "risk-condition-note");
        if (amountRatio) {
            condition.setAttribute("aria-live", "polite");
            section.append(element("p", "risk-calculation", "Total de retiros = solicitud actual + otros pendientes vigentes + aprobados del periodo."), period, condition, caution);
        }
        const fields = element("div", "risk-rule-fields");
        const advanced = element("details", "risk-rule-advanced");
        const comparisonFields = amountRatio ? element("div", "risk-rule-fields") : fields;
        if (amountRatio) advanced.append(element("summary", "", "Opciones avanzadas de comparación"), comparisonFields);
        const inputs = [];
        const operators = {};
        const upperBounds = {};
        const intervals = {};
        for (const field of definition.fields) {
            inputs.push(this.numberField(fields, field, this.baseSettings, !selected.enabled));
            if (!field.operator) continue;
            const operatorLabel = element("label", "risk-field", "Comparación · " + field.label);
            const operator = element("select");
            for (const value of definition.operators || ["=", "≠", ">", ">=", "<", "<=", "BETWEEN"]) {
                const option = element("option", "", value === "BETWEEN" ? "BETWEEN · Entre (incluye ambos límites)" : value === ">=" ? "≥ Mayor o igual" : value === "<=" ? "≤ Menor o igual" : value);
                option.value = value; operator.append(option);
            }
            operator.value = selected.operators?.[field.key] || field.operator;
            operatorLabel.append(operator); comparisonFields.append(operatorLabel); inputs.push(operator); operators[field.key] = operator;
            const upperLabel = element("label", "risk-field", "Hasta · " + field.label);
            const upper = element("input");
            upper.type = "number";
            upper.min = String(field.min);
            upper.max = String(field.max);
            upper.step = String(field.step || 1);
            upper.value = selected.upperBounds?.[field.key] === undefined ? "" : String(selected.upperBounds[field.key]);
            upperLabel.append(upper);
            fields.append(upperLabel);
            upperBounds[field.key] = upper;
            intervals[field.key] = { wrapper: upperLabel, minimum: field.min, label: field.label };
            operator.addEventListener("change", () => update());
            this.fields[field.key].addEventListener("input", () => update());
            upper.addEventListener("input", () => update());
        }
        let combination = null;
        if (Object.keys(operators).length > 1) {
            const combinationLabel = element("label", "risk-field", amountRatio ? "Aplicar cuando se cumplan" : "Combinar comparaciones");
            combination = element("select");
            for (const [value, text] of [["and", amountRatio ? "Ambas condiciones (Y)" : "Y · deben cumplirse ambas"], ["or", amountRatio ? "Cualquiera de las condiciones (O)" : "O · basta una comparación"]]) { const option = element("option", "", text); option.value = value; combination.append(option); }
            combination.value = selected.combination || "and"; combinationLabel.append(combination); comparisonFields.append(combinationLabel); inputs.push(combination);
            combination.addEventListener("change", () => update());
        }
        if (amountRatio) advanced.open = selected.combination === "or" || Object.values(operators).some(input => input.value !== ">=");
        const example = element("button", "button button--secondary", "Ver ejemplo");
        example.type = "button";
        example.addEventListener("click", () => {
            if (!this.exampleModal) this.exampleModal = new Modal();
            const comparisons = definition.fields.filter(field => operators[field.key]).map(field => {
                const lower = this.fields[field.key].value;
                if (operators[field.key].value === "BETWEEN") return field.label + " BETWEEN " + lower + " Y " + (upperBounds[field.key].value || "[indica Hasta]") + " (límites incluidos)";
                return field.label + " " + operators[field.key].value + " " + lower;
            }).join(combination?.value === "or" ? " O " : " Y ");
            this.exampleModal.text.classList.add("risk-example-text");
            this.exampleModal.open(definition.description + "\n\nCondición actual: " + (amountRatio ? condition.textContent : comparisons) + "\n\n" + (amountRatio ? definition.example : "Ejemplo: " + definition.example) + "\n\nPrueba valores inferiores, iguales y superiores al umbral en el simulador. Una autorización previa solo neutraliza esta condición dentro de su importe, cuenta y contexto; otra regla puede pedir revisión o rechazar. Aprobar en PerfectFlow no confirma un pago.", definition.label);
        });
        section.append(example);
        const label = element("label", "risk-field", "Qué hacer cuando se cumpla");
        const action = element("select");
        const placeholder = element("option", "", "Elige una acción");
        placeholder.value = "";
        action.append(placeholder);
        for (const key of Object.keys(this.record.actions)) {
            const option = element("option", "", this.record.actions[key]);
            option.value = key;
            action.append(option);
        }
        action.value = selected.action || "";
        label.append(action);
        fields.append(label);
        section.append(fields);
        if (amountRatio) section.append(advanced);
        section.append(element("p", "infoText", "Datos necesarios: " + definition.requires));
        const effect = element("p", "risk-effect");
        const session = element("p", "risk-session-message");
        section.append(effect, session);
        const update = () => {
            action.disabled = !enabled.checked || !this.editable;
            action.required = enabled.checked;
            for (const input of inputs) input.disabled = !enabled.checked || !this.editable;
            for (const [field, upper] of Object.entries(upperBounds)) {
                const between = operators[field].value === "BETWEEN";
                this.fieldLabels[field].textContent = (between ? "Desde · " : "") + intervals[field].label;
                intervals[field].wrapper.hidden = !between;
                upper.disabled = !between || !enabled.checked || !this.editable;
                upper.required = between && enabled.checked;
                upper.min = this.fields[field].value || String(intervals[field].minimum);
            }
            section.classList.toggle("risk-rule-card--enabled", enabled.checked);
            effect.textContent = enabled.checked && action.value ? this.record.actionEffects[action.value] : "Activa la regla y selecciona su acción. No hay una acción preseleccionada.";
            session.textContent = enabled.checked && action.value ? "En la sesión: «" + this.record.sessionMessages[action.value] + "»" : "Esta regla no cambiará una sesión mientras esté desactivada.";
            if (amountRatio) {
                condition.textContent = this.amountRatioCondition(operators, upperBounds, combination, action, enabled);
                period.textContent = `Depósitos y aprobados: últimos ${this.fields.periodDays.value || "[indica días]"} días. Los pendientes vigentes se incluyen aunque se hayan creado antes. Los pagados ya forman parte de los aprobados.`;
                const notes = [];
                if (combination?.value === "or") notes.push("Con «cualquiera», basta que se cumpla una de las dos comparaciones; no es necesario que se cumpla la otra.");
                if (Object.values(operators).some(input => input.value === "BETWEEN")) notes.push("BETWEEN incluye ambos límites. Los valores inferiores a Desde o superiores a Hasta quedan fuera de ese intervalo; no activan esa comparación.");
                caution.textContent = notes.join(" ");
                caution.hidden = notes.length === 0;
            }
        };
        enabled.addEventListener("change", update);
        action.addEventListener("change", update);
        if (amountRatio) {
            this.fields.periodDays.addEventListener("input", update);
            this.enabled.addEventListener("change", update);
        }
        this.rules[definition.id] = {
            enabled,
            action,
            operators,
            upperBounds,
            combination
        };
        update();
        form.append(section);
    };

    /** Describe el borrador; los importes y decisiones del cliente los calcula la API. */
    amountRatioCondition = (operators, upperBounds, combination, action, enabled) => {
        const describe = (field, subject, money) => {
            const format = input => input.value === "" ? "[indica un valor]" : (money ? "$" : "") + Number(input.value).toLocaleString("es-MX", { maximumFractionDigits: 2 });
            const value = format(this.fields[field]);
            if (operators[field].value === "BETWEEN") return `${subject} esté entre ${value} y ${format(upperBounds[field])}${money ? "" : " veces"} (límites incluidos)`;
            const words = { "=": "igual a", "≠": "distinto de", ">": "mayor que", ">=": "mayor o igual a", "<": "menor que", "<=": "menor o igual a" };
            return `${subject} sea ${words[operators[field].value] || operators[field].value} ${value}${money ? "" : " veces"}`;
        };
        const actions = { allow: "Continuar", notify: "Avisar", review: "Solicitar revisión", reject: "Rechazar esta solicitud" };
        const state = !this.enabled.checked ? "Análisis desactivado. " : !enabled.checked ? "Regla desactivada. " : "";
        return `${state}Configuración: ${actions[action.value] || "elige una acción"} cuando ${describe("ratioMedium", "la proporción retiros / depósitos", false)} ${combination?.value === "or" ? "o" : "y"} ${describe("minimumAmount", "el total de retiros acumulados", true)}.`;
    };

    /** Serializa campos conocidos. La API valida condiciones y decide el resultado. */
    serialize = () => {
        const settings = JSON.parse(JSON.stringify(this.baseSettings));
        settings.pldEnabled = this.pldEnabled.checked;
        settings.pldPrivacyNoticeVersion = this.pldPrivacyNoticeVersion?.value.trim() || "";
        delete settings.pldPrivacyNoticeUrl;
        Object.assign(settings, this.readWithdrawalIdentitySettings());
        settings.identityMatchMode = this.identityMatchMode.value;
        if (!this.draft && settings.engine !== "rules") {
            for (const key of Object.keys(this.fields)) settings[key] = Number(this.fields[key].value);
            return settings;
        }
        settings.engine = "rules";
        settings.enabled = this.enabled.checked;
        settings.currency = this.baseSettings.currency;
        for (const key of Object.keys(this.fields)) settings[key] = Number(this.fields[key].value);
        settings.rules = {};
        for (const key of Object.keys(this.rules)) {
            const rule = this.rules[key];
            settings.rules[key] = {
                enabled: rule.enabled.checked,
                action: rule.enabled.checked ? rule.action.value || null : null,
                operators: Object.fromEntries(Object.entries(rule.operators).map(([field, input]) => [field, input.value])),
                combination: rule.combination?.value || "and"
            };
            const upperBounds = {};
            for (const [field, input] of Object.entries(rule.upperBounds)) {
                if (rule.operators[field].value === "BETWEEN") upperBounds[field] = Number(input.value);
            }
            if (Object.keys(upperBounds).length) settings.rules[key].upperBounds = upperBounds;
        }
        return settings;
    };

    /** Evita envíos dobles y muestra una sola confirmación en popup, sin recargar la página. */
    save = async event => {
        event.preventDefault();
        if (this.saving || !this.editable || !event.currentTarget.reportValidity()) return;
        if (!this.withdrawalIdentityValid) { this.message.textContent = "Revisa los controles de verificación adicional antes de guardar."; return; }
        this.saving = true;
        this.saveButton.disabled = true;
        this.message.textContent = "Guardando reglas…";
        try {
            const httpResponse2 = await fetch(API_URL + this.url, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer ' + (sessionStorage.getItem('backoffice_token') || '')
                },
                body: JSON.stringify({
                    version: this.record.version,
                    settings: this.serialize()
                }),
                signal: AbortSignal.timeout(20000)
            });
            let responseData2;
            try {
                responseData2 = await httpResponse2.json();
                if (!responseData2 || typeof responseData2 !== 'object' || Array.isArray(responseData2) || httpResponse2.ok && responseData2.success !== true) {
                    throw new Error('Contrato no válido');
                }
            } catch {
                const error = new Error('El servidor devolvió una respuesta no válida. Consulta el estado de la operación antes de repetirla.');
                error.status = 502;
                error.code = 'INVALID_SERVER_RESPONSE';
                error.requestId = httpResponse2.headers.get('x-request-id') || null;
                throw error;
            }
            if (!httpResponse2.ok) {
                const error = new Error(responseData2.message || 'La solicitud no pudo completarse.');
                error.status = httpResponse2.status;
                error.code = responseData2.code;
                error.requestId = responseData2.requestId || httpResponse2.headers.get('x-request-id') || null;
                error.upstreamRequestId = responseData2.upstreamRequestId || null;
                throw error;
            }
            const result = responseData2;
            if (!this.panel.isConnected) return;
            this.record = result.data;
            this.draft = null;
            this.renderForm();
            if (!RiskPolicyView.feedback) RiskPolicyView.feedback = new Modal();
            RiskPolicyView.feedback.open(result.message || "Tus reglas quedaron guardadas. Se utilizarán en las nuevas evaluaciones.", "Reglas guardadas");
        } catch (error) {
            if (this.panel.isConnected) this.message.textContent = error.message;
        } finally {
            this.saving = false;
            if (this.saveButton) this.saveButton.disabled = false;
        }
    };
}
