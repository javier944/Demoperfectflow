import { generateInfrastructureSecrets } from "../services/infrastructureSecrets.service.js";
import { recordAudit } from "../services/audit.service.js";

export const createInfrastructureSecrets = async (req, res, next) => {
    try {
        const { environment, purpose } = req.body || {};
        const data = generateInfrastructureSecrets(environment, purpose);
        await recordAudit({
            req,
            action: "infrastructure_secrets_generated",
            target: environment,
            details: { purpose, projects: Object.keys(data.projects) }
        });
        res.set("Cache-Control", "no-store");
        return res.status(201).json({
            success: true,
            code: "INFRASTRUCTURE_SECRETS_GENERATED",
            message: "Claves nuevas generadas. No se han instalado ni reemplazado las anteriores.",
            data,
            requestId: req.requestId
        });
    } catch (error) {
        if (error.code === "INVALID_SECRET_SELECTION") {
            return res.status(400).json({ success: false, code: error.code, message: error.message, data: null, requestId: req.requestId });
        }
        console.error("INFRASTRUCTURE_SECRET_GENERATION_FAILED", { requestId: req.requestId, name: error.name });
        return res.status(500).json({ success: false, code: "INTERNAL_ERROR", message: "No fue posible generar las claves.", data: null, requestId: req.requestId });
    }
};
