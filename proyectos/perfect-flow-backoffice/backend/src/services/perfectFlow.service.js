import { readUpstreamResponse } from "../utils/upstreamResponse.js";
import { getCloudRunHeaders } from "../utils/cloudRunIdentity.js";
/** Envía solicitudes autenticadas a Perfect Flow y normaliza los errores del canal interno. */
import { PERFECT_FLOW_URL, BRIDGE_SECRET } from "../config/index.js";
const CLIENT_ID = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();

// El servidor fija el secreto y el comercio; nunca toma estas credenciales del navegador.

/**
 * Envía la solicitud a Perfect Flow usando la autenticación del backend.
 */
export const callPerfectFlow = async (path, {
    method = "GET",
    body,
    timeoutMs = 12000,
    extraHeaders = {}
} = {}) => {
    const clientId = String(process.env.BACKOFFICE_CLIENT_ID || CLIENT_ID || "").trim();
    const bridgeSecret = process.env.BACKOFFICE_CLIENT_BRIDGE_SECRET || process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET || BRIDGE_SECRET;
    const baseUrl = (process.env.PERFECT_FLOW_INTERNAL_URL || PERFECT_FLOW_URL || "http://127.0.0.1:4000").replace(/\/+$/, "");
    if (!clientId || !/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
        const tenantNotConfiguredError = new Error("No hay un comercio configurado para este Backoffice.");
        tenantNotConfiguredError.status = 503;
        tenantNotConfiguredError.code = "TENANT_NOT_CONFIGURED";
        throw tenantNotConfiguredError;
    }
    let response;
    try {
        const headers = Object.assign(
            {
                "Content-Type": "application/json",
                "X-Backoffice-Secret": bridgeSecret,
                "X-Backoffice-Client-Id": clientId
            },
            extraHeaders,
            await getCloudRunHeaders(baseUrl),
        );
        response = await fetch(
            `${baseUrl}/internal/backoffice${path}`,
            Object.assign(
                {},
                { method, headers },
                body === undefined ? {} : {
                    body: JSON.stringify(body)
                },
                {
                    redirect: "error",
                    signal: AbortSignal.timeout(timeoutMs)
                },
            ),
        );
    } catch (error) {
        console.error(
            "BACKOFFICE_TRANSPORT_ERROR",
            {
                method,
                path: path.startsWith("/pld/") ? "/pld/[private]" : path.startsWith("/identity-corrections/") ? "/identity-corrections/[private]" : path,
                causeCode: error.cause?.code
            },
        );
        const perfectFlowUnavailableError = new Error("Perfect Flow API no responde al Backoffice.");
        perfectFlowUnavailableError.status = 502;
        perfectFlowUnavailableError.code = "PERFECT_FLOW_UNAVAILABLE";
        throw perfectFlowUnavailableError;
    }
    const content = await readUpstreamResponse(response, "Perfect Flow");
    return content;
};
