import { readUpstreamResponse } from "../utils/upstreamResponse.js";
/** Envía solicitudes autenticadas a Perfect Flow y normaliza los errores del canal interno. */
import { PERFECT_FLOW_URL, BRIDGE_SECRET } from "../config/index.js";
import { resolveDeployment } from "./merchantDeployment.service.js";
import { decryptBackofficeSecret } from "./backofficeSecrets.service.js";

// Las credenciales de infraestructura permanecen en el backend; no se registran cuerpos ni encabezados privados.

/** Solicita a Google el token de identidad para invocar la API privada desde Cloud Run. */
const getCloudRunHeaders = async apiUrl => {
    if (!process.env.K_SERVICE) return {};

    const destination = new URL(apiUrl);
    if (destination.protocol !== "https:" || !destination.hostname.endsWith(".run.app")) return {};

    const identityUrl = new URL(
        "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity",
    );
    const audience = `https://${destination.hostname.replace(/^.+?---/, "")}`;
    identityUrl.searchParams.set("audience", audience);
    const identityResponse = await fetch(identityUrl, {
        headers: { "Metadata-Flavor": "Google" },
        redirect: "error",
        signal: AbortSignal.timeout(3000),
    });
    if (!identityResponse.ok) throw new Error("Cloud Run rechazó la solicitud de identidad.");

    const identityToken = (await identityResponse.text()).trim();
    if (!identityToken) throw new Error("Cloud Run devolvió un token de identidad vacío.");
    return { "X-Serverless-Authorization": `Bearer ${identityToken}` };
};

/**
 * Envía la solicitud a Perfect Flow usando la autenticación del backend.
 */
export const callPerfectFlow = async (path, {
    method = "GET",
    body,
    clientId
} = {}) => {
    // Los contratos existentes contienen clientId en la ruta, query o body.
    if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) throw new Error("Ruta interna incorrecta.");
    const relative = new URL(path, "http://localhost");
    const segment = /^\/(?:credentials|bridge-credentials)\/([^/]+)$/.exec(relative.pathname)?.[1];
    const ids = [clientId, body?.clientId, relative.searchParams.get("clientId"), segment && decodeURIComponent(segment)].filter(value => value !== null && value !== undefined && value !== "");
    if (ids.some(value => typeof value !== "string") || new Set(ids).size > 1) throw Object.assign(new Error("Los identificadores del comercio no coinciden."), { status: 400, code: "DEPLOYMENT_CLIENT_MISMATCH" });
    const record = await resolveDeployment(ids[0]);
    if (record && (!record.apiUrl || !record.infrastructureSecret)) {
        const incomplete = new Error("La configuración del despliegue del comercio está incompleta.");
        incomplete.status = 503;
        incomplete.code = "DEPLOYMENT_INCOMPLETE";
        throw incomplete;
    }
    const apiUrl = record ? record.apiUrl : PERFECT_FLOW_URL;
    const secret = record ? decryptBackofficeSecret(record.infrastructureSecret) : BRIDGE_SECRET;
    const url = apiUrl + "/internal/backoffice" + relative.pathname + relative.search;
    let response;
    try {
        const headers = Object.assign(
            {
                "Content-Type": "application/json",
                "X-Backoffice-Secret": secret
            },
            await getCloudRunHeaders(apiUrl),
        );
        response = await fetch(
            url,
            Object.assign(
                {},
                { method, headers },
                body === undefined ? {} : {
                    body: JSON.stringify(body)
                },
                {
                    redirect: "error",
                    signal: AbortSignal.timeout(12000)
                },
            ),
        );
    } catch (error) {
        console.error(
            "PERFECT_FLOW_TRANSPORT_ERROR",
            {
                path,
                method,
                causeCode: error.cause?.code
            },
        );
        const perfectFlowUnavailableError = new Error("Perfect Flow API no respondió. Comprueba PERFECT_FLOW_INTERNAL_URL y el acceso del servicio.");
        perfectFlowUnavailableError.status = 502;
        perfectFlowUnavailableError.code = "PERFECT_FLOW_UNAVAILABLE";
        throw perfectFlowUnavailableError;
    }
    const content = await readUpstreamResponse(response, "Perfect Flow");
    return content;
};
