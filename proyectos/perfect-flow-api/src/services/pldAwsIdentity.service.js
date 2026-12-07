import { createHmac } from "node:crypto";
import PldIdentitySession from "../models/PldIdentitySession.js";
import PldCase from "../models/PldCase.js";
import PldAudit from "../models/PldAudit.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import { inTransaction } from "../utils/mongoTransaction.js";
import { compareNames } from "../utils/nameComparison.js";
import { getDateTimeParts } from "../utils/dateTime.js";
import { generarRfc } from "./rfc.service.js";
import { countryOfBirthFromCurp } from "./profileContact.service.js";
import { findPldFiscalEvidence, fiscalIdentityForIne } from "./pldFiscal.service.js";
import { prepareRiskLock, acquireRiskLock } from "./risk/withdrawalRisk.service.js";
import {
    storeEvidenceBytes,
    evidenceKey,
    evidenceContext,
    encryptJson,
    decryptJson,
    validateEvidenceBytes
} from "./pldEvidence.service.js";
import {
    createAwsFaceLivenessSession,
    requestAwsLivenessCredentials,
    getAwsFaceLivenessResults,
    compareFacesWithRekognition
} from "./awsIdentity.service.js";
import { extractInePairWithAwsOcr } from "./awsBedrockIne.service.js";
import { getIdentityProviderConfiguration } from "../utils/identityProviderConfiguration.js";
import { ineBirthConsistency } from "../utils/ineDocumentConsistency.js";
import { validateIneNominalList, validateCurpRenapo } from "./verificamexOfficial.service.js";
import { recordPldBilling, recordPldExecutionStep, recordPldAlert, alertSharedPldIdentity } from "./pldOperationalEvents.service.js";
import { processPldIntegralCorrection } from "./identityCorrection.service.js";

const awsPldError = (status, code, message, extra = {}) =>
    Object.assign(new Error(message), { status, code, ...extra });

const ALLOWED_IMAGE_MIME = new Set(["image/jpeg", "image/png"]);
const AWS_CAPTURE_WINDOW_MS = 180000;
const AWS_PREPARATION_WINDOW_MS = 15 * 60000;
const AWS_IDENTITY_MODES = ["aws_verificamex_hybrid", "aws_only"];
// Textract/CompareFaces reciben JPEG o PNG. No convertir formatos silenciosamente.

/** Decodifica imagen base64 o data-URL enviada desde el portal de retiro dentro de los límites de seguridad. */
export const decodeUploadedImage = (payload, label) => {
    if (!payload || typeof payload !== "object") {
        throw awsPldError(400, "INE_IMAGES_REQUIRED", `Adjunta la imagen de ${label}.`);
    }
    const rawMime = typeof payload.mimeType === "string" ? payload.mimeType.trim().toLowerCase() : "";
    let mimeType = rawMime;
    let base64 = typeof payload.base64 === "string" ? payload.base64.trim() : "";
    const dataUrl = base64.match(/^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=\s]+)$/i);
    if (dataUrl) {
        mimeType = dataUrl[1].toLowerCase();
        base64 = dataUrl[2].replace(/\s+/g, "");
    }
    if (!ALLOWED_IMAGE_MIME.has(mimeType) || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64) || base64.length > 3 * 1024 * 1024) {
        throw awsPldError(400, "INVALID_IMAGE_UPLOAD", `La imagen de ${label} debe ser JPEG o PNG válida.`);
    }
    const bytes = Buffer.from(base64, "base64");
    if (!bytes.length || bytes.length > 2 * 1024 * 1024) {
        throw awsPldError(400, "INVALID_IMAGE_UPLOAD", `La imagen de ${label} supera el tamaño permitido.`);
    }
    try {
        if (bytes.toString("base64").replace(/=+$/, "") !== base64.replace(/=+$/, "")) throw new Error("base64");
        validateEvidenceBytes({ mime_type: mimeType, size: bytes.length }, bytes);
    } catch {
        throw awsPldError(400, "INVALID_IMAGE_UPLOAD", `El contenido de ${label} no coincide con una imagen JPEG o PNG.`);
    }
    return { mimeType, bytes };
};

/** Prepara la identidad sin iniciar una sesión cobrable; las fotos del INE se recogen antes de Face Liveness. */
export const prepareAwsIdentity = async ({ row, mode, withdrawalSessionId }, deps = {}) => {
    const config = getIdentityProviderConfiguration();
    if (!config.awsCaptureReady && !deps.aws?.livenessClient) {
        throw awsPldError(503, "AWS_LIVENESS_CAPTURE_UNAVAILABLE", "La prueba de vida de Amazon AWS todavía no está habilitada.", { requestNotSentConfirmed: true });
    }
    const now = new Date();
    await PldIdentitySession.updateOne({ _id: row._id, status: "creating" }, { $set: {
        providerMode: mode,
        awsWithdrawalSessionId: withdrawalSessionId,
        awsPreparationExpiresAt: new Date(now.getTime() + AWS_PREPARATION_WINDOW_MS),
        awsLivenessRegion: config.awsLivenessRegion || "us-east-1",
        status: "open", providerStatus: "PREPARED", nextCheckAt: null
    } });
    await PldCase.updateOne({ clientId: row.clientId, websiteUsernameId: row.websiteUsernameId }, {
        $setOnInsert: { clientId: row.clientId, websiteUsernameId: row.websiteUsernameId }
    }, { upsert: true });
    await PldAudit.create({ clientId: row.clientId, websiteUsernameId: row.websiteUsernameId, sessionId: row.sessionId,
        withdrawalSessionId, action: "identity_aws_capture_prepared" });
    return PldIdentitySession.findById(row._id).lean();
};

