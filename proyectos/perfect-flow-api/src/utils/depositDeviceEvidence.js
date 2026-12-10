import { isIP } from "node:net";

const invalid = (code, message) => Object.assign(new Error(message), { status: 400, code });

const isPresent = value => value !== undefined && value !== null && (typeof value !== "string" || value.trim() !== "");

const normalizeIp = value => {
    if (typeof value !== "string" || !isIP(value.trim())) {
        throw invalid("INVALID_CLIENT_IP", "Indica una dirección IPv4 o IPv6 válida.");
    }
    const raw = value.trim();
    return isIP(raw) === 6 ? new URL("http://[" + raw + "]").hostname.slice(1, -1) : raw;
};

/**
 * IP de juego declarada por el backend autenticado del comercio en depósitos y retiros.
 * Exige gameIp (o su alias clientIp) como dirección IPv4 o IPv6 válida.
 */
export function normalizeDepositDeviceEvidence(body = {}, { required = true } = {}) {
    const hasGameIp = isPresent(body?.gameIp);
    const hasClientIp = isPresent(body?.clientIp);

    if (hasGameIp && hasClientIp && normalizeIp(body.gameIp) !== normalizeIp(body.clientIp)) {
        throw invalid("IP_EVIDENCE_CONFLICT", "Envía una sola IP de juego.");
    }

    const rawIp = hasGameIp ? body.gameIp : hasClientIp ? body.clientIp : null;
    if (rawIp === null) {
        if (required) {
            throw invalid("GAME_IP_REQUIRED", "Debes enviar gameIp con una dirección IPv4 o IPv6 válida.");
        }
        return {};
    }

    return { clientIp: normalizeIp(rawIp) };
}

/**
 * IP de registro del titular en el comercio (independiente de gameIp en depósitos y retiros).
 * Exige registrationIp como dirección IPv4 o IPv6 válida.
 */
export function normalizeRegistrationEvidence(body = {}, { required = true } = {}) {
    if (!isPresent(body?.registrationIp)) {
        if (required) {
            throw invalid("REGISTRATION_IP_REQUIRED", "Debes enviar registrationIp con una dirección IPv4 o IPv6 válida.");
        }
        return {};
    }

    return { registrationIp: normalizeIp(body.registrationIp) };
}
