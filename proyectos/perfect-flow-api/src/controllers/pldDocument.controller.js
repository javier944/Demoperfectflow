import { createHash } from "node:crypto";
import PldCase from "../models/PldCase.js";
import PldDocument from "../models/PldDocument.js";
import PldAudit from "../models/PldAudit.js";
import {
    evidenceKey,
    storeEvidenceBytes,
    validateEvidenceBytes,
    evidenceContext,
    encryptJson
} from "../services/pldEvidence.service.js";
import { inTransaction } from "../utils/mongoTransaction.js";

const ALLOWED_DOCUMENT_CATEGORIES = [
    "address_proof",
    "fiscal_certificate",
    "other_identification",
    "curp_certificate",
    "beneficial_owner_declaration",
    "beneficial_owner_identification",
    "representation_document",
    "privacy_notice_evidence"
];

const ALLOWED_MIME_TYPES = ["image/jpeg", "image/png", "application/pdf"];

/** Recibe un documento adicional del expediente PLD, valida su tipo real y lo cifra en GridFS. */
export const uploadPldDocument = async (req, res) => {
    try {
        evidenceKey();
        const { websiteUsernameId } = req.perfectFlowCustomer;
        const clientId = req.perfectFlowClientId;
        const { category, mimeType, contentBase64 } = req.body || {};

        if (
            !ALLOWED_DOCUMENT_CATEGORIES.includes(category) ||
            !ALLOWED_MIME_TYPES.includes(mimeType) ||
            typeof contentBase64 !== "string" ||
            !contentBase64.length ||
            contentBase64.length > 5_600_000 ||
            !/^[A-Za-z0-9+/]+={0,2}$/.test(contentBase64)
        ) {
            return res.status(400).json({
                success: false,
                code: "PLD_DOCUMENT_INVALID",
                message: "Envía un documento PDF, JPEG o PNG de hasta 4 MB.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const bytes = Buffer.from(contentBase64, "base64");
        if (bytes.length > 4 * 1024 * 1024 || bytes.toString("base64") !== contentBase64) {
            return res.status(400).json({
                success: false,
                code: "PLD_DOCUMENT_INVALID",
                message: "Contenido de archivo inválido.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const documentId = createHash("sha256").update(category).update(bytes).digest("hex");
        const owner = { clientId, websiteUsernameId, sessionId: "documents" };
        const file = { id: documentId, file_type: category, mime_type: mimeType, size: bytes.length };

        try {
            validateEvidenceBytes(file, bytes);
        } catch {
            return res.status(400).json({
                success: false,
                code: "PLD_DOCUMENT_INVALID",
                message: "El contenido no coincide con el tipo de documento.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const previous = await PldDocument.findOne({ clientId, websiteUsernameId, documentId }).lean();
        if (previous) {
            return res.status(200).json({
                success: true,
                code: "OK",
                data: { documentId, status: previous.status, reused: true },
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const reference = await storeEvidenceBytes(owner, file, async () => bytes);
        await inTransaction(async session => {
            await PldCase.updateOne(
                { clientId, websiteUsernameId },
                { $setOnInsert: { clientId, websiteUsernameId } },
                { session, upsert: true }
            );
            await PldDocument.updateOne(
                { clientId, websiteUsernameId, documentId },
                {
                    $setOnInsert: {
                        ...owner,
                        documentId,
                        category,
                        reference,
                        uploadedAt: new Date(),
                        status: "pending_review"
                    }
                },
                { session, upsert: true, runValidators: true }
            );
            await PldAudit.create(
                [{
                    clientId,
                    websiteUsernameId,
                    sessionId: "documents",
                    action: "document_uploaded",
                    operator: req.pldOperator,
                    evidenceId: documentId,
                    requestId: req.requestId
                }],
                { session }
            );
        });

        return res.status(201).json({
            success: true,
            code: "PLD_DOCUMENT_RECEIVED",
            data: { documentId, status: "pending_review" },
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const status = Number.isInteger(error.status) ? error.status : 500;
        return res.status(status).json({
            success: false,
            code: error.status ? error.code : "PLD_DOCUMENT_ERROR",
            message: error.status ? error.message : "No fue posible guardar el documento.",
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};

/** Registra la revisión administrativa de un documento PLD pendiente del comercio autenticado. */
export const reviewPldDocument = async (req, res) => {
    try {
        const clientId = req.backofficeClientId;
        const { websiteUsernameId, documentId } = req.params;
        const { status, reason, operator } = req.body || {};

        if (
            !["accepted", "rejected"].includes(status) ||
            typeof reason !== "string" ||
            !reason.trim() ||
            reason.length > 500 ||
            typeof operator !== "string" ||
            !operator.trim() ||
            operator.length > 120 ||
            !/^[a-f0-9]{64}$/.test(documentId)
        ) {
            return res.status(400).json({
                success: false,
                code: "PLD_REVIEW_INVALID",
                message: "Indica resultado, operador y motivo de revisión.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        const owner = { clientId, websiteUsernameId, sessionId: "documents" };
        const snapshot = encryptJson(
            { status, reason, operator, reviewedAt: new Date() },
            evidenceContext(owner, documentId)
        );

        let notPending = false;
        await inTransaction(async session => {
            const updated = await PldDocument.updateOne(
                { clientId, websiteUsernameId, documentId, status: "pending_review" },
                { $set: { status, reviewedBy: operator, reviewedAt: new Date(), reviewReason: snapshot } },
                { session }
            );
            if (!updated.matchedCount) {
                notPending = true;
                return;
            }
            await PldAudit.create(
                [{
                    clientId,
                    websiteUsernameId,
                    sessionId: "documents",
                    action: "document_reviewed",
                    evidenceId: documentId,
                    snapshot,
                    operator,
                    requestId: req.requestId
                }],
                { session }
            );
        });

        if (notPending) {
            return res.status(409).json({
                success: false,
                code: "PLD_DOCUMENT_REVIEW_CONFLICT",
                message: "El documento no está pendiente de revisión.",
                requestId: req.requestId,
                source: "perfect-flow"
            });
        }

        return res.status(200).json({
            success: true,
            code: "OK",
            data: { documentId, status },
            requestId: req.requestId,
            source: "perfect-flow"
        });
    } catch (error) {
        const status = Number.isInteger(error.status) ? error.status : 500;
        return res.status(status).json({
            success: false,
            code: error.status ? error.code : "PLD_DOCUMENT_ERROR",
            message: error.status ? error.message : "No fue posible guardar el documento.",
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
};
