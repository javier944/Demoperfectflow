import { isIP } from "node:net";

const resolveDemoIp = req => {
    const raw = typeof req?.ip === "string" ? req.ip.trim() : "";
    const cleaned = raw.startsWith("::ffff:") ? raw.slice(7) : raw;
    if (cleaned && isIP(cleaned)) return cleaned;
    return "127.0.0.1";
};

/** IP de juego observada por el servidor; Express sólo interpreta proxies configurados explícitamente. */
export const demoDeviceEvidence = req => ({
    gameIp: resolveDemoIp(req)
});

/** IP de registro observada por el servidor para el alta del perfil. */
export const demoRegistrationEvidence = req => ({
    registrationIp: resolveDemoIp(req)
});
