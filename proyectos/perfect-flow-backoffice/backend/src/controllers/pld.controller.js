import { buildExpedientePdf, buildExpedienteZip } from "../services/pldExport.service.js";
import { callPerfectFlow } from "../services/perfectFlow.service.js";

/** Consulta las sesiones de verificación de identidad PLD del comercio autenticado. */
export const listPldIdentitySessions = async (req, res) => {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId || (req.query.clientId !== undefined && req.query.clientId !== clientId)) {
            return res.status(403).json({
                success: false,
                code: "CLIENT_SCOPE_FORBIDDEN",
                message: "Consulta únicamente tu comercio.",
                requestId: req.requestId
            });
        }

        const query = new URLSearchParams({ clientId, operator: req.user.username });
        for (const field of ["page", "websiteUsernameId", "startDate", "endDate", "status"]) {
            if (typeof req.query[field] === "string" && req.query[field].trim()) {
                query.set(field, req.query[field]);
            }
        }

        const result = await callPerfectFlow("/pld/identity-sessions?" + query);
        return res.status(200).json(result);
    } catch (error) {
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            message: error.status ? error.message : "No fue posible consultar el expediente.",
            requestId: req.requestId
        });
    }
};

/** Lista los perfiles del comercio con su estado de identidad PLD paginado. */
export const listPldExpedients = async (req, res) => {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId || (req.query.clientId !== undefined && req.query.clientId !== clientId)) {
            return res.status(403).json({
                success: false,
                code: "CLIENT_SCOPE_FORBIDDEN",
                message: "Consulta únicamente tu comercio.",
                requestId: req.requestId
            });
        }

        const query = new URLSearchParams({ clientId, operator: req.user.username });
        if (typeof req.query.page === "string") {
            query.set("page", req.query.page);
        }
        if (typeof req.query.websiteUsernameId === "string" && req.query.websiteUsernameId.trim()) {
            query.set("websiteUsernameId", req.query.websiteUsernameId);
        }
        if (req.query.identityStatus !== undefined) {
            if (!["all", "verified", "unverified"].includes(req.query.identityStatus)) {
                return res.status(400).json({
                    success: false,
                    code: "INVALID_PLD_STATUS",
                    message: "Estado de identidad inválido.",
                    requestId: req.requestId
                });
            }
            query.set("identityStatus", req.query.identityStatus);
        }

        const result = await callPerfectFlow("/pld/expedients?" + query);
        return res.status(200).json(result);
    } catch (error) {
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            message: error.status ? error.message : "No fue posible consultar el expediente.",
            requestId: req.requestId
        });
    }
};

/** Consulta el expediente PLD de un cliente perteneciente al comercio autenticado. */
export const getPldExpedient = async (req, res) => {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId || (req.query.clientId !== undefined && req.query.clientId !== clientId)) {
            return res.status(403).json({
                success: false,
                code: "CLIENT_SCOPE_FORBIDDEN",
                message: "Consulta únicamente tu comercio.",
                requestId: req.requestId
            });
        }

        const query = new URLSearchParams({ clientId, operator: req.user.username });
        if (typeof req.query.identitySessionId === "string" && req.query.identitySessionId.trim()) {
            query.set("identitySessionId", req.query.identitySessionId);
        }

        const path = "/pld/expedients/" + encodeURIComponent(req.params.websiteUsernameId) + "?" + query;
        const result = await callPerfectFlow(path);
        return res.status(200).json(result);
    } catch (error) {
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            message: error.status ? error.message : "No fue posible consultar el expediente.",
            requestId: req.requestId
        });
    }
};

/** Descarga una evidencia archivada y descifrada desde Perfect Flow API para el comercio autenticado. */
export const downloadPldEvidence = async (req, res) => {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId || (req.query.clientId !== undefined && req.query.clientId !== clientId)) {
            return res.status(403).json({
                success: false,
                code: "CLIENT_SCOPE_FORBIDDEN",
                message: "Consulta únicamente tu comercio.",
                requestId: req.requestId
            });
        }

        const query = new URLSearchParams({ clientId, operator: req.user.username });
        const path =
            "/pld/expedients/" +
            encodeURIComponent(req.params.websiteUsernameId) +
            "/files/" +
            encodeURIComponent(req.params.storageId) +
            "?" +
            query;
        const result = await callPerfectFlow(path);

        const allowedMimeExtensions = {
            "image/jpeg": "jpg",
            "image/png": "png",
            "image/webp": "webp",
            "video/mp4": "mp4",
            "video/webm": "webm",
            "application/pdf": "pdf"
        };
        const extension = allowedMimeExtensions[result.data?.mimeType];
        if (!extension || typeof result.data?.content !== "string") {
            return res.status(502).json({
                success: false,
                code: "PLD_EVIDENCE_INVALID",
                message: "Evidencia inválida.",
                requestId: req.requestId
            });
        }

        res.set("Cache-Control", "no-store");
        const suffix = /^[a-f0-9]{64}$/i.test(req.params.storageId)
            ? "-" + req.params.storageId.slice(0, 12).toLowerCase()
            : "";
        res.set("Content-Disposition", 'attachment; filename="evidencia-pld' + suffix + "." + extension + '"');
        res.set("X-Content-Type-Options", "nosniff");
        res.type(result.data.mimeType);
        return res.send(Buffer.from(result.data.content, "base64"));
    } catch (error) {
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            message: error.status ? error.message : "No fue posible consultar el expediente.",
            requestId: req.requestId
        });
    }
};

