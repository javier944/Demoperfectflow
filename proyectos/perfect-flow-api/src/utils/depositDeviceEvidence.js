import { isIP } from "node:net";

const invalid = (code, message) => Object.assign(new Error(message), { status: 400, code });

/** MAC de 48 bits aportada por el comercio; no es el identificador de aplicación. */
function normalizeDeviceMac(value) {
    if (value === undefined || value === null || typeof value === "string" && !value.trim()) return null;
    if (typeof value !== "string" || !/^(?:[A-F0-9]{12}|[A-F0-9]{2}(?::[A-F0-9]{2}){5}|[A-F0-9]{2}(?:-[A-F0-9]{2}){5})$/i.test(value.trim()))
        throw invalid("INVALID_DEVICE_MAC", "Indica una MAC de dispositivo unicast válida (48 bits), o null.");
    const compact = value.trim().replace(/[:-]/g, "").toUpperCase();
    // No correlacionar direcciones vacías, broadcast o multicast como dispositivos.
    if (["000000000000", "020000000000"].includes(compact) || parseInt(compact.slice(0, 2), 16) % 2 !== 0)
        throw invalid("INVALID_DEVICE_MAC", "Indica una MAC de dispositivo unicast válida (48 bits), o null.");
    return compact.match(/.{2}/g).join(":");
}

/** Datos opcionales declarados por el backend autenticado del comercio. No se consulta hardware. */
export function normalizeDepositDeviceEvidence(body = {}) {
    const result = {};
    const present = value => value !== undefined && value !== null && value !== "";
    const normalizeIp = value => {
        if (typeof value !== "string" || !isIP(value.trim())) throw invalid("INVALID_CLIENT_IP", "Indica una dirección IPv4 o IPv6 válida.");
        const raw = value.trim();
        return isIP(raw) === 6 ? new URL("http://[" + raw + "]").hostname.slice(1, -1) : raw;
    };
    if (present(body.gameIp) && present(body.clientIp) && normalizeIp(body.gameIp) !== normalizeIp(body.clientIp))
        throw invalid("IP_EVIDENCE_CONFLICT", "Envía una sola IP de juego.");
    body = { ...body, clientIp: present(body.gameIp) ? body.gameIp : body.clientIp };
    if (body.deviceId !== undefined && body.deviceId !== null && body.deviceId !== "") {
        if (typeof body.deviceId !== "string" || !/^[A-Za-z0-9._-]{8,128}$/.test(body.deviceId.trim()))
            throw invalid("INVALID_DEVICE_ID", "deviceId debe ser un identificador de aplicación opaco de 8 a 128 caracteres, o null.");
        result.deviceId = body.deviceId.trim();
    }
    if (present(body.clientIp)) result.clientIp = normalizeIp(body.clientIp);
    const mac = normalizeDeviceMac(body.deviceMac);
    if (mac) result.deviceMac = mac;
    return result;
}


/** El registro del titular es independiente de la dirección de juego de cada depósito. */
export function normalizeRegistrationEvidence(body = {}) {
    const data = normalizeDepositDeviceEvidence({ deviceId: body.registrationDeviceId, clientIp: body.registrationIp, deviceMac: body.registrationDeviceMac });
    return { ...(data.deviceId && { registrationDeviceId: data.deviceId }), ...(data.clientIp && { registrationIp: data.clientIp }),
        ...(data.deviceMac && { registrationDeviceMac: data.deviceMac }) };
}
