import { API_URL } from "../config.js";
import { element } from "../components/element.js";

/** Simulador didáctico: envía ejemplos a Perfect Flow API y presenta su resultado, sin calcular scores locales. */
export default class RiskPreviewView {
    constructor({
        url,
        settings
    }) {
        this.url = url;
        this.settings = settings;
        this.generation = 0;
    }

    /** Crea un campo del ejemplo, independiente de los movimientos reales del comercio. */
    field = (container, key, label, value, min, step) => {
        const wrapper = element("label", "risk-field", label);
        const input = element("input");
        input.type = "number";
        input.value = value;
        input.min = String(min);
        input.step = String(step);
        input.required = key !== "withdrawalAmount";
        wrapper.append(input);
        container.append(wrapper);
        this[key] = input;
    };

    /** Inserta el ejemplo en una sección plegable para no saturar la configuración. */
    render = container => {
        const section = element("details", "risk-preview");
        section.append(element("summary", "", "Probar un ejemplo sin crear operaciones"));
        const form = element("form", "risk-preview-form");
        this.field(form, "deposits", "Depósitos del periodo", 100, 0, 0.01);
        this.field(form, "withdrawalAmount", "Solicitud actual · opcional", 20000, 0.01, 0.01);
        this.field(form, "sharedPlayers", "Usuarios con la misma CLABE", 1, 1, 1);
        this.field(form, "recentRequests", "Solicitudes en la ventana configurada", 1, 1, 1);
        this.field(form, "pendingWithdrawals", "Otros retiros pendientes vigentes", 0, 0, 0.01);
        this.field(form, "approvedWithdrawals", "Retiros aprobados del periodo · incluyen los pagados", 0, 0, 0.01);
        this.field(form, "historicalApprovedCount", "Número de aprobaciones anteriores", 0, 0, 1);
        this.field(form, "historicalMedian", "Mediana de importes aprobados", 0, 0, 0.01);
        this.field(form, "recentDepositsCount", "Depósitos en la ventana corta", 1, 0, 1);
        this.field(form, "recentDepositTotal", "Total de depósitos en la ventana corta", 100, 0, 0.01);
        this.field(form, "minutesSinceDeposit", "Minutos desde el último depósito · vacío si se desconoce", "", 0, 0.01);
        this.minutesSinceDeposit.required = false;
        this.field(form, "sharedRfcProfiles", "Otros perfiles con el mismo RFC", 0, 0, 1);
        this.field(form, "sharedDeviceProfiles", "Otros perfiles con el mismo identificador de dispositivo", 0, 0, 1);
        this.field(form, "sharedIpProfiles", "Otros perfiles con la misma IP de registro o juego", 0, 0, 1);
        this.field(form, "sharedMacProfiles", "Otros perfiles con la misma MAC declarada", 0, 0, 1);
        this.field(form, "accountApprovedMaximum", "Máximo previamente aprobado en esta CLABE", 0, 0, 0.01);
        this.field(form, "previousApprovalAmount", "Importe de autorización previa ilustrativa", 10000, 0, 0.01);
        this.checks = {};
        for (const [key, text, checked] of [["clabeSelected", "Hay una CLABE seleccionada", true], ["trustedRfcAvailable", "Hay RFC con evidencia suficiente", false], ["sharedDeviceAvailable", "Hay identificador de dispositivo", false], ["sharedIpAvailable", "Hay IP de registro o juego declarada", false], ["sharedMacAvailable", "Hay MAC de dispositivo declarada", false], ["accountHasApprovedWithdrawal", "La cuenta tiene una aprobación anterior de PerfectFlow", false]]) {
            const label = element("label", "risk-enable", text); const input = element("input"); input.type = "checkbox"; input.checked = checked; label.prepend(input); form.append(label); this.checks[key] = input;
        }
        const approvals = element("fieldset", "risk-rule-fields");
        approvals.append(element("legend", "", "Condiciones autorizadas previamente · solo para este ejemplo"));
        this.approvals = {};
        for (const [code, text] of [["amount_ratio", "Proporción"], ["shared_clabe", "CLABE compartida"], ["shared_rfc", "RFC compartido"], ["shared_device", "Identificador de dispositivo compartido"], ["shared_ip", "IP de registro o juego compartida"], ["shared_mac", "MAC declarada compartida"], ["request_velocity", "Frecuencia de retiros"], ["quick_withdrawal", "Retiro rápido"], ["deposit_velocity", "Frecuencia de depósitos"], ["historical_amount", "Importe habitual"], ["new_account_amount", "Primera autorización elevada"]]) {
            const label = element("label", "risk-enable", text); const input = element("input"); input.type = "checkbox"; label.prepend(input); approvals.append(label); this.approvals[code] = input;
        }
        form.append(approvals, element("p", "infoText", "Todos los escenarios usan el motor real con datos de ejemplo. No hay pagos confirmados supuestos ni cambios en clientes reales. Vacía el monto para probar cobertura parcial. La IP, el identificador y la MAC declarada son señales opcionales distintas; una coincidencia no prueba fraude."));
        this.button = element("button", "button button--secondary", "Evaluar ejemplo");
        this.button.type = "submit";
        this.output = element("div", "risk-preview-result");
        this.output.setAttribute("aria-live", "polite");
        form.append(this.button, this.output);
        form.addEventListener("input", this.invalidate);
        form.addEventListener("submit", this.evaluate);
        section.append(form);
        container.append(section);
    };