/** Registra la revisión administrativa de un documento PLD pendiente del comercio autenticado. */
export const reviewPldExpedientDocument = async (req, res) => {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId || (req.query.clientId !== undefined && req.query.clientId !== clientId)) {
            return res.status(403).json({
                success: false,
                code: "CLIENT_SCOPE_FORBIDDEN",
                message: "Consulta únicamente tu comercio.",
                requestId: req.requestId
            });
        }

        const { status, reason } = req.body || {};
        const query = new URLSearchParams({ clientId, operator: req.user.username });
        const path =
            "/pld/expedients/" +
            encodeURIComponent(req.params.websiteUsernameId) +
            "/documents/" +
            encodeURIComponent(req.params.documentId) +
            "?" +
            query;
        const result = await callPerfectFlow(path, {
            method: "PATCH",
            body: {
                clientId,
                operator: req.user.username,
                status,
                reason
            }
        });
        return res.status(200).json(result);
    } catch (error) {
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            message: error.status ? error.message : "No fue posible consultar el expediente.",
            requestId: req.requestId
        });
    }
};

/** Registra el perfil y domicilio del expediente PLD fijando comercio y operador en el servidor. */
export const savePldExpedientProfile = async (req, res) => {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId || (req.query.clientId !== undefined && req.query.clientId !== clientId)) {
            return res.status(403).json({
                success: false,
                code: "CLIENT_SCOPE_FORBIDDEN",
                message: "Consulta únicamente tu comercio.",
                requestId: req.requestId
            });
        }

        const {
            countryOfBirth,
            nationality,
            occupation,
            phone,
            email,
            address,
            addressSource,
            addressConfirmed
        } = req.body || {};
        const query = new URLSearchParams({ clientId, operator: req.user.username });
        const path = "/pld/expedients/" + encodeURIComponent(req.params.websiteUsernameId) + "/profile?" + query;
        const result = await callPerfectFlow(path, {
            method: "POST",
            timeoutMs: 12000,
            body: {
                countryOfBirth,
                nationality,
                occupation,
                phone,
                email,
                address,
                addressSource,
                addressConfirmed,
                clientId,
                operator: req.user.username
            }
        });
        return res.status(200).json(result);
    } catch (error) {
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            message: error.status ? error.message : "No fue posible consultar el expediente.",
            requestId: req.requestId
        });
    }
};

/** Registra las declaraciones del expediente PLD fijando comercio y operador en el servidor. */
export const savePldExpedientDeclarations = async (req, res) => {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId || (req.query.clientId !== undefined && req.query.clientId !== clientId)) {
            return res.status(403).json({
                success: false,
                code: "CLIENT_SCOPE_FORBIDDEN",
                message: "Consulta únicamente tu comercio.",
                requestId: req.requestId
            });
        }

        const {
            fundsOwnAndOnOwnBehalf,
            knowsBeneficialOwner,
            beneficialOwnerInfoAvailable,
            beneficialOwnerName,
            beneficialOwnerDetails,
            dataAccurate,
            privacyNoticeAccepted,
            privacyNoticeVersion,
            signatureReference,
            recordedByMerchant
        } = req.body || {};
        const query = new URLSearchParams({ clientId, operator: req.user.username });
        const path = "/pld/expedients/" + encodeURIComponent(req.params.websiteUsernameId) + "/declarations?" + query;
        const result = await callPerfectFlow(path, {
            method: "POST",
            timeoutMs: 12000,
            body: {
                fundsOwnAndOnOwnBehalf,
                knowsBeneficialOwner,
                beneficialOwnerInfoAvailable,
                beneficialOwnerName,
                beneficialOwnerDetails,
                dataAccurate,
                privacyNoticeAccepted,
                privacyNoticeVersion,
                signatureReference,
                recordedByMerchant,
                clientId,
                operator: req.user.username
            }
        });
        return res.status(200).json(result);
    } catch (error) {
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            message: error.status ? error.message : "No fue posible consultar el expediente.",
            requestId: req.requestId
        });
    }
};

