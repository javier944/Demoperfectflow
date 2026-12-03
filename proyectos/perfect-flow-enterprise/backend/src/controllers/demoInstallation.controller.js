import { createHash } from "node:crypto";
import MerchantCompany from "../models/MerchantCompany.js";
import { deploymentEnvironment, findDeployment } from "../services/merchantDeployment.service.js";
import { issueCompanyApiCredential } from "../services/companyCredential.service.js";
import { recordAudit } from "../services/audit.service.js";
import { DEMO_CLIENT_ID, validateDemoInstallation, buildDemoInstallation } from "../services/demoInstallation.service.js";

/** Consulta el estado de registro y despliegue del cliente 1 para la instalación Demo. */
export const getDemoInstallation = async (req, res) => {
    try {
        const company = await MerchantCompany.findOne({ clientId: DEMO_CLIENT_ID }).lean();
        const deployment = company?.active ? await findDeployment(DEMO_CLIENT_ID) : null;
        return res.status(200).json({
            success: true,
            code: "DEMO_INSTALLATION_STATUS",
            data: {
                clientId: DEMO_CLIENT_ID,
                environment: deploymentEnvironment(),
                registered: Boolean(company?.active),
                configured: Boolean(deployment),
                apiUrl: deployment?.apiUrl || "",
                credentialStatus: company?.credentialStatus || "not_issued"
            },
            requestId: req.requestId
        });
    } catch (error) {
        const status = Number.isInteger(error.status) ? error.status : 500;
        return res.status(status).json({
            success: false,
            code: error.status ? error.code : "INTERNAL_ERROR",
            message: error.status ? error.message : "No fue posible preparar Demo.",
            data: null,
            requestId: req.requestId
        });
    }
};

/** Genera los archivos de configuración del Demo exclusivamente para el cliente 1. */
export const generateDemoInstallation = async (req, res) => {
    try {
        const company = await MerchantCompany.findOne({ clientId: DEMO_CLIENT_ID, active: true }).lean();
        if (!company) {
            return res.status(404).json({
                success: false,
                code: "DEMO_CLIENT_NOT_FOUND",
                message: "Registra primero el cliente 1 en Empresas.",
                data: null,
                requestId: req.requestId
            });
        }

        const deployment = await findDeployment(DEMO_CLIENT_ID);
        const config = validateDemoInstallation(deploymentEnvironment(), deployment, req.body || {});
        const { rotate, existingApiKey } = req.body || {};

        let key;
        if (company.credentialStatus === "active" && rotate !== true) {
            key = String(existingApiKey || "").trim();
            if (
                !/^pfm_[a-f0-9]{64}$/i.test(key) ||
                createHash("sha256").update(key).digest("hex") !== company.credentialHash
            ) {
                return res.status(400).json({
                    success: false,
                    code: "DEMO_API_KEY_REQUIRED",
                    message: "Proporciona la API Key vigente del cliente 1 o confirma explícitamente su rotación.",
                    data: null,
                    requestId: req.requestId
                });
            }

            try {
                const probe = await fetch(config.apiUrl + "/api/v1/capabilities", {
                    headers: { "X-Client-Id": DEMO_CLIENT_ID, "X-API-Key": key },
                    redirect: "error",
                    signal: AbortSignal.timeout(8000)
                });
                const probeBody = await probe.json();
                if (!probe.ok || probeBody.success !== true) {
                    return res.status(503).json({
                        success: false,
                        code: "DEMO_API_KEY_NOT_VERIFIED",
                        message: "No se pudo comprobar la credencial con la API del cliente 1.",
                        data: null,
                        requestId: req.requestId
                    });
                }
            } catch {
                return res.status(503).json({
                    success: false,
                    code: "DEMO_API_KEY_NOT_VERIFIED",
                    message: "No se pudo comprobar la credencial con la API del cliente 1.",
                    data: null,
                    requestId: req.requestId
                });
            }
        } else {
            key = await issueCompanyApiCredential(company, req, { rotate: rotate === true });
        }

        const files = buildDemoInstallation(config, key);
        await recordAudit({
            req,
            action: "demo_installation_generated",
            target: DEMO_CLIENT_ID,
            details: { environment: config.environment }
        });
        res.set("Cache-Control", "no-store");
        return res.status(200).json({
            success: true,
            code: "DEMO_INSTALLATION_GENERATED",
            data: { clientId: DEMO_CLIENT_ID, files },
            requestId: req.requestId
        });
    } catch (error) {
        const status = Number.isInteger(error.status) ? error.status : 500;
        return res.status(status).json({
            success: false,
            code: error.status ? error.code : "INTERNAL_ERROR",
            message: error.status ? error.message : "No fue posible preparar Demo.",
            data: null,
            requestId: req.requestId
        });
    }
};