/** La caducidad local no demuestra que AWS no haya cobrado; conserva la incertidumbre e impide volver a usar la sesión. */
export const expireAwsIdentity = async (row, now = new Date()) => {
    if (!row?.awsWithdrawalSessionId || !AWS_IDENTITY_MODES.includes(row.providerMode)) return row;
    if (row.status === "verifying" && row.processingUntil && new Date(row.processingUntil) <= now) {
        const result = await PldIdentitySession.updateOne({ _id: row._id, status: "verifying", processingUntil: row.processingUntil },
            { $set: { status: "review", reason: "RECONCILIATION_PENDING", providerValidated: false }, $unset: { processingUntil: 1 } });
        if (result.matchedCount === 1) await recordPldAlert(row, "pld_identity_unavailable");
        return await PldIdentitySession.findById(row._id).lean() || row;
    }
    if (!["creating", "open", "unavailable"].includes(row.status)) return row;
    const expiresAt = row.awsLivenessExpiresAt || row.awsPreparationExpiresAt;
    if (!expiresAt || new Date(expiresAt) > now) return row;
    if (row.status === "unavailable" && !row.activeKey) return row;
    const uncertain = Boolean(row.awsCaptureStartedAt);
    const steps = [...(row.providerSteps || [])];
    if (uncertain) steps.push({ step: "face_liveness", provider: "aws", status: "uncertain", at: now, detail: "local_expiry_not_reconciled" });
    const match = { _id: row._id, status: row.status, awsCaptureStartedAt: row.awsCaptureStartedAt || null,
        [row.awsLivenessExpiresAt ? "awsLivenessExpiresAt" : "awsPreparationExpiresAt"]: { $lte: now },
        $or: [{ processingUntil: null }, { processingUntil: { $lte: now } }] };
    const result = await PldIdentitySession.updateOne(match, {
        $set: { status: "unavailable", reason: "LIVENESS_EXPIRED", providerStatus: uncertain ? "LOCAL_EXPIRY_UNCONFIRMED" : "PREPARATION_EXPIRED",
            providerSteps: steps, checkedAt: now, providerValidated: false, nextCheckAt: null },
        $unset: { activeKey: 1, processingUntil: 1 }
    });
    if (uncertain && result.matchedCount === 1) await recordPldAlert(row, "pld_identity_unavailable");
    return await PldIdentitySession.findById(row._id).lean() || row;
};

/** Consume una autorización de streaming una sola vez mediante reserva persistida, incluso entre réplicas. */
export const openAwsIdentityCapture = async (row, { withdrawalSessionId }, deps = {}) => {
    const config = getIdentityProviderConfiguration();
    if (!config.awsCaptureReady && !deps.aws?.livenessClient) {
        throw awsPldError(503, "AWS_LIVENESS_CAPTURE_UNAVAILABLE", "La prueba de vida de Amazon AWS todavía no está habilitada.");
    }
    if (!row?.awsWithdrawalSessionId || row.awsWithdrawalSessionId !== withdrawalSessionId || !AWS_IDENTITY_MODES.includes(row.providerMode)) {
        throw awsPldError(404, "PLD_SESSION_NOT_FOUND", "Sesión de identidad no encontrada.");
    }
    row = await expireAwsIdentity(row);
    if (row.reason === "LIVENESS_EXPIRED") throw awsPldError(409, "LIVENESS_EXPIRED", "La sesión venció. Inicia una nueva verificación.");
    if (row.status !== "open" || row.awsCaptureStartedAt || row.awsLivenessSessionId || row.awsCredentialsIssuedAt) {
        throw awsPldError(409, "AWS_LIVENESS_CAPTURE_ALREADY_STARTED", "La captura ya se abrió. Consulta el estado de la sesión.");
    }
    const now = new Date();
    // Limita nuevos intentos por titular, además del límite HTTP por red.
    const recent = await PldIdentitySession.countDocuments({ clientId: row.clientId, websiteUsernameId: row.websiteUsernameId,
        awsCaptureStartedAt: { $gte: new Date(now.getTime() - 30 * 60000) } });
    if (recent >= 5) throw awsPldError(429, "AWS_LIVENESS_ATTEMPTS_LIMIT", "Alcanzaste el límite de capturas de identidad. Intenta más tarde.");
    const timeoutSeconds = row.policySnapshot?.providers?.aws?.timeoutSeconds || 20;
    const region = row.awsLivenessRegion;
    const locked = await PldIdentitySession.findOneAndUpdate({ _id: row._id, status: "open", awsWithdrawalSessionId: withdrawalSessionId,
        awsCaptureStartedAt: null, awsLivenessSessionId: null, awsCredentialsIssuedAt: null, awsPreparationExpiresAt: { $gt: now } },
        { $set: { status: "creating", awsCaptureStartedAt: now,
            awsLivenessExpiresAt: new Date(now.getTime() + AWS_CAPTURE_WINDOW_MS + 2 * timeoutSeconds * 1000) } }, { new: true }).lean();
    if (!locked) throw awsPldError(409, "AWS_LIVENESS_CAPTURE_ALREADY_STARTED", "La captura ya se abrió. Consulta el estado de la sesión.");
    const claim = { _id: row._id, status: "creating", awsCaptureStartedAt: now, awsWithdrawalSessionId: withdrawalSessionId };
    let credentials, liveness, providerRequestStarted = false;
    try {
        // No se pide a AWS que abra la prueba de vida si antes falló la autorización de streaming.
        credentials = await requestAwsLivenessCredentials({ sessionId: row.sessionId, region, timeoutSeconds }, deps.aws || {});
        const createStartedAt = new Date();
        const expiresAt = new Date(createStartedAt.getTime() + AWS_CAPTURE_WINDOW_MS);
        providerRequestStarted = true;
        liveness = await createAwsFaceLivenessSession({ clientRequestToken: row.sessionId, timeoutSeconds }, deps.aws || {});
        if (liveness.region !== region || expiresAt <= new Date()) {
            throw awsPldError(503, "AWS_LIVENESS_INVALID_RESPONSE", "La sesión de prueba de vida no está disponible.");
        }
        const saved = await PldIdentitySession.updateOne(claim, { $set: {
            status: "open", providerStatus: "OPEN", providerId: liveness.livenessSessionId,
            awsLivenessSessionId: liveness.livenessSessionId, awsLivenessExpiresAt: expiresAt,
            awsCredentialsIssuedAt: new Date(), providerSteps: [...(row.providerSteps || []), {
                step: "face_liveness_session", provider: "aws", status: "open", at: createStartedAt, detail: "region:" + region
            }]
        } });
        if (saved.matchedCount !== 1) throw awsPldError(409, "AWS_LIVENESS_CAPTURE_ALREADY_STARTED", "La captura de identidad cambió. Consulta su estado.");
        await PldAudit.create({ clientId: row.clientId, websiteUsernameId: row.websiteUsernameId, sessionId: row.sessionId,
            withdrawalSessionId, action: "identity_aws_capture_authorized" });
        // Las claves temporales no se guardan, ni se reutilizan si se pierde esta respuesta.
        return { awsLiveness: { sessionId: liveness.livenessSessionId, region, expiresAt }, credentials };
    } catch (error) {
        const notSent = !providerRequestStarted || error.requestNotSentConfirmed === true;
        // Deja la reserva disponible para el respaldo sólo si la creación AWS no se envió.
        if (notSent) {
            error.requestNotSentConfirmed = true;
            error.captureClaim = claim;
        } else {
            await PldIdentitySession.updateOne(claim, { $set: { status: "unavailable", reason: "RECONCILIATION_PENDING",
                providerValidated: false, providerSteps: [...(row.providerSteps || []),
                    { step: "face_liveness_session", provider: "aws", status: "uncertain", at: new Date() }] } });
            await recordPldAlert(row, "pld_identity_unavailable");
        }
        throw error;
    }
};