/** Registra el dictamen administrativo sobre las declaraciones del expediente PLD. */
export const reviewPldExpedientDeclarations = async (req, res) => {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId || (req.query.clientId !== undefined && req.query.clientId !== clientId)) {
            return res.status(403).json({
                success: false,
                code: "CLIENT_SCOPE_FORBIDDEN",
                message: "Consulta únicamente tu comercio.",
                requestId: req.requestId
            });
        }

        const { declarationFingerprint, status, reason, evidenceReference } = req.body || {};
        const query = new URLSearchParams({ clientId, operator: req.user.username });
        const path = "/pld/expedients/" + encodeURIComponent(req.params.websiteUsernameId) + "/declarations/review?" + query;
        const result = await callPerfectFlow(path, {
            method: "POST",
            timeoutMs: 12000,
            body: {
                declarationFingerprint,
                status,
                reason,
                evidenceReference,
                clientId,
                operator: req.user.username
            }
        });
        return res.status(200).json(result);
    } catch (error) {
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            message: error.status ? error.message : "No fue posible consultar el expediente.",
            requestId: req.requestId
        });
    }
};

/** Adjunta un documento adicional del expediente PLD fijando comercio y operador en el servidor. */
export const uploadPldExpedientDocument = async (req, res) => {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId || (req.query.clientId !== undefined && req.query.clientId !== clientId)) {
            return res.status(403).json({
                success: false,
                code: "CLIENT_SCOPE_FORBIDDEN",
                message: "Consulta únicamente tu comercio.",
                requestId: req.requestId
            });
        }

        const { category, mimeType, contentBase64 } = req.body || {};
        const query = new URLSearchParams({ clientId, operator: req.user.username });
        const path = "/pld/expedients/" + encodeURIComponent(req.params.websiteUsernameId) + "/documents?" + query;
        const result = await callPerfectFlow(path, {
            method: "POST",
            timeoutMs: 60000,
            body: {
                category,
                mimeType,
                contentBase64,
                clientId,
                operator: req.user.username
            }
        });
        return res.status(200).json(result);
    } catch (error) {
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            message: error.status ? error.message : "No fue posible consultar el expediente.",
            requestId: req.requestId
        });
    }
};

/** Exporta solamente información del comercio autenticado y conserva auditoría de lectura de cada evidencia. */
export const exportPldExpedient = async (req, res) => {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId || (req.query.clientId !== undefined && req.query.clientId !== clientId)) {
            return res.status(403).json({
                success: false,
                code: "CLIENT_SCOPE_FORBIDDEN",
                message: "Consulta únicamente tu comercio.",
                requestId: req.requestId
            });
        }

        const { format, websiteUsernameId } = req.params;
        if (!["pdf", "zip"].includes(format)) {
            return res.status(400).json({
                success: false,
                code: "PLD_EXPORT_FORMAT_INVALID",
                message: "Formato no válido.",
                requestId: req.requestId
            });
        }

        const query = new URLSearchParams({ clientId, operator: req.user.username, export: "1" });
        const base = "/pld/expedients/" + encodeURIComponent(websiteUsernameId);
        const result = await callPerfectFlow(base + "?" + query, { timeoutMs: 60000 });
        if (!result.data || result.data.websiteUsernameId !== websiteUsernameId) {
            return res.status(502).json({
                success: false,
                code: "PLD_EXPORT_INVALID",
                message: "No fue posible confirmar el expediente.",
                requestId: req.requestId
            });
        }

        const options = { clientId, operator: req.user.username, generatedAt: new Date() };
        const bytes = format === "pdf"
            ? await buildExpedientePdf(result.data, options)
            : await buildExpedienteZip(result.data, options, async storageId => {
                const file = await callPerfectFlow(base + "/files/" + encodeURIComponent(storageId) + "?" + query, {
                    timeoutMs: 60000
                });
                return file.data;
            });

        res.set("Cache-Control", "no-store");
        res.set("Content-Disposition", 'attachment; filename="Perfect-Flow-Expediente-PLD.' + format + '"');
        res.set("X-Content-Type-Options", "nosniff");
        return res.type(format === "pdf" ? "application/pdf" : "application/zip").send(bytes);
    } catch (error) {
        return res.status(error.status || 500).json({
            success: false,
            code: error.status ? error.code : "PLD_OPERATION_ERROR",
            message: error.status ? error.message : "No fue posible consultar el expediente.",
            requestId: req.requestId
        });
    }
};
