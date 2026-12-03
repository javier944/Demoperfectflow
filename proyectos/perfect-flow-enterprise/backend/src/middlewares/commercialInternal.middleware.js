import { createHash, timingSafeEqual } from "node:crypto";
import MerchantCompany from "../models/MerchantCompany.js";
import MerchantBackofficeSecret from "../models/MerchantBackofficeSecret.js";

/** Autoriza únicamente a los backends que conocen la credencial del canal comercial. */
export const verifyInternalSecret = (req, res, next) => {
    try {
        const expected = process.env.ENTERPRISE_REPORTING_SECRET || "";
        const provided = req.get("X-Enterprise-Reporting-Secret") || "";
        if (expected.length < 32) {
            return res.status(503).json({
                success: false,
                code: "COMMERCIAL_CHANNEL_DISABLED",
                message: "El canal comercial de Enterprise no está configurado.",
                data: null,
                requestId: req.requestId
            });
        }
        const expectedDigest = createHash("sha256").update(expected).digest();
        const providedDigest = createHash("sha256").update(provided).digest();
        if (!provided || !timingSafeEqual(expectedDigest, providedDigest)) {
            return res.status(401).json({
                success: false,
                code: "INVALID_COMMERCIAL_CHANNEL",
                message: "Acceso interno no autorizado.",
                data: null,
                requestId: req.requestId
            });
        }
        return next();
    } catch (error) {
        console.error(
            "COMMERCIAL_CHANNEL_CHECK_FAILED",
            {
                requestId: req.requestId,
                name: error.name
            },
        );
        return res.status(500).json({
            success: false,
            code: "INTERNAL_ERROR",
            message: "No fue posible comprobar el acceso al canal comercial.",
            data: null,
            requestId: req.requestId
        });
    }
};

/** Limita el canal de reportes a la credencial emitida para el comercio de la ruta. */
export const verifyClientReportingSecret = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId || "");
        const provided = req.get("X-Enterprise-Reporting-Secret") || "";
        const invalid = () => res.status(401).json({ success: false, code: "INVALID_COMMERCIAL_CHANNEL", message: "Acceso interno no autorizado.", data: null, requestId: req.requestId });
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId) || !provided) return invalid();
        const [company, record] = await Promise.all([
            MerchantCompany.findOne({ clientId, active: true }).select("_id").lean(),
            MerchantBackofficeSecret.findOne({ clientId }).select("reportingSecretHash bridgeStatus").lean()
        ]);
        if (!company || !record || record.bridgeStatus === "revoked") return invalid();
        // Compatibilidad temporal de instalaciones anteriores hasta renovar su paquete.
        if (!record.reportingSecretHash) return verifyInternalSecret(req, res, next);
        if (!/^[a-f0-9]{64}$/i.test(record.reportingSecretHash)) return invalid();
        const stored = Buffer.from(record.reportingSecretHash, "hex");
        const digest = createHash("sha256").update(provided).digest();
        if (!timingSafeEqual(stored, digest)) return invalid();
        return next();
    } catch (error) {
        console.error("CLIENT_REPORTING_AUTH_FAILED", { requestId: req.requestId, name: error.name });
        return res.status(503).json({ success: false, code: "COMMERCIAL_CHANNEL_UNAVAILABLE", message: "No fue posible comprobar el canal comercial.", data: null, requestId: req.requestId });
    }
};
