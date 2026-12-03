import MerchantCompany from "../models/MerchantCompany.js";
import { resolveDeployment } from "./merchantDeployment.service.js";
import MerchantBackofficeSecret from "../models/MerchantBackofficeSecret.js";
import { readUpstreamResponse } from "../utils/upstreamResponse.js";
/** Comprueba empresa y secreto cifrado antes de aprovisionar el Backoffice del comercio. */

import { decryptBackofficeSecret } from "./backofficeSecrets.service.js";

/**
 * Comprueba el formato del identificador de comercio.
 */
const validClientId = value => {
    return /^[A-Za-z0-9._:-]{1,120}$/.test(value);
};

/**
 * Destinos aprobados por infraestructura, definidos SOLO en el .env de Enterprise.
 * Ejemplo: {"1":"http://127.0.0.1:4001", "2":"https://bo-2.interno.example"}
 * No se acepta ninguna URL desde el navegador, evitando SSRF arbitrario.
 */
export const getConfiguredBackofficeUrl = clientId => {
    let targets;
    try {
        targets = JSON.parse(process.env.BACKOFFICE_PROVISIONING_TARGETS_JSON || "{}");
    } catch {
        const backofficeTargetsInvalidError = new Error("BACKOFFICE_PROVISIONING_TARGETS_JSON debe contener JSON válido.");
        backofficeTargetsInvalidError.status = 503;
        backofficeTargetsInvalidError.code = "BACKOFFICE_TARGETS_INVALID";
        throw backofficeTargetsInvalidError;
    }
    if (!targets || typeof targets !== "object" || targets instanceof Array) {
        const backofficeTargetsInvalidError = new Error("La configuración de destinos del Backoffice no es válida.");
        backofficeTargetsInvalidError.status = 503;
        backofficeTargetsInvalidError.code = "BACKOFFICE_TARGETS_INVALID";
        throw backofficeTargetsInvalidError;
    }
    const raw = targets[clientId];
    if (typeof raw !== "string" || !raw) {
        const backofficeTargetNotConfiguredError = new Error(`Configura la URL privada del Backoffice para el comercio ${clientId} en Enterprise.`);
        backofficeTargetNotConfiguredError.status = 503;
        backofficeTargetNotConfiguredError.code = "BACKOFFICE_TARGET_NOT_CONFIGURED";
        throw backofficeTargetNotConfiguredError;
    }
    let url;
    try {
        url = new URL(raw);
    } catch {
        const backofficeTargetInvalidError = new Error("La URL privada del Backoffice no es válida.");
        backofficeTargetInvalidError.status = 503;
        backofficeTargetInvalidError.code = "BACKOFFICE_TARGET_INVALID";
        throw backofficeTargetInvalidError;
    }
    const localHosts = ["localhost", "127.0.0.1", "[::1]"];
    const localHttp = url.protocol === "http:" && localHosts.includes(url.hostname);
    const secureHttps = url.protocol === "https:";
    if (!localHttp && !secureHttps ||
        url.username ||
        url.password ||
        url.pathname !== "/" ||
        url.search ||
        url.hash) {
        const backofficeTargetInvalidError = new Error("El Backoffice debe usar HTTPS o HTTP local, sin ruta ni credenciales.");
        backofficeTargetInvalidError.status = 503;
        backofficeTargetInvalidError.code = "BACKOFFICE_TARGET_INVALID";
        throw backofficeTargetInvalidError;
    }
    return url.origin;
};

/**
 * Recupera el secreto del comercio ya provisionado y activo, sin devolverlo al frontend.
 * La misma clave se instala una vez en el Backoffice de ese clientId.
 */
const getCompanyProvisioning = async clientId => {
    if (!validClientId(clientId)) {
        const invalidClientError = new Error("clientId incorrecto.");
        invalidClientError.status = 400;
        invalidClientError.code = "INVALID_CLIENT";
        throw invalidClientError;
    }
    const company = await MerchantCompany.findOne({
        clientId,
        active: true
    }).lean();
    if (!company) {
        const companyNotFoundError = new Error("Comercio inexistente o suspendido.");
        companyNotFoundError.status = 404;
        companyNotFoundError.code = "COMPANY_NOT_FOUND";
        throw companyNotFoundError;
    }
    const stored = await MerchantBackofficeSecret.findOne({
        clientId
    }).lean();
    if (!stored?.bridgeSecret || stored.bridgeStatus === "revoked") {
        const backofficeSecretUnavailableError = new Error("Genera un secreto para este Backoffice y asegúrate de que no esté revocado.");
        backofficeSecretUnavailableError.status = 409;
        backofficeSecretUnavailableError.code = "BACKOFFICE_SECRET_UNAVAILABLE";
        throw backofficeSecretUnavailableError;
    }
    // Crear la cuenta del Backoffice NO depende de que Perfect Flow API (4000)
    // ya haya activado el mismo secreto para consultar datos operativos.
    // La autenticación real contra Backoffice exige que esté instalado allí.
    return decryptBackofficeSecret(stored.bridgeSecret);
};

/**
 * Realiza la solicitud autenticada al Backoffice del comercio.
 */
export const callCompanyBackoffice = async ({
    clientId,
    method = "GET",
    body,
    operator
}) => {
    const deployment = await resolveDeployment(clientId);
    if (deployment && !deployment.backofficeUrl) throw Object.assign(new Error("Este comercio no tiene Backoffice configurado."), { status: 503, code: "BACKOFFICE_TARGET_NOT_CONFIGURED" });
    const url = deployment ? deployment.backofficeUrl : getConfiguredBackofficeUrl(clientId);
    const secret = await getCompanyProvisioning(clientId);
    let response;
    try {
        response = await fetch(
            `${url}/internal/enterprise/superadmin${method === "GET" ? `?clientId=${encodeURIComponent(clientId)}` : ""}`,
            Object.assign(
                {},
                {
                    method,
                    headers: {
                        "Content-Type": "application/json",
                        "X-Backoffice-Secret": secret,
                        "X-Enterprise-Operator": operator || "enterprise"
                    }
                },
                body === undefined ? {} : {
                    body: JSON.stringify({
                        clientId,
                        ...body
                    })
                },
                {
                    signal: AbortSignal.timeout(12000),
                    redirect: "error"
                },
            ),
        );
    } catch (error) {
        console.error(
            "BACKOFFICE_PROVISIONING_UNAVAILABLE",
            {
                clientId,
                code: error.cause?.code || error.name
            },
        );
        const backofficeUnavailableError = new Error("El Backoffice del comercio no responde. Comprueba su URL y que esté iniciado.");
        backofficeUnavailableError.status = 502;
        backofficeUnavailableError.code = "BACKOFFICE_UNAVAILABLE";
        throw backofficeUnavailableError;
    }
    const data = await readUpstreamResponse(response, "aprovisionamiento Backoffice");
    return data;
};
