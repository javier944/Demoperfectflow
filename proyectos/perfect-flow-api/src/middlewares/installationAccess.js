import fs from "node:fs";
import path from "node:path";
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";

/** Credencial de corta duración exclusiva de instalación. Se compara fuera de las credenciales del comercio. */
export function installationAccess(token, expiresAt) {
    const digest = value => createHash("sha256").update(value).digest();
    return (req, res, next) => {
        res.set("Cache-Control", "no-store");
        res.set("Referrer-Policy", "no-referrer");
        const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
        const provided = req.get("X-Installation-Token") || "";
        if (!local || req.get("Origin") || req.get("Forwarded") || req.get("X-Forwarded-For") || !token || Date.now() >= expiresAt || !timingSafeEqual(digest(provided), digest(token))) {
            const response = {
                success: false,
                code: "INSTALLATION_FORBIDDEN",
                message: "Accede desde la máquina de la API con la credencial de instalación vigente.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(403).json(response);
        }
        next();
    };
}
let authorize = installationAccess("", 0);
/** Permite la operación de instalación después de validar su procedencia y credencial. */
export const requireInstallationAccess = (req, res, next) => {
    return authorize(req, res, next);
};

/** El operador local obtiene la credencial sin usar el secreto global. Nunca se incluye en los informes HTTP. */
export function enableInstallationAccess(api) {
    const token = randomBytes(32).toString("hex");
    const directory = path.join(api, ".perfectflow-installation");
    fs.mkdirSync(directory, {
        recursive: true,
        mode: 0o700
    });
    const file = path.join(directory, "access-token");
    const temp = file + "." + randomBytes(8).toString("hex");
    fs.writeFileSync(temp, token, {
        flag: "wx",
        mode: 0o600
    });
    fs.renameSync(temp, file);
    authorize = installationAccess(token, Date.now() + 15 * 60_000);
    console.info("API privada de instalación disponible durante 15 minutos. Usa npm run secrets:list y npm run secrets:complete.");
    if (process.stdout.isTTY) console.info("X-Installation-Token:", token);
    process.once("exit", () => {
        try {
            if (fs.readFileSync(file, "utf8") === token) fs.unlinkSync(file);
        } catch {}
    });
}
