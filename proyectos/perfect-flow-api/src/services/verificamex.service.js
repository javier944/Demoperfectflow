import { confirmedConnectionNotSent } from "../utils/bankProviderPolicy.js";
const BASE_URL = "https://api.verificamex.com/identity/v1/penny-tests";

/** Comprueba presencia de la credencial. No escribe .env, no consulta al proveedor y no muestra el secreto. */
export const assertVerificamexConfigured = () => {
    if (!process.env.VERIFICAMEX_API_KEY?.trim()) {
        const error = new Error("Falta VERIFICAMEX_API_KEY en el entorno de PerfectFlow API.");
        error.code = "VERIFICAMEX_NOT_CONFIGURED";
        error.status = 503;
        error.reconciliationRequired = false;
        error.providerResponded = false;
        throw error;
    }
};

/** Ejecuta una sola solicitud. La consulta GET no puede transformarse en un POST de recuperación. */
const requestVerificamex = async (url, method, body, timeoutSeconds) => {
    assertVerificamexConfigured();
    const headers = {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.VERIFICAMEX_API_KEY.trim()}`
    };
    if (method === "GET") {
        headers["Cache-Control"] = "no-cache, no-store, max-age=0";
        headers.Pragma = "no-cache";
    }
    let response;
    try {
        response = await fetch(url, {
            method,
            headers,
            ...(body === undefined ? {} : {
                body: JSON.stringify(body)
            }),
            signal: AbortSignal.timeout(timeoutSeconds * 1000),
            redirect: "error",
            cache: "no-store"
        });
    } catch (cause) {
        const notSent = confirmedConnectionNotSent(cause);
        const timeout = ["TimeoutError", "AbortError"].includes(cause.name);
        const error = new Error(timeout ? "El servicio bancario no respondió dentro del tiempo configurado." : "No fue posible completar la comunicación con el servicio bancario.", {
            cause
        });
        error.code = notSent ? "VERIFICAMEX_CONNECTION_NOT_SENT" : timeout ? "VERIFICAMEX_TIMEOUT" : "VERIFICAMEX_NETWORK_ERROR";
        error.status = 502;
        error.providerResponded = false;
        error.requestNotSentConfirmed = notSent;
        error.reconciliationRequired = !notSent;
        throw error;
    }
    if (!response.ok) {
        const error = new Error(`El servicio bancario respondió HTTP ${response.status}.`);
        error.code = "VERIFICAMEX_HTTP_ERROR";
        error.status = 502;
        error.providerResponded = true;
        error.providerHttpStatus = response.status;
        // Un HTTP no-2xx por sí solo no demuestra que no se creó una operación.
        error.reconciliationRequired = true;
        throw error;
    }
    let payload;
    try {
        if (!(response.headers.get("content-type") || "").toLowerCase().includes("json")) throw new Error("Content-Type inválido");
        payload = await response.json();
        const data = payload?.data || payload;
        if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Body inválido");
        const trackingCode = data.uuid || data.trackingCode || data.id;
        if (method === "POST" && (typeof trackingCode !== "string" || !trackingCode.trim())) throw new Error("Falta trackingCode");
        if (method === "GET" && (typeof data.status !== "string" || !data.status.trim())) throw new Error("Falta estado");
    } catch (cause) {
        const error = new Error("El servicio bancario respondió, pero el contenido no permite confirmar la operación.", {
            cause
        });
        error.code = "VERIFICAMEX_INVALID_RESPONSE";
        error.status = 502;
        error.providerResponded = true;
        error.providerHttpStatus = response.status;
        error.reconciliationRequired = true;
        throw error;
    }
    return payload;
};

/** Crea un Penny Test con el mismo body de la integración anterior: { query: CLABE }. */
export const createVerificamexValidation = async (clabe, parameters = {}) => {
    if (!/^\d{18}$/.test(clabe || "")) {
        const error = new Error("La CLABE debe tener 18 dígitos.");
        error.status = 400;
        error.code = "INVALID_CLABE";
        error.reconciliationRequired = false;
        throw error;
    }
    return requestVerificamex(BASE_URL, "POST", {
        query: clabe,
        ...(process.env.VERIFICAMEX_WEBHOOK_URL?.trim() ? { webhook: process.env.VERIFICAMEX_WEBHOOK_URL.trim() } : {})
    }, parameters.timeoutSeconds || 15);
};

/** Recupera el resultado del UUID existente con autenticación, sin confiar en un body recibido por webhook. */
export const getVerificamexValidation = async (trackingCode, parameters = {}) => {
    if (typeof trackingCode !== "string" || !trackingCode.trim() || trackingCode.length > 200) {
        const error = new Error("El identificador de seguimiento no es válido.");
        error.status = 400;
        error.code = "TRACKING_CODE_REQUIRED";
        throw error;
    }
    return requestVerificamex(`${BASE_URL}/${encodeURIComponent(trackingCode)}?_t=${Date.now()}`, "GET", undefined, parameters.timeoutSeconds || 15);
};

/** Normaliza únicamente evidencia de la respuesta autenticada. CURP no se utiliza como RFC. */
export const normalizeVerificamexEvidence = payload => {
    const data = payload?.data || payload || {};
    const text = value => typeof value === "string" ? value.trim() : "";
    const fiscalValue = text(data.rfc_curp_receiver || data.taxId).toUpperCase();
    return {
        trackingCode: text(data.uuid || data.trackingCode || data.id),
        clabe: text(data.query),
        beneficiaryName: text(data.name_receiver || data.beneficiaryName),
        taxId: /^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/.test(fiscalValue) ? fiscalValue : null,
        bankName: text(data.bank_name || data.bankName) || null,
        status: text(data.status).toUpperCase()
    };
};