/** Crea sesión de Face Liveness en AWS (región compatible) para iniciar captura dentro del portal de retiro. */
export const initializeAwsIdentity = async ({ row, policy, mode, fallbackUsed = false, initialSteps = [] }, deps = {}) => {
    if (!getIdentityProviderConfiguration().awsCaptureReady && !deps.aws?.livenessClient) {
        throw awsPldError(503, "AWS_LIVENESS_CAPTURE_UNAVAILABLE", "La captura oficial de Face Liveness no está habilitada en este despliegue.", { requestNotSentConfirmed: true });
    }
    const timeoutSeconds = policy?.providers?.aws?.timeoutSeconds || 20;
    const uncoveredServices = mode === "aws_only" ? ["ine_nominal", "curp_renapo"] : [];
    const liveness = await createAwsFaceLivenessSession({
        clientRequestToken: row.sessionId,
        timeoutSeconds,
        auditImagesLimit: 4
    }, deps.aws || {});

    const steps = [
        ...initialSteps,
        {
            step: "face_liveness_session",
            provider: "aws",
            status: "open",
            at: new Date(),
            detail: `region:${liveness.region}`
        }
    ];

    await PldIdentitySession.updateOne({ _id: row._id, status: "creating" }, {
        $set: {
            providerId: liveness.livenessSessionId,
            providerMode: mode,
            fallbackUsed,
            uncoveredServices,
            providerSteps: steps,
            awsLivenessSessionId: liveness.livenessSessionId,
            awsLivenessRegion: liveness.region,
            status: "open",
            providerStatus: "OPEN",
            nextCheckAt: new Date(Date.now() + 10000)
        }
    });
    await PldCase.updateOne({ clientId: row.clientId, websiteUsernameId: row.websiteUsernameId }, {
        $setOnInsert: { clientId: row.clientId, websiteUsernameId: row.websiteUsernameId }
    }, { upsert: true });
    await PldAudit.create({
        clientId: row.clientId,
        websiteUsernameId: row.websiteUsernameId,
        sessionId: row.sessionId,
        action: mode === "aws_only" ? "identity_session_created_aws_only" : "identity_session_created_aws_hybrid"
    });
    return PldIdentitySession.findById(row._id).lean();
};

