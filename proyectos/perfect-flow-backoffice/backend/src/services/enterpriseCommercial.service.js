import { readUpstreamResponse } from "../utils/upstreamResponse.js";
import { getCloudRunHeaders } from "../utils/cloudRunIdentity.js";
import { validateReportDateRange } from "../utils/ReportDateRange.js";
import { validateServiceUrl } from "../utils/serviceUrl.js";

/**
 * Obtiene la configuración utilizada por el servicio.
 */
const settings = () => {
    return {
        url: (process.env.ENTERPRISE_REPORTING_URL || "http://127.0.0.1:4010").replace(/\/+$/, ""),
        secret: process.env.ENTERPRISE_REPORTING_SECRET || "",
        clientId: process.env.BACKOFFICE_CLIENT_ID || ""
    };
};

/**
 * Llama al canal comercial de Enterprise con la autenticación del backend.
 */
export const commercialRequest = async (resource, params = {}) => {
    const {
        url,
        secret,
        clientId
    } = settings();
    if (secret.length < 32) {
        const commercialChannelNotConfiguredError = new Error("Configura el canal comercial de Enterprise para este Backoffice.");
        commercialChannelNotConfiguredError.status = 503;
        commercialChannelNotConfiguredError.code = "COMMERCIAL_CHANNEL_NOT_CONFIGURED";
        throw commercialChannelNotConfiguredError;
    }
    if (!/^[a-zA-Z0-9._:-]{1,120}$/.test(clientId)) {
        const tenantNotConfiguredError = new Error("El comercio no está configurado.");
        tenantNotConfiguredError.status = 503;
        tenantNotConfiguredError.code = "TENANT_NOT_CONFIGURED";
        throw tenantNotConfiguredError;
    }
    try {
        validateServiceUrl(url, "ENTERPRISE_REPORTING_URL");
    } catch (error) {
        error.status = 503;
        error.code = "COMMERCIAL_HTTPS_REQUIRED";
        throw error;
    }
    const query = new URLSearchParams(params).toString();
    let response;
    try {
        const identityHeaders = await getCloudRunHeaders(url);
        const headers = Object.assign(
            { "X-Enterprise-Reporting-Secret": secret, Accept: "application/json" },
            identityHeaders,
        );
        response = await fetch(
            `${url}/internal/commercial/clients/${encodeURIComponent(clientId)}/${resource}${query ? `?${query}` : ""}`,
            {
                headers,
                redirect: "error",
                signal: AbortSignal.timeout(15000)
            },
        );
    } catch (error) {
        const label = resource === "limits" ? "la cuota de usuarios" : resource === "account" ? "el estado de cuenta" : "los importes comerciales";
        const timeout = error.name === "TimeoutError" || error.name === "AbortError";
        const operationError = new Error(`No se pudo consultar ${label} en Enterprise${timeout ? ": tiempo de espera agotado" : ""}.`);
        operationError.status = 503;
        operationError.code = timeout ? "COMMERCIAL_SERVICE_TIMEOUT" : "COMMERCIAL_SERVICE_UNAVAILABLE";
        throw operationError;
    }
    const body = await readUpstreamResponse(response, "cuenta comercial");
    if (!body.data || typeof body.data !== "object" || body.data instanceof Array) {
        const upstreamInvalidResponseError = new Error("Enterprise no devolvió los datos comerciales esperados.");
        upstreamInvalidResponseError.status = 502;
        upstreamInvalidResponseError.code = "UPSTREAM_INVALID_RESPONSE";
        throw upstreamInvalidResponseError;
    }
    return body.data;
};

/**
 * Solicita a Enterprise la facturación del comercio configurado.
 */
export const getClientBilling = async (query = {}) => {
    const {
        startDate,
        endDate
    } = validateReportDateRange(query.startDate, query.endDate);
    if (!startDate || !endDate) {
        const billingPeriodRequiredError = new Error("Elige un período de hasta 31 días.");
        billingPeriodRequiredError.status = 400;
        billingPeriodRequiredError.code = "BILLING_PERIOD_REQUIRED";
        throw billingPeriodRequiredError;
    }
    const filters = {};
    for (const field of ["websiteUsernameId", "eventType", "paymentProcessor", "status"]) {
        if (typeof query[field] === "string" && query[field].trim()) {
            filters[field] = query[field].trim();
        }
    }
    return commercialRequest("billing", {
        startDate,
        endDate,
        ...filters
    });
};

/**
 * Consulta el máximo de usuarios permitido para el comercio.
 */
export const getUserLimit = () => {
    return commercialRequest("limits");
};

/** Solo lectura: el comercio no puede emitir documentos ni registrar pagos. */
export const getAccountStatement = () => {
    return commercialRequest("account");
};
