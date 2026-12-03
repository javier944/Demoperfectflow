import { defaultRiskSample, parseRiskSample, riskFieldGroups } from "./ScenarioLabCases.js";
import { describeProviderMessage } from "../utils/describeProviderMessage.js";

const ruleStates = {
    triggered: "Activada con estos datos",
    clear: "Sin activar con estos datos",
    not_evaluated: "Sin datos suficientes",
    disabled: "Desactivada en Backoffice",
    authorized: "Activada con autorización ilustrativa",
};

/** Separa la configuración de Backoffice de los datos editables del ejemplo. */
export default class ScenarioLabRisk {
    constructor(lab) {
        this.lab = lab;
        this.selectedId = "";
    }

    async load(container, render) {
        const { lab } = this;
        const status = lab.element("p", "scenario-lab__hint", "Consultando las reglas vigentes en Backoffice…");
        status.setAttribute("role", "status");
        container.replaceChildren(status);
        const result = await lab.api.request({ path: "demo-lab/risk/policy" });
        if (!container.isConnected || lab.disabled) return;
        const data = result.original?.data;
        if (result.ok && Array.isArray(data?.rules)) {
            this.policy = data;
            container.replaceChildren();
            render(data);
            return;
        }
        status.textContent = describeProviderMessage(result.original?.message) ||
            "No fue posible consultar las reglas vigentes del comercio.";
        const retry = lab.element("button", "scenario-lab__secondary", "Volver a consultar");
        retry.type = "button";
        retry.addEventListener("click", () => this.load(container, render));
        container.append(retry);
    }

    renderTests() {
        const { lab } = this;
        lab.formHeading.textContent = "Prepara una prueba de riesgo";
        this.policy = null;
        lab.formButtons.hidden = true;
        const panel = lab.element("div", "scenario-lab__form-fields");
        lab.formFields.append(panel);
        void this.load(panel, policy => this.renderCases(panel, policy));
    }

    renderCases(panel, policy) {
        const { lab } = this;
        const cases = [{ id: "baseline", label: "Caso base" }, ...policy.rules];
        const selected = cases.find(({ id }) => id === this.selectedId) || cases[0];
        panel.append(lab.element("p", "scenario-lab__hint", [
            policy.enabled ? "Análisis activo en Backoffice" : "Análisis desactivado en Backoffice",
            "Versión " + policy.policyVersion,
            policy.currency,
        ].join(" · ")));
        panel.append(lab.element("p", "scenario-lab__hint",
            "Los ejemplos usan los límites vigentes de Backoffice. PerfectFlow evalúa los datos de prueba con la política guardada."));
        const preset = lab.field(panel, "scenario", "Prueba de riesgo", {
            value: selected.id,
            items: cases.map(({ id, label }) => ({ value: id, label })),
        });
        const note = lab.element("p", "scenario-lab__hint");
        panel.append(note);
        this.approvals = new Map();
        for (const [index, group] of riskFieldGroups.entries()) {
            const fields = lab.group(group.label, index > 0);
            for (const [key, label, type] of group.fields) {
                if (type === "codes") {
                    this.renderApprovals(fields, policy.rules);
                    continue;
                }
                const options = type === "boolean"
                    ? { items: [{ value: "true", label: "Sí" }, { value: "false", label: "No" }] }
                    : { type: "number", integer: type === "integer" };
                lab.field(fields, key, label.replace("MXN", policy.currency), options);
            }
        }
        const amount = lab.fields.withdrawalAmount;
        amount.required = true;
        amount.min = "0.01";
        amount.step = "0.01";
        const setSample = () => {
            this.selectedId = preset.value;
            const scenario = cases.find(({ id }) => id === this.selectedId);
            const sample = this.sampleFor(scenario);
            note.textContent = scenario.requires
                ? [scenario.enabled && policy.enabled ? "Regla activa en Backoffice." : "Regla inactiva en Backoffice.", scenario.requires].join(" ")
                : "Usa estos importes de referencia o cámbialos antes de evaluar.";
            for (const [key, value] of Object.entries(sample)) {
                if (key !== "approvedRules") lab.fields[key].value = String(value ?? "");
            }
            for (const [code, checkbox] of this.approvals) checkbox.checked = sample.approvedRules.includes(code);
        };
        preset.addEventListener("change", setSample);
        setSample();
        const open = lab.element("button", "scenario-lab__secondary", "Abrir retiro en el cajero");
        open.type = "button";
        open.addEventListener("click", this.openWithdrawal);
        lab.formFields.append(lab.element("p", "scenario-lab__hint",
            "El importe se carga en el cajero. La sesión utiliza el historial del cliente demo para evaluar el retiro."), open);
        lab.formButtons.hidden = false;
    }