export const evaluateAwsIdentityData = ({ ocrFront, ocrBack, backConsistency, liveness, faceMatch, officialIne, officialCurp, expectedName, mode, now = new Date(), allowCorrectionAnalysis = false }) => {
    if (!liveness.passed || !faceMatch.passed) {
        return { status: "review", reason: "PROVIDER_CHECKS_NOT_APPROVED" };
    }
    const consistency = ineBirthConsistency(ocrFront?.fecha_nacimiento, backConsistency);
    if (consistency === "mismatch") return { status: "review", reason: "IDENTITY_DATA_MISMATCH" };
    if (consistency === "untrusted") return { status: "review", reason: "PROVIDER_CHECKS_NOT_APPROVED" };
    if (mode === "aws_verificamex_hybrid") {
        if (!officialIne?.valid || !officialCurp?.valid || officialCurp.curp !== ocrFront.curp) {
            return { status: "review", reason: "PROVIDER_CHECKS_NOT_APPROVED" };
        }
    }

    const upper = value => typeof value === "string" ? value.trim().toLocaleUpperCase("es-MX") : "";
    const nombres = upper(officialCurp?.nombres || ocrFront.nombres);
    const apellidoPaterno = upper(officialCurp?.primerApellido || ocrFront.primer_apellido);
    const apellidoMaterno = upper(officialCurp?.segundoApellido || ocrFront.segundo_apellido);
    const dateRaw = officialCurp?.fechaNacimiento || ocrFront.fecha_nacimiento || "";
    const date = typeof dateRaw === "string" ? dateRaw.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, "$3-$2-$1") : "";
    const curp = upper(officialCurp?.curp || ocrFront.curp);
    const expiry = String(ocrFront.vigencia || "").match(/^(?:\d{4}-)?(\d{4})$/)?.[1];
    const identity = { nombres, apellidoPaterno, apellidoMaterno, fechaNacimiento: date };
    const legalName = [nombres, apellidoPaterno, apellidoMaterno].filter(Boolean).join(" ");
    if (mode === "aws_verificamex_hybrid") {
        const ocrName = [ocrFront.nombres, ocrFront.primer_apellido, ocrFront.segundo_apellido].filter(Boolean).join(" ");
        if (compareNames(legalName, ocrName).decision !== "match" || date !== ocrFront.fecha_nacimiento) {
            return { status: "review", reason: "IDENTITY_DATA_MISMATCH" };
        }
    }

    let nameDecision = "no_match";
    try {
        generarRfc(identity);
        if (
            !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
            !/^[A-Z]{4}\d{6}[A-Z0-9]{8}$/.test(curp) ||
            curp.slice(4, 10) !== date.slice(2).replace(/-/g, "") ||
            !expiry || Number(expiry) < now.getUTCFullYear()
        ) {
            throw new Error("mismatch");
        }
        const cutoff = new Date(now);
        cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 18);
        if (date > cutoff.toISOString().slice(0, 10)) {
            return { status: "review", reason: "AGE_REVIEW" };
        }
        nameDecision = compareNames(legalName, expectedName).decision;
        if (nameDecision === "no_match" || (nameDecision !== "match" && !allowCorrectionAnalysis)) {
            throw new Error("mismatch");
        }
    } catch {
        return { status: "review", reason: "IDENTITY_DATA_MISMATCH" };
    }
    const nameMatchesExpected = nameDecision === "match";

    // Biometría aprobada no sustituye la vigencia INE ni la consulta RENAPO.
    if (mode === "aws_only") return { status: "review", reason: "OFFICIAL_IDENTITY_CHECKS_REQUIRED" };
    const countryOfBirth = countryOfBirthFromCurp(curp);
    return {
        status: nameMatchesExpected ? "verified" : "identity_discrepancy",
        ...(nameMatchesExpected ? {} : { reason: "IDENTITY_DATA_MISMATCH" }),
        identity: {
            ...identity,
            legalName,
            curp,
            expiryYear: Number(expiry),
            ...(countryOfBirth ? { countryOfBirth, countryOfBirthSource: mode === "aws_verificamex_hybrid" ? "validated_curp" : "ocr_curp" } : {}),
            nationality: "MEXICANA",
            nationalitySource: mode === "aws_verificamex_hybrid" ? "validated_ine" : "ocr_ine",
            documentType: "CREDENCIAL PARA VOTAR",
            documentIssuer: "INSTITUTO NACIONAL ELECTORAL",
            address: ocrFront.domicilio ? upper(ocrFront.domicilio).slice(0, 500) : null,
            documentId: ocrBack.cic || ocrBack.id_ciudadano || null,
            documentIdType: ocrBack.cic ? "CIC" : ocrBack.id_ciudadano ? "IDENTIFICADOR CIUDADANO" : null
        }
    };
};

/**
 * Completa la verificación de identidad AWS (Textract frente/reverso + Rekognition Face Liveness + CompareFaces)
 * y, cuando corresponde al modo híbrido, complementa con INE Lista Nominal y CURP RENAPO en Verificamex.
 * Conserva todas las evidencias cifradas en GridFS (sin exigir video completo) y emite un solo evento facturable.
 */