    /** Descarta resultados atrasados cuando cambian los datos o se reemplaza la vista. */
    invalidate = () => {
        this.generation += 1;
        if (this.output) this.output.textContent = "Datos modificados: vuelve a evaluar el ejemplo.";
        if (this.button) this.button.disabled = false;
    };

    /** Presenta los acumulados devueltos por la API; no vuelve a sumar ni decidir la regla. */
    amountRatioBreakdown = evaluation => {
        const rule = evaluation.rules.find(item => item.code === "amount_ratio");
        if (!rule || rule.state === "disabled") return null;
        const section = element("section", "risk-breakdown");
        section.append(element("h4", "", "Relación entre retiros y depósitos · desglose del ejemplo"));
        const metrics = evaluation.metrics || {};
        const money = value => Number.isSafeInteger(value) ? "$" + (value / 100).toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "No informado";
        const values = [
            ["Depósitos del periodo", money(metrics.depositCents)],
            ["Solicitud actual", metrics.amountCents === null ? "Sin solicitud actual" : money(metrics.amountCents)],
            ["Otros retiros pendientes vigentes", money(metrics.pendingCents)],
            ["Aprobados del periodo · incluyen los pagados", money(metrics.approvedCents)],
            ["Total de retiros en la comparación", evaluation.exposureCents === null ? "No disponible" : money(evaluation.exposureCents)],
            ["Proporción retiros / depósitos", Number.isFinite(evaluation.ratio) ? evaluation.ratio.toLocaleString("es-MX", { maximumSignificantDigits: 15 }) + " veces" : "No disponible"]
        ];
        const list = element("dl", "risk-breakdown__items");
        for (const [label, value] of values) {
            const item = element("div", "risk-breakdown__item");
            item.append(element("dt", "", label), element("dd", "", value));
            list.append(item);
        }
        const actions = { allow: "Continuar", notify: "Avisar", review: "Solicitar revisión", reject: "Rechazar esta solicitud" };
        const outcomes = {
            triggered: "Se cumplen las condiciones → " + (actions[rule.action] || "Consulta la acción configurada"),
            clear: "Esta regla no se activa con los datos del ejemplo.",
            not_evaluated: "No se puede calcular la proporción con los datos disponibles.",
            authorized: "La condición se cumple y tiene una autorización previa válida para este ejemplo."
        };
        section.append(list, element("p", "risk-breakdown__outcome", outcomes[rule.state] || "Consulta la evaluación de la regla."));
        section.append(element("p", "infoText", "Los pagados ya están incluidos en los aprobados. Los pendientes vigentes pueden proceder de antes del periodo. Esta relación no incluye ganancias ni acredita saldo disponible."));
        return section;
    };

    /** Presenta score, cobertura y motivos tal como los devuelve Perfect Flow API. */
    evaluate = async event => {
        event.preventDefault();
        if (!event.currentTarget.reportValidity()) return;
        const generation = ++this.generation;
        const sample = {
            deposits: Number(this.deposits.value),
            sharedPlayers: Number(this.sharedPlayers.value),
            recentRequests: Number(this.recentRequests.value)
        };
        if (this.withdrawalAmount.value !== "") sample.withdrawalAmount = Number(this.withdrawalAmount.value);
        for (const key of ["pendingWithdrawals", "approvedWithdrawals", "historicalApprovedCount", "historicalMedian", "recentDepositsCount", "recentDepositTotal", "sharedRfcProfiles", "sharedDeviceProfiles", "sharedIpProfiles", "sharedMacProfiles", "accountApprovedMaximum", "previousApprovalAmount"]) sample[key] = Number(this[key].value);
        if (this.minutesSinceDeposit.value !== "") sample.minutesSinceDeposit = Number(this.minutesSinceDeposit.value);
        for (const [key, input] of Object.entries(this.checks)) sample[key] = input.checked;
        sample.approvedRules = Object.entries(this.approvals).filter(([, input]) => input.checked).map(([code]) => code);
        this.button.disabled = true;
        this.output.textContent = "Consultando Perfect Flow API…";
        try {
            const httpResponse1 = await fetch(API_URL + this.url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer ' + (sessionStorage.getItem('backoffice_token') || '')
                },
                body: JSON.stringify({
                    settings: this.settings(),
                    sample
                }),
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
            if (generation !== this.generation) return;
            const data = response.data;
            const evaluation = data.evaluation;
            this.output.replaceChildren(element("strong", "", evaluation.score === null ? (evaluation.status === "disabled" ? "Análisis desactivado" : "Sin score suficiente") : `Score bruto: ${evaluation.rawScore ?? evaluation.score}/100 · efectivo: ${evaluation.effectiveScore ?? evaluation.score}/100 · ${evaluation.actionLabel} · ${evaluation.coverageLabel}`));
            const breakdown = this.amountRatioBreakdown(evaluation);
            if (breakdown) this.output.append(breakdown);
            for (const rule of evaluation.rules.filter(item => item.state !== "disabled")) this.output.append(element("p", "", `${rule.label}: ${rule.points} puntos. ${rule.explanation}`));
            this.output.append(element("p", "risk-session-message", "En la sesión: " + (evaluation.customerMessage || "Sin cambio de sesión.")));
            this.output.append(element("p", "infoText", data.message));
        } catch (error) {
            if (generation === this.generation) this.output.textContent = error.message;
        } finally {
            if (generation === this.generation) this.button.disabled = false;
        }
    };
}
