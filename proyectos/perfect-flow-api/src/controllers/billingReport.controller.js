/** Consulta los eventos facturables y su origen para los reportes del comercio. */

import BillingEvent from "../models/BillingEvent.js";
const SOURCE_LABELS = Object.freeze({
    manual: "Verificación bancaria manual",
    external_validation: "Verificación bancaria automática por depósito sin certeza",
    withdrawal: "Verificación bancaria automática solicitada desde retiro",
    payment_processor: "Cuenta importada de procesador"
});
const CONCEPT_LABELS = Object.freeze({
    manual_bank_account_verification: "Verificación bancaria manual",
    rfc_calculation: "Cálculo de RFC",
    withdrawal_management: "Gestión de retiro",
    pld_identity_verification: "Validación de identidad PLD",
    pld_identity_verification_aws: "Validación de identidad PLD (AWS)",
    pld_identity_verification_internal: "Validación de identidad PLD (motor interno ONNX + oficial)",
    fiscal_rfc_validation: "Consulta de datos fiscales SAT",
    identity_ocr_front: "OCR frontal INE (independiente)",
    identity_ocr_back: "OCR reverso INE (independiente)",
    identity_ocr_front_internal: "OCR frontal INE (motor interno)",
    identity_ocr_back_internal: "OCR reverso INE (motor interno)",
    identity_ocr_front_aws: "OCR frontal INE (respaldo Amazon AWS)",
    identity_ocr_back_aws: "OCR reverso INE (respaldo Amazon AWS)",
    identity_face_comparison: "Comparación facial (independiente)",
    identity_face_liveness: "Prueba de vida (independiente)",
    identity_face_comparison_internal: "Comparación facial (motor interno)",
    identity_face_liveness_internal: "Prueba de vida (motor interno)",
    identity_face_comparison_aws: "Comparación facial (respaldo Amazon AWS)",
    identity_face_liveness_aws: "Prueba de vida (respaldo Amazon AWS)",
    identity_ine_nominal: "Consulta INE Lista Nominal (independiente)",
    identity_curp_renapo: "Consulta CURP RENAPO (independiente)",
    identity_fiscal_rfc_validation: "Consulta SAT (independiente)",
    identity_verification_session: "Sesión compuesta de identidad / KYC (paquete)",
    name_matching: "Match de nombres (API independiente)",
    ine_document_math: "Validación matemática INE CURP/MRZ (API independiente)"
});

/**
 * Comprueba el formato del identificador de comercio.
    */
const isValidClientId = value => {
    return /^[A-Za-z0-9._:-]{1,120}$/.test(value);
};

/**
 * Reporte de facturación protegido por la autenticación del Backoffice.
 * No genera cargos, modifica registros ni modifica su estado de facturación.
 * La fuente de la verificación se consulta mediante la referencia existente.
    */
export const getBillingClassification = async (req, res, next) => {
    try {
        const clientId = String(req.query.clientId ?? "").trim();
        const page = Number(req.query.page ?? 1);
        const limit = Number(req.query.limit ?? 50);

        // Aun con acceso de infraestructura, exigir un comercio concreto.
        // Evita consultas globales accidentales de eventos financieros.
        if (!isValidClientId(clientId) || !Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100 || (page - 1) * limit > 1_000_000) {
            const response = {
                code: "INVALID_BILLING_FILTER",
                message: "Indica clientId, page >= 1 y limit entre 1 y 100.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        const filter = {
            clientId
        };
        const [rows, total] = await Promise.all([BillingEvent.find(filter).sort({
            createdAt: -1,
            _id: -1
        }).skip((page - 1) * limit).limit(limit).select("clientId websiteUsernameId eventType referenceId referenceType accountVerificationId verificationSource providerAttemptId providerStatus providerHttpStatus clabe paymentProcessor quantity status createdDate createdTime billedDate billedTime createdAt").lean(), BillingEvent.countDocuments(filter)]);
        const verificationIds = rows.filter(row => row.eventType === "bank_account_verification").map(row => row.accountVerificationId || (row.referenceType === "AccountVerification" ? row.referenceId : null)).filter(Boolean);

        // Una única consulta para las verificaciones del lote y mismo tenant.
        const AccountVerification = (await import("../models/AccountVerification.js")).default;
        const verifications = verificationIds.length ? await AccountVerification.find({
            clientId,
            _id: {
                $in: verificationIds.filter(id => /^[a-f0-9]{24}$/i.test(String(id)))
            }
        }).select("_id source").lean() : [];
        const origins = new Map(verifications.map(item => [String(item._id), item.source]));
        const data = rows.map(event => {
            const verificationId = event.accountVerificationId || (event.referenceType === "AccountVerification" ? event.referenceId : null);
            const verificationSource = event.verificationSource || (event.eventType === "bank_account_verification" ? origins.get(String(verificationId)) || null : event.eventType === "manual_bank_account_verification" ? "manual" : null);
            const billingConcept = event.eventType === "bank_account_verification" ? SOURCE_LABELS[verificationSource] || "Verificación bancaria (origen no disponible)" : CONCEPT_LABELS[event.eventType] || event.eventType;
            return {
                ...event,
                verificationSource,
                billingConcept
            };
        });
        const response = {
            code: "BILLING_EVENTS_CLASSIFIED",
            message: "Eventos de facturación consultados correctamente.",
            data: {
                clientId,
                page,
                limit,
                total,
                events: data
            },
            success: true,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        if (error instanceof Error && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string") {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (error.name === "ValidationError" || error.name === "CastError") {
            status = 400;
            code = "INVALID_DATA";
            message = "Uno o más campos no tienen el formato permitido.";
        } else if (error.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "La operación entra en conflicto con un registro existente.";
        }
        if (status === 500) {
            console.error("OPERATION_FAILED", {
                requestId: req.requestId,
                errorType: error.name || "Error"
            });
        }
        const response = {
            success: false,
            code,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (error.details && status !== 500) {
            response.details = error.details;
        }
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(status).json(response);
    }
};