export const completeAwsIdentity = async (row, { frontImage, backImage, frontOriginalImage, backOriginalImage, policy }, deps = {}) => {
    if (!row || !["aws_verificamex_hybrid", "aws_only"].includes(row.providerMode)) {
        throw awsPldError(409, "PLD_NOT_AWS_SESSION", "Esta sesión de identidad no utiliza Amazon AWS.");
    }
    if (["verified", "review", "failed", "unavailable"].includes(row.status)) {
        return PldIdentitySession.findById(row._id).lean();
    }

    if (!getIdentityProviderConfiguration().awsCaptureReady && !deps.aws?.livenessClient) {
        throw awsPldError(503, "AWS_LIVENESS_CAPTURE_UNAVAILABLE", "La captura oficial de Face Liveness no está habilitada en este despliegue. Contacta con tu comercio.");
    }
    if (row.awsWithdrawalSessionId) {
        row = await expireAwsIdentity(row);
        if (row.status === "unavailable") return row;
        if (!row.awsLivenessSessionId || !row.awsCredentialsIssuedAt) {
            throw awsPldError(409, "AWS_LIVENESS_CAPTURE_REQUIRED", "Inicia la captura de prueba de vida antes de completar la identidad.");
        }
    }
    const front = decodeUploadedImage(frontImage, "frente del INE");
    const back = decodeUploadedImage(backImage, "reverso del INE");
    const frontOriginal = frontOriginalImage === undefined ? null : decodeUploadedImage(frontOriginalImage, "captura frontal original del INE");
    const backOriginal = backOriginalImage === undefined ? null : decodeUploadedImage(backOriginalImage, "captura original del reverso del INE");
    // Una sola finalización puede consultar y facturar; una operación incierta nunca reejecuta OCR.
    const now = new Date();
    const processingUntil = new Date(now.getTime() + 8 * 60 * 1000);
    const locked = await PldIdentitySession.findOneAndUpdate({ _id: row._id, status: "open",
        $or: [{ processingUntil: null }, { processingUntil: { $lte: now } }] },
        { $set: { status: "verifying", processingUntil } }, { new: true }).lean();
    if (!locked) {
        const current = await PldIdentitySession.findById(row._id).lean();
        if (current?.status === "verifying" && current.processingUntil && new Date(current.processingUntil) <= now) {
            // Un proceso interrumpido puede haber enviado solicitudes; no repite pasos de pago.
            await PldIdentitySession.updateOne({ _id: current._id, status: "verifying", processingUntil: current.processingUntil },
                { $set: { status: "review", reason: "RECONCILIATION_PENDING", providerValidated: false }, $unset: { processingUntil: 1 } });
            await recordPldAlert(current, "pld_identity_unavailable");
            return PldIdentitySession.findById(row._id).lean();
        }
        return current;
    }
    row = locked;
    policy = row.policySnapshot || policy;
    const lease = { _id: row._id, status: "verifying", processingUntil };
    const steps = Array.isArray(row.providerSteps) ? [...row.providerSteps] : [];
    const storedFiles = [];
    try {
        const storeBytes = deps.storeEvidenceBytes || storeEvidenceBytes;
        const awsTimeout = policy?.providers?.aws?.timeoutSeconds || 20;
        const vmexTimeout = policy?.providers?.verificamex?.timeoutSeconds || 25;
        const registerStep = (provider, service, status, meta = {}) => recordPldExecutionStep(row, {
            provider, service, status, ...meta, occurredAt: new Date()
        });
        const observe = async (provider, service, operation, resultStatus, extraMeta = {}) => {
            let result;
            try {
                result = await operation();
            } catch (error) {
                await registerStep(provider, service, error.requestNotSentConfirmed === true ? "not_sent" : "uncertain", extraMeta);
                throw error;
            }
            const status = resultStatus(result);
            if (status) await registerStep(provider, service, status, extraMeta);
            return result;
        };

        // Consultar primero el resultado de la captura; una prueba de vida pendiente no consume OCR ni genera evento.
        const liveness = await getAwsFaceLivenessResults({
            livenessSessionId: row.awsLivenessSessionId || row.providerId,
            region: row.awsLivenessRegion,
            timeoutSeconds: awsTimeout
        }, deps.aws || {});
        if (["CREATED", "IN_PROGRESS"].includes(liveness.status)) {
            await PldIdentitySession.updateOne(lease, { $set: { status: "open", reason: "LIVENESS_IN_PROGRESS", checkedAt: new Date() } });
            return PldIdentitySession.findById(row._id).lean();
        }
        if (liveness.status === "EXPIRED") {
            await PldIdentitySession.updateOne(lease, { $set: { status: "unavailable", reason: "LIVENESS_EXPIRED", providerStatus: "EXPIRED", checkedAt: new Date() }, $unset: { activeKey: 1 } });
            return PldIdentitySession.findById(row._id).lean();
        }
        if (!["SUCCEEDED", "FAILED"].includes(liveness.status)) {
            throw awsPldError(503, "AWS_LIVENESS_INVALID_RESPONSE", "Amazon Rekognition no confirmó el resultado de la prueba de vida.");
        }

        // Una prueba de vida terminal representa una operación confirmada aunque otra comprobación falle.
        await recordPldBilling(row, liveness.status === "FAILED" ? "FAILED" : "FINISHED", [
            { provider: "aws", service: "face_liveness", status: liveness.passed ? "accepted" : "failed", occurredAt: new Date() }
        ]);

        // 1. Archivar INE frente y reverso cifrados en GridFS
        storedFiles.push(await storeBytes(row, { id: "ine_front", file_type: "INE_FRONT", mime_type: front.mimeType, size: front.bytes.length }, async () => front.bytes));
        storedFiles.push(await storeBytes(row, { id: "ine_back", file_type: "INE_BACK", mime_type: back.mimeType, size: back.bytes.length }, async () => back.bytes));
        // Evidencia sin correccion geometrica, separada de la imagen usada para OCR y comparacion.
        if (frontOriginal && (frontOriginal.mimeType !== front.mimeType || !frontOriginal.bytes.equals(front.bytes))) {
            storedFiles.push(await storeBytes(row, { id: "ine_front_original", file_type: "INE_FRONT_ORIGINAL", mime_type: frontOriginal.mimeType, size: frontOriginal.bytes.length }, async () => frontOriginal.bytes));
        }
        if (backOriginal && (backOriginal.mimeType !== back.mimeType || !backOriginal.bytes.equals(back.bytes))) {
            storedFiles.push(await storeBytes(row, { id: "ine_back_original", file_type: "INE_BACK_ORIGINAL", mime_type: backOriginal.mimeType, size: backOriginal.bytes.length }, async () => backOriginal.bytes));
        }

        // 3. Conservar el dictamen de Amazon Rekognition Face Liveness y su evidencia.
        steps.push({
            step: "face_liveness",
            provider: "aws",
            status: liveness.passed ? "ok" : "failed",
            at: new Date(),
            detail: `confidence:${liveness.confidence ?? "null"}`
        });

        if (liveness.referenceImageBytes) {
            storedFiles.push(await storeBytes(
                row,
                { id: "liveness_reference", file_type: "CROP_LIVE_PORTRAIT", mime_type: "image/jpeg", size: liveness.referenceImageBytes.length },
                async () => liveness.referenceImageBytes
            ));
        }
        for (let i = 0; i < liveness.auditImages.length; i++) {
            const auditBytes = liveness.auditImages[i];
            storedFiles.push(await storeBytes(
                row,
                { id: `liveness_audit_${i + 1}`, file_type: `LIVENESS_AUDIT_${i + 1}`, mime_type: "image/jpeg", size: auditBytes.length },
                async () => auditBytes
            ));
        }

        // Una prueba de vida rechazada conserva su evidencia y evita nuevos consumos externos.
        let ocr = { ocrFront: null, ocrBack: null };
        let ocrFallbackUsed = false;
        const capturedOcrSteps = [];
        if (liveness.passed) {
            try {
                ocr = await extractInePairWithAwsOcr({
                    frontBytes: front.bytes,
                    frontMime: front.mimeType,
                    backBytes: back.bytes,
                    backMime: back.mimeType,
                    timeoutSeconds: awsTimeout,
                    onStep: (service, status, meta = {}) => {
                        if (meta.attemptRole === "fallback" || meta.attemptRole === "rescue") {
                            ocrFallbackUsed = true;
                        }
                        capturedOcrSteps.push({
                            step: service,
                            provider: "aws",
                            status: status === "accepted" ? "ok" : (status || "uncertain"),
                            at: new Date(),
                            engine: meta.engine || null,
                            modelId: meta.modelId || null,
                            attemptRole: meta.attemptRole || "primary",
                            usage: meta.usage || null
                        });
                        return registerStep("aws", service, status, meta);
                    }
                }, deps.aws || {});
            } finally {
                if (capturedOcrSteps.length > 0) {
                    const frontDetail = ocr?.ocrFront ? `lines:${ocr.frontLineCount ?? 0}` : undefined;
                    const backDetail = ocr?.ocrBack ? `mrz:${ocr.ocrBack.mrzDetected}; sides:${ineBirthConsistency(ocr.ocrFront?.fecha_nacimiento, ocr.backConsistency)}` : undefined;
                    for (const cap of capturedOcrSteps) {
                        steps.push({
                            ...cap,
                            ...(cap.step === "ine_ocr_front" && frontDetail ? { detail: frontDetail } : {}),
                            ...(cap.step === "ine_ocr_back" && backDetail ? { detail: backDetail } : {})
                        });
                    }
                } else if (ocr?.ocrExecution) {
                    const execSteps = Array.isArray(ocr.ocrExecution.steps) && ocr.ocrExecution.steps.length
                        ? ocr.ocrExecution.steps
                        : Array.isArray(ocr.ocrExecution.fallbackAttempts) && ocr.ocrExecution.fallbackAttempts.length
                            ? ocr.ocrExecution.fallbackAttempts.filter(item => item.status !== "skipped_budget")
                            : [];
                    if (ocr.ocrExecution.fallbackUsed === true) ocrFallbackUsed = true;
                    for (const s of execSteps) {
                        if (s.attemptRole === "fallback" || s.attemptRole === "rescue") ocrFallbackUsed = true;
                        steps.push({
                            step: s.service || "ine_ocr_front",
                            provider: "aws",
                            status: s.status === "accepted" ? "ok" : (s.status || "ok"),
                            at: s.occurredAt || new Date(),
                            engine: s.engine || ocr.ocrExecution.engine || null,
                            modelId: s.modelId || ocr.ocrExecution.modelId || null,
                            attemptRole: s.attemptRole || "primary",
                            usage: s.usage || null
                        });
                    }
                }
            }
        }

        // 4. Comparación facial con Amazon Rekognition CompareFaces
        let faceMatch = { similarity: 0, passed: false, matchCount: 0 };
        if (liveness.passed && liveness.referenceImageBytes) {
            faceMatch = await observe("aws", "face_comparison", () => compareFacesWithRekognition({
                sourceBytes: front.bytes,
                targetBytes: liveness.referenceImageBytes,
                timeoutSeconds: awsTimeout
            }, deps.aws || {}), result => result.passed ? "accepted" : "failed");
            steps.push({
                step: "face_comparison",
                provider: "aws",
                status: faceMatch.passed ? "ok" : "failed",
                at: new Date(),
                detail: `similarity:${faceMatch.similarity}`
            });
        }

        // 5. Complemento oficial mexicano en Verificamex (solo en modo híbrido y si biometría pasó)
        let officialIne = null;
        let officialCurp = null;
        if (row.providerMode === "aws_verificamex_hybrid" && liveness.passed && faceMatch.passed &&
            !["mismatch", "untrusted"].includes(ineBirthConsistency(ocr.ocrFront?.fecha_nacimiento, ocr.backConsistency))) {
            officialIne = await observe("verificamex", "ine_nominal", () => validateIneNominalList(
                { cic: ocr.ocrBack.cic, idCiudadano: ocr.ocrBack.id_ciudadano },
                { timeoutSeconds: vmexTimeout, send: deps.send || fetch }
            ), result => result.checked ? (result.valid ? "accepted" : "failed")
                : result.reason === "INE_NOMINAL_NOT_CONFIRMED" ? "uncertain" : null, { attemptRole: "complement" });
            steps.push({
                step: "ine_nominal",
                provider: "verificamex",
                status: officialIne.valid ? "ok" : "failed",
                at: new Date(),
                attemptRole: "complement",
                detail: officialIne.status || officialIne.reason || null
            });

            officialCurp = await observe("verificamex", "curp_renapo", () => validateCurpRenapo(
                { curp: ocr.ocrFront.curp },
                { timeoutSeconds: vmexTimeout, send: deps.send || fetch }
            ), result => result.checked ? (result.valid ? "accepted" : "failed") : null, { attemptRole: "complement" });
            steps.push({
                step: "curp_renapo",
                provider: "verificamex",
                status: officialCurp.valid ? "ok" : "failed",
                at: new Date(),
                attemptRole: "complement",
                detail: officialCurp.valid ? "VALIDO" : officialCurp.reason || "INVALIDO"
            });
        }

        const evaluated = evaluateAwsIdentityData({
            ocrFront: ocr.ocrFront,
            ocrBack: ocr.ocrBack,
            backConsistency: ocr.backConsistency,
            liveness,
            faceMatch,
            officialIne,
            officialCurp,
            expectedName: row.customerName,
            mode: row.providerMode,
            allowCorrectionAnalysis: true
        });

        const hasRequiredAwsEvidence =
            storedFiles.some(file => file.type === "INE_FRONT") &&
            storedFiles.some(file => file.type === "INE_BACK") &&
            storedFiles.some(file => file.type === "CROP_LIVE_PORTRAIT");
        const evidenceStatus = hasRequiredAwsEvidence ? "complete" : "pending";
        const providerStatus = liveness.status === "FAILED" || evaluated.status === "failed" ? "FAILED" : "FINISHED";
        const score = ["verified", "identity_discrepancy"].includes(evaluated.status) ? 100 : Math.round(Math.min(liveness.confidence ?? 0, faceMatch.similarity ?? 0));

        if (!["verified", "identity_discrepancy"].includes(evaluated.status) || evidenceStatus !== "complete") {
            await PldIdentitySession.updateOne(lease, {
                $set: {
                    status: ["verified", "identity_discrepancy"].includes(evaluated.status) ? "review" : evaluated.status,
                    reason: ["verified", "identity_discrepancy"].includes(evaluated.status) ? "EVIDENCE_INCOMPLETE" : evaluated.reason,
                    providerStatus,
                    providerValidated: false,
                    result: score,
                    faceMatch: faceMatch.similarity,
                    awsConfidence: liveness.confidence,
                    providerSteps: steps,
                    ...(ocrFallbackUsed ? { fallbackUsed: true } : {}),
                    files: storedFiles,
                    evidenceStatus,
                    evidenceCheckedAt: new Date(),
                    checkedAt: new Date()
                },
                $unset: { activeKey: 1 }
            });
            await recordPldAlert(row, evaluated.status === "failed" ? "pld_identity_failed" : "pld_identity_review");
            return PldIdentitySession.findById(row._id).lean();
        }

        // Unificar corrección de identidad con servicios independientes cuando el perfil verificado tiene discrepancia corregible.
        const existingProfile = await WithdrawalProfile.findOne({ clientId: row.clientId, websiteUsernameId: row.websiteUsernameId })
            .select("+curpEncrypted +curpDigest").lean();
        if (existingProfile?.webSiteKycStatus === "verified") {
            const backConsistencyResult = ineBirthConsistency(ocr.ocrFront?.fecha_nacimiento, ocr.backConsistency);
            const backEvidenceValid = Boolean(/^\d{8,9}$/.test(ocr.ocrBack?.cic || "") && /^\d{8,9}$/.test(ocr.ocrBack?.id_ciudadano || ""));
            const leasePersisted = await PldIdentitySession.updateOne(lease, {
                $set: {
                    providerStatus: "FINISHED",
                    result: 100,
                    faceMatch: faceMatch.similarity,
                    awsConfidence: liveness.confidence,
                    providerSteps: steps,
                    ...(ocrFallbackUsed ? { fallbackUsed: true } : {}),
                    files: storedFiles,
                    evidenceStatus: "complete",
                    evidenceCheckedAt: new Date(),
                    checkedAt: new Date()
                }
            });
            if (leasePersisted.matchedCount !== 1) {
                return PldIdentitySession.findById(row._id).lean();
            }
            const correction = await processPldIntegralCorrection({
                row: { ...row, files: storedFiles, evidenceStatus: "complete" },
                profile: existingProfile,
                identity: evaluated.identity,
                backEvidenceValid,
                backConsistencyResult,
                officialIne,
                officialCurp,
                officialCitizen: officialCurp?.officialCitizen || null
            });
            if (correction.handled) {
                if (correction.outcome === "auto_apply") {
                    await correction.apply({ expectedPldLeaseUntil: lease.processingUntil });
                    return PldIdentitySession.findById(row._id).lean();
                }
                const curpDigest = createHmac("sha256", evidenceKey()).update(JSON.stringify([row.clientId, evaluated.identity.curp])).digest("hex");
                const reviewUpdated = await PldIdentitySession.updateOne(lease, {
                    $set: {
                        status: "review",
                        providerValidated: false,
                        reason: correction.reason || "IDENTITY_DATA_MISMATCH",
                        ...(correction.correctionId ? { correctionId: correction.correctionId, correctionStatus: "pending_review" } : {}),
                        curpDigest,
                        identity: encryptJson(evaluated.identity, evidenceContext(row, "identity"))
                    },
                    $unset: { activeKey: 1 }
                });
                if (reviewUpdated.matchedCount === 1) {
                    await PldAudit.create({ clientId: row.clientId, websiteUsernameId: row.websiteUsernameId, sessionId: row.sessionId, action: "identity_evidence_archived" });
                    await recordPldAlert(row, "pld_identity_review");
                }
                return PldIdentitySession.findById(row._id).lean();
            }
        }
        if (evaluated.status === "identity_discrepancy") {
            await PldIdentitySession.updateOne(lease, {
                $set: {
                    status: "review",
                    reason: "IDENTITY_DATA_MISMATCH",
                    providerStatus,
                    providerValidated: false,
                    result: score,
                    faceMatch: faceMatch.similarity,
                    awsConfidence: liveness.confidence,
                    providerSteps: steps,
                    ...(ocrFallbackUsed ? { fallbackUsed: true } : {}),
                    files: storedFiles,
                    evidenceStatus,
                    evidenceCheckedAt: new Date(),
                    checkedAt: new Date()
                },
                $unset: { activeKey: 1 }
            });
            await recordPldAlert(row, "pld_identity_review");
            return PldIdentitySession.findById(row._id).lean();
        }

        // Finalización atómica: actualiza PldIdentitySession, WithdrawalProfile, PldCase y PldAudit
        const { clientId, websiteUsernameId, sessionId } = row;
        await prepareRiskLock(clientId, websiteUsernameId);
        await inTransaction(async mongoSession => {
            await acquireRiskLock(clientId, websiteUsernameId, mongoSession);
            const profile = await WithdrawalProfile.findOne({ clientId, websiteUsernameId }).session(mongoSession);
            const existing = await PldCase.findOne({ clientId, websiteUsernameId }).session(mongoSession);
            const identity = evaluated.identity;
            const conflict = profile?.webSiteKycStatus === "verified" &&
                (compareNames(profile.customerName, identity.legalName).decision !== "match" ||
                    profile.fiscalIdentity?.fechaNacimiento !== identity.fechaNacimiento);
            const oldIdentity = existing?.identitySessionId && await PldIdentitySession.findOne({
                clientId, websiteUsernameId, sessionId: existing.identitySessionId
            }).select("+identity").session(mongoSession);
            const previous = oldIdentity?.identity ? decryptJson(oldIdentity.identity, evidenceContext(oldIdentity, "identity")) : null;
            const mismatch = conflict || (previous && previous.curp !== identity.curp);
            const finalState = mismatch ? "review" : "verified";
            const curpDigest = createHmac("sha256", evidenceKey()).update(JSON.stringify([clientId, identity.curp])).digest("hex");

            const saved = await PldIdentitySession.updateOne(lease, {
                $set: {
                    status: finalState,
                    providerStatus: "FINISHED",
                    providerValidated: !mismatch,
                    reason: mismatch ? "PREVIOUS_IDENTITY_CONFLICT" : null,
                    result: 100,
                    faceMatch: faceMatch.similarity,
                    awsConfidence: liveness.confidence,
                    providerSteps: steps,
                    ...(ocrFallbackUsed ? { fallbackUsed: true } : {}),
                    files: storedFiles,
                    evidenceStatus: "complete",
                    evidenceCheckedAt: new Date(),
                    checkedAt: new Date(),
                    curpDigest,
                    identity: encryptJson(identity, evidenceContext(row, "identity"))
                },
                $unset: { activeKey: 1 }
            }, { session: mongoSession });
            if (saved.matchedCount !== 1) return;

            await PldAudit.create([{ clientId, websiteUsernameId, sessionId, action: "identity_evidence_archived" }], { session: mongoSession });
            if (mismatch) {
                await recordPldAlert(row, "pld_identity_review", [], mongoSession);
                return;
            }
            await alertSharedPldIdentity(row, curpDigest, mongoSession);

            const fiscal = generarRfc(identity);
            const nowParts = getDateTimeParts();
            const priorFiscal = await findPldFiscalEvidence({ clientId, websiteUsernameId }, profile, mongoSession, identity);
            const fiscalIdentity = fiscalIdentityForIne(profile, identity, fiscal.rfc, priorFiscal, nowParts);
            await WithdrawalProfile.updateOne({ clientId, websiteUsernameId }, {
                $set: {
                    customerName: identity.legalName,
                    webSiteKycStatus: "verified",
                    kycProvider: row.providerMode,
                    kycReferenceId: row.providerId,
                    kycVerifiedDate: nowParts.date,
                    kycVerifiedTime: nowParts.time,
                    fiscalIdentity
                }
            }, { session: mongoSession, upsert: true, runValidators: true });

            await PldCase.updateOne({ clientId, websiteUsernameId }, {
                $set: { identitySessionId: sessionId, identityVerifiedAt: new Date() }
            }, { session: mongoSession, upsert: true });
            await PldAudit.create([{ clientId, websiteUsernameId, sessionId, action: "identity_verified" }], { session: mongoSession });
        });

        return PldIdentitySession.findById(row._id).lean();
    } catch (error) {
        const hadFallback = steps.some(s => s.attemptRole === "fallback" || s.attemptRole === "rescue");
        const updated = await PldIdentitySession.updateOne(lease, { $set: { status: "review", reason: "RECONCILIATION_PENDING", providerValidated: false, checkedAt: new Date(),
            providerSteps: steps, ...(hadFallback ? { fallbackUsed: true } : {}), ...(storedFiles.length ? { files: storedFiles, evidenceStatus: "pending" } : {}) } });
        if (updated.matchedCount === 1) await recordPldAlert(row, "pld_identity_unavailable");
        throw error;
    } finally {
        await PldIdentitySession.updateOne({ _id: row._id, processingUntil }, { $unset: { processingUntil: 1 } });
    }
};
