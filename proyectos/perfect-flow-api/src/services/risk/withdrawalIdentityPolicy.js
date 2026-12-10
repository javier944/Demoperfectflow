import { readStandaloneIdentityPolicy } from "../standaloneIdentityPolicy.service.js";

/** Los controles adicionales pertenecen al retiro, no al expediente ni al motor de score. */
export const withdrawalIdentityServiceIds = Object.freeze([
    "ine_ocr_front", "ine_ocr_back", "face_liveness", "face_comparison", "ine_nominal", "curp_renapo"
]);

export const withdrawalIdentityServiceLabels = Object.freeze({
    ine_ocr_front: "OCR frontal del INE",
    ine_ocr_back: "OCR reverso del INE",
    face_liveness: "Prueba de vida",
    face_comparison: "Comparación facial",
    ine_nominal: "Validación oficial INE",
    curp_renapo: "Validación CURP RENAPO"
});

export const defaultWithdrawalIdentityServices = () =>
    Object.fromEntries(withdrawalIdentityServiceIds.map(id => [id, false]));

export const defaultWithdrawalIdentityPolicy = () => ({
    withdrawalIdentityEnabled: false,
    withdrawalIdentityServices: defaultWithdrawalIdentityServices(),
    withdrawalIdentityNumber: 1,
    withdrawalIdentityAccumulatedAmount: 0,
    withdrawalIdentityValidityDays: 0,
    withdrawalIdentityAutoReplaceFromOcr: false
});

const invalid = message => Object.assign(new Error(message), {
    status: 400, code: "INVALID_WITHDRAWAL_IDENTITY_POLICY"
});

/** Solo admite flags conocidos y explícitos; no activa un servicio al migrar políticas antiguas. */
export function normalizeWithdrawalIdentityPolicy(body) {
    const defaults = defaultWithdrawalIdentityPolicy();
    const enabled = body.withdrawalIdentityEnabled === undefined ? false : body.withdrawalIdentityEnabled;
    if (typeof enabled !== "boolean") throw invalid("Indica si se exige verificación adicional de identidad en retiros.");
    const input = body.withdrawalIdentityServices === undefined ? {} : body.withdrawalIdentityServices;
    if (!input || Object.prototype.toString.call(input) !== "[object Object]" ||
        Object.keys(input).some(id => !withdrawalIdentityServiceIds.includes(id) || typeof input[id] !== "boolean")) {
        throw invalid("Selecciona únicamente los controles adicionales de identidad reconocidos.");
    }
    const services = { ...defaults.withdrawalIdentityServices, ...input };
    if (enabled && !services.ine_ocr_front) {
        throw invalid("Selecciona OCR frontal del INE para comparar la identidad con el perfil y el titular bancario.");
    }
    if (enabled && services.face_comparison && !services.face_liveness) {
        throw invalid("La comparación facial en retiros requiere prueba de vida.");
    }
    if (enabled && services.ine_nominal && !services.ine_ocr_back) {
        throw invalid("La validación oficial INE requiere OCR del reverso.");
    }
    const number = body.withdrawalIdentityNumber === undefined ? defaults.withdrawalIdentityNumber : body.withdrawalIdentityNumber;
    const amount = body.withdrawalIdentityAccumulatedAmount === undefined ? defaults.withdrawalIdentityAccumulatedAmount : body.withdrawalIdentityAccumulatedAmount;
    const days = body.withdrawalIdentityValidityDays === undefined ? defaults.withdrawalIdentityValidityDays : body.withdrawalIdentityValidityDays;
    const autoReplace = body.withdrawalIdentityAutoReplaceFromOcr === undefined
        ? defaults.withdrawalIdentityAutoReplaceFromOcr
        : body.withdrawalIdentityAutoReplaceFromOcr;
    if (typeof autoReplace !== "boolean") {
        throw invalid("Indica un valor booleano para el reemplazo automatico tras lectura OCR del INE.");
    }
    if (!Number.isInteger(number) || number < 1 || number > 1000000 ||
        typeof amount !== "number" || !Number.isFinite(amount) || amount < 0 || amount > 100000000 ||
        Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001 ||
        !Number.isInteger(days) || days < 0 || days > 365) {
        throw invalid("Revisa el número de retiro, el monto acumulado (máximo dos decimales) y la vigencia entre 0 y 365 días.");
    }
    return {
        withdrawalIdentityEnabled: enabled, withdrawalIdentityServices: services,
        withdrawalIdentityNumber: number, withdrawalIdentityAccumulatedAmount: amount,
        withdrawalIdentityValidityDays: days,
        withdrawalIdentityAutoReplaceFromOcr: autoReplace
    };
}

/** Fuente única de contratación: no acredita respuesta real de un proveedor ni filtra credenciales. */
export async function readWithdrawalIdentityAvailability(clientId, read = readStandaloneIdentityPolicy) {
    const data = await read(clientId);
    const entries = Object.fromEntries(withdrawalIdentityServiceIds.map(id => {
        const service = data.policy.services[id];
        const configured = data.configured[id] || {};
        const contracted = service?.enabled === true;
        const primaryProvider = service?.primaryProvider || null;
        const fallbackProvider = service?.fallbackProvider || null;
        const available = contracted && (configured[primaryProvider] === true || configured[fallbackProvider] === true);
        return [id, { contracted, available, primaryProvider, fallbackProvider }];
    }));
    const autoReplaceContracted = data.policy.allowTrustedOcrAutoReplace === true;
    return {
        ...entries,
        trusted_ocr_auto_replace: {
            contracted: autoReplaceContracted,
            available: autoReplaceContracted && entries.ine_ocr_front?.available === true
        }
    };
}

export async function requireWithdrawalIdentityAvailability(clientId, settings, read = readWithdrawalIdentityAvailability) {
    if (settings.withdrawalIdentityEnabled !== true) return;
    const availability = await read(clientId);
    const unavailable = withdrawalIdentityServiceIds.filter(id => settings.withdrawalIdentityServices[id] && availability[id]?.available !== true);
    if (unavailable.length) {
        throw Object.assign(new Error("No están contratados o configurados para esta empresa: " +
            unavailable.map(id => withdrawalIdentityServiceLabels[id]).join(", ") + ". Revisa los servicios independientes en Enterprise."), {
            status: 400, code: "WITHDRAWAL_IDENTITY_SERVICE_UNAVAILABLE", details: { services: unavailable }
        });
    }
}