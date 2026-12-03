import { isIP } from "node:net";

/** MAC declarada exclusivamente por el comercio. El navegador no puede obtenerla. */
export const normalizeDemoMac = value => {
    if (typeof value !== "string") return null;
    const text = value.trim();
    if (!/^(?:[0-9a-f]{12}|(?:[0-9a-f]{2}:){5}[0-9a-f]{2}|(?:[0-9a-f]{2}-){5}[0-9a-f]{2})$/i.test(text)) return null;
    const hex = text.replace(/[:-]/g, "").toUpperCase();
    if (hex === "000000000000" || hex === "FFFFFFFFFFFF" || hex === "020000000000" || (parseInt(hex.slice(0, 2), 16) & 1)) return null;
    return hex.match(/.{2}/g).join(":");
};

/** IP observada por el servidor; Express sólo interpreta proxies configurados explícitamente. */
export const demoDeviceEvidence = req => {
    const ip = req?.ip;
    const id = req?.get?.("X-Demo-Device-Id");
    const mac = normalizeDemoMac(req?.demoScenario?.deviceMac);
    return { ...(typeof ip === "string" && isIP(ip) && { gameIp: ip }),
        ...(typeof id === "string" && /^[A-Za-z0-9._-]{8,128}$/.test(id) && { deviceId: id }),
        ...(mac && { deviceMac: mac }) };
};

export const demoRegistrationEvidence = req => {
    const observed = demoDeviceEvidence(req);
    const mac = normalizeDemoMac(req?.demoScenario?.registrationDeviceMac);
    return { ...(observed.gameIp && { registrationIp: observed.gameIp }),
        ...(observed.deviceId && { registrationDeviceId: observed.deviceId }),
        ...(mac && { registrationDeviceMac: mac }) };
};