    renderApprovals(fields, rules) {
        const { lab } = this;
        const approvals = lab.element("fieldset", "scenario-lab__risk-approvals");
        approvals.append(lab.element("legend", "", "Autorizaciones previas del ejemplo"));
        for (const rule of rules) {
            const label = lab.element("label", "", rule.label);
            const checkbox = lab.element("input");
            checkbox.type = "checkbox";
            label.prepend(checkbox);
            approvals.append(label);
            this.approvals.set(rule.code, checkbox);
        }
        fields.append(approvals);
    }

    sampleFor(rule) {
        return { ...defaultRiskSample(), ...rule.sample };
    }

    readSample() {
        const values = {};
        for (const group of riskFieldGroups) {
            for (const [key] of group.fields) values[key] = this.lab.fields[key]?.value;
        }
        if (this.approvals) {
            values.approvedRules = [...this.approvals].filter(([, checkbox]) => checkbox.checked).map(([code]) => code);
        }
        return parseRiskSample(values);
    }

    buildRequest() {
        return { path: "demo-lab/risk/preview", method: "POST", body: { sample: this.readSample() }, readOnly: true };
    }

    openWithdrawal = () => {
        const { lab, policy } = this;
        if (!policy || lab.busy || lab.disabled || lab.demoConfig.apiConfigured === false) return;
        if (lab.isOperating?.()) {
            lab.setNotice("Espera a que termine la operación que tienes abierta.");
            return;
        }
        const amount = lab.fields.withdrawalAmount;
        if (!amount?.reportValidity()) return;
        lab.popup.close();
        lab.onCashier?.({ operation: "withdrawal", withdrawalAmount: Number(amount.value), currency: policy.currency });
    };

    /** Cada fila informa la respuesta del motor para los datos preconfigurados de esa regla. */
    executeBatch = async () => {
        const { lab, policy } = this;
        if (lab.busy || lab.disabled || lab.tab !== "risk-tests" || !policy) return;
        const popup = lab.popup;
        const results = [];
        let stopped = false;
        lab.setBusy(true);
        lab.progressPanel.hidden = true;
        lab.requestProgressTab = null;
        try {
            for (const rule of policy.rules) {
                if (lab.disabled || !popup.overlay.isConnected) break;
                lab.setNotice("Evaluando " + rule.label + " (" + (results.length + 1) + "/" + policy.rules.length + ")");
                const result = await lab.api.request({
                    path: "demo-lab/risk/preview",
                    method: "POST",
                    body: { sample: this.sampleFor(rule) },
                });
                const evaluation = result.original?.data?.evaluation;
                const evaluatedRule = evaluation?.rules?.find(item => item.code === rule.code);
                results.push({
                    label: rule.label,
                    action: evaluation?.actionLabel || evaluation?.action || "Sin evaluación",
                    state: ruleStates[evaluatedRule?.state] || (evaluation?.status === "disabled" ? "Análisis desactivado" : "Sin evaluación"),
                    triggered: evaluation?.rules?.filter(item => item.state === "triggered").map(item => item.label) || [],
                });
                if (!result.ok) {
                    stopped = true;
                    lab.presentResult(result, false);
                    break;
                }
            }
            if (!lab.disabled && popup.overlay.isConnected) {
                this.renderBatch(results);
                lab.setNotice(stopped ? "La evaluación se detuvo. Revisa la respuesta de PerfectFlow." : "Se evaluaron las pruebas de riesgo.");
            }
        } finally {
            lab.setBusy(false);
        }
    };

    renderEvaluatedRules(container, evaluation) {
        const { lab } = this;
        if (!Array.isArray(evaluation.rules) || !evaluation.rules.length) return;
        container.append(lab.element("h4", "", "Reglas evaluadas"));
        for (const rule of evaluation.rules) {
            const item = lab.element("article", "scenario-lab__result scenario-lab__risk-rule");
            item.dataset.state = rule.state;
            item.append(lab.element("strong", "", rule.label), lab.element("p", "", ruleStates[rule.state]));
            if (rule.explanation) item.append(lab.element("p", "", describeProviderMessage(rule.explanation)));
            container.append(item);
        }
    }

    renderBatch(results) {
        const { lab } = this;
        const { summary } = lab;
        summary.replaceChildren(lab.element("h4", "", "Resultado de las pruebas vigentes"));
        for (const result of results) {
            const item = lab.element("article", "scenario-lab__result scenario-lab__risk-rule");
            item.append(
                lab.element("strong", "", result.label),
                lab.element("p", "", result.state + " · " + result.action),
                lab.element("p", "", "Reglas activadas: " + (result.triggered.join(", ") || "Ninguna")),
            );
            summary.append(item);
        }
    }
}
