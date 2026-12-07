import { latestFiscalAttempt, isDeferredFiscalFailure } from "./fiscalRfcValidation.service.js";
import { declarationStatus } from "./pldDeclarations.service.js";
import PldDocument from "../models/PldDocument.js";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID, createHash, createHmac } from "node:crypto";
import PldIdentitySession from "../models/PldIdentitySession.js";
import PldCase from "../models/PldCase.js";
import PldAudit from "../models/PldAudit.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import { findPldFiscalEvidence, fiscalIdentityForIne, registeredPldRfc } from "./pldFiscal.service.js";
import { compareNames } from "../utils/nameComparison.js";
import { generarRfc } from "./rfc.service.js";
import { getDateTimeParts } from "../utils/dateTime.js";
import { inTransaction } from "../utils/mongoTransaction.js";
import { prepareRiskLock, acquireRiskLock } from "./risk/withdrawalRisk.service.js";
import { assertVerificamexConfigured } from "./verificamex.service.js";
import { archiveProviderFile, evidenceKey, evidenceContext, encryptJson, decryptJson } from "./pldEvidence.service.js";
import { normalizeDepositDeviceEvidence } from "../utils/depositDeviceEvidence.js";
import { recordPldBilling, recordPldAlert, alertSharedPldIdentity } from "./pldOperationalEvents.service.js";
import { getWithdrawalPldStatus, getPldPolicy } from "./withdrawalPld.service.js";
import { countryOfBirthFromCurp } from "./profileContact.service.js";
import { readIdentityProviderPolicy } from "./identityProviderPolicy.service.js";
import {
    identityProviderMode,
    identityFallbackProvider,
    snapshotIdentityProviderPolicy,
    evaluateIdentityCoverage
} from "../utils/identityProviderPolicy.js";
import {
    getIdentityProviderConfiguration,
    identityProviderConfigured
} from "../utils/identityProviderConfiguration.js";
import { initializeAwsIdentity, prepareAwsIdentity, openAwsIdentityCapture, expireAwsIdentity, completeAwsIdentity } from "./pldAwsIdentity.service.js";
import { confirmedConnectionNotSent } from "../utils/bankProviderPolicy.js";
import { processPldIntegralCorrection } from "./identityCorrection.service.js";

export const pldError = (status, code, message) => Object.assign(new Error(message), { status, code });
export const uuid = value => typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value);
const validations = ["INE", "CURP", "LIVENESS_DETECTION"];
export const consentVersion = "pld-identity-2026-11-27";
export const consentText = "Autorizo el tratamiento de mis datos de identificación y biométricos para verificar mi identidad, prevenir fraude e integrar evidencia de cumplimiento conforme al aviso de privacidad del comercio.";
const providerRequest = async (path, body, send = fetch, timeoutSeconds = 25) => {
    try { assertVerificamexConfigured(); }
    catch (error) { error.requestNotSentConfirmed = true; throw error; }
    let response;
    try {
        response = await send("https://api.verificamex.com/identity/" + path, {
            method: body ? "POST" : "GET", headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: "Bearer " + process.env.VERIFICAMEX_API_KEY.trim() },
            ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(timeoutSeconds * 1000), redirect: "error", cache: "no-store"
        });
    } catch (cause) {
        // El respaldo sólo es seguro cuando no se llegó a enviar la petición.
        const notSent = confirmedConnectionNotSent(cause) || ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED"].includes(cause?.code);
        throw Object.assign(pldError(503, "PLD_PROVIDER_UNAVAILABLE", "No fue posible completar la comunicación con Verificamex."), { requestNotSentConfirmed: notSent });
    }
    try {
        if (!response?.ok) throw new Error("provider");
        return await response.json();
    } catch { throw pldError(503, "PLD_PROVIDER_UNAVAILABLE", "No fue posible completar la comunicación con Verificamex."); }
};
/** La marca se conserva como recurso local, independiente del dominio y del entorno. */
const serverDirectory = path.basename(path.resolve(fileURLToPath(new URL("../", import.meta.url))));
const identityLogoPath = new URL(serverDirectory === "build"
    ? "../../public-build/shared/perfect-flow-wordmark.png"
    : "../../public/shared/perfect-flow-wordmark.png", import.meta.url);
let identityBranding;
function getIdentityBranding() {
    if (!identityBranding) {
        identityBranding = { primary_color: "#AD1C66", secondary_color: "#202938" };
        try {
            identityBranding.logo = "data:image/png;base64," + readFileSync(identityLogoPath).toString("base64");
        } catch {
            console.warn("PLD_BRANDING_ASSET_UNAVAILABLE");
        }
    }
    return { ...identityBranding };
}
export function identityCreationBody(sessionId, webhook = process.env.VERIFICAMEX_WEBHOOK_URL) {
    let callback;
    if (webhook) {
        try {
            callback = new URL(webhook);
            if (callback.protocol !== "https:" || callback.username || callback.password || callback.hash) throw new Error();
        } catch { throw pldError(503, "PLD_WEBHOOK_INVALID", "Configura una URL HTTPS para Verificamex."); }
        if (!/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(process.env.VERIFICAMEX_WEBHOOK_SECRET || "")) throw pldError(503, "PLD_WEBHOOK_INVALID", "Configura la firma del webhook.");
    }
    return { validations, liveness_threshold: 80, face_match_threshold: 90, only_mobile_devices: false,
        qr_validation: false, capture_user_location: false, political_affiliation: false,
        with_webhook_files: false, custom_branding: getIdentityBranding(), ...(callback ? { webhook: callback.href } : {}), optionals: { perfectFlowSessionId: sessionId } };
}
// El identificador de captura puede ser distinto del UUID de consulta del proveedor.
// El enlace firmado se conserva sin construirlo ni sustituirlo por form_url.
export const validVerificationUrl = (value, providerId) => {
    try {
        const url = new URL(value);
        return uuid(providerId) && url.protocol === "https:" &&
            ["kyc.verificamex.com", "validacionidentidad.com"].includes(url.hostname) &&
            !url.username && !url.password && !url.port && !url.hash &&
            /^\/verify\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(url.pathname) && Boolean(url.searchParams.get("t"));
    } catch { return false; }
};
export function parseIdentityCreation(result) {
    const data = result?.uuid ? result : result?.data || result || {};
    const providerId = data.uuid || data.id;
    const verificationUrl = data.verification_url;
    return data.status === "OPEN" && validVerificationUrl(verificationUrl, providerId)
        ? { providerId, verificationUrl } : null;
}
const usableIdentityLink = row => {
    if (!row.verificationUrl) return false;
    try { return validVerificationUrl(decryptJson(row.verificationUrl, evidenceContext(row, "verificationUrl")), row.providerId); }
    catch { return false; }
};
const expireLegacyLink = async row => {
    await PldIdentitySession.updateOne({ _id: row._id, status: "open", providerId: row.providerId }, {
        $set: { status: "unavailable", reason: "LEGACY_PROVIDER_LINK" }, $unset: { activeKey: 1 }
    });
    return await PldIdentitySession.findById(row._id).select("+verificationUrl").lean();
};
export function evaluateIdentity(data, expectedName, now = new Date(), { allowCorrectionAnalysis = false } = {}) {
    if (data.status === "FAILED") return { status: "failed", reason: "PROVIDER_REJECTED" };
    if (data.status !== "FINISHED") return { status: data.status === "VERIFYING" ? "verifying" : "open" };
    if (data.result !== 100 || (data.errors !== null && data.errors !== undefined && (!Array.isArray(data.errors) || data.errors.length)) ||
        !Array.isArray(data.validations) || !validations.every(v => data.validations.includes(v)) ||
        typeof data.coincidence !== "number" || data.coincidence < 90 || data.coincidence > 100)
        return { status: "review", reason: "PROVIDER_CHECKS_NOT_APPROVED" };
    const ocr = data.ocr?.ocr_frontal || {};
    const date = typeof ocr.fecha_nacimiento === "string" ? ocr.fecha_nacimiento.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, "$3-$2-$1") : "";
    const upper = value => typeof value === "string" ? value.trim().toLocaleUpperCase("es-MX") : value;
    const identity = { nombres: upper(ocr.nombres), apellidoPaterno: upper(ocr.primer_apellido), apellidoMaterno: upper(ocr.segundo_apellido) || "", fechaNacimiento: date };
    const expiry = String(ocr.vigencia || "").match(/^(?:\d{4}-)?(\d{4})$/)?.[1];
    const curp = data.document_data?.curp;
    const legalName = [identity.nombres, identity.apellidoPaterno, identity.apellidoMaterno].filter(Boolean).join(" ");
    let nameDecision = "no_match";
    try {
        generarRfc(identity);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^[A-Z]{4}\d{6}[A-Z0-9]{8}$/.test(curp || "") ||
            curp.slice(4, 10) !== date.slice(2).replace(/-/g, "") ||
            !expiry || Number(expiry) < now.getUTCFullYear()) throw new Error();
        const cutoff = new Date(now);
        cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 18);
        if (date > cutoff.toISOString().slice(0, 10)) return { status: "review", reason: "AGE_REVIEW" };
        nameDecision = compareNames(legalName, expectedName).decision;
        if (nameDecision === "no_match" || (nameDecision !== "match" && !allowCorrectionAnalysis)) throw new Error();
    } catch { return { status: "review", reason: "IDENTITY_DATA_MISMATCH" }; }
    const nameMatchesExpected = nameDecision === "match";
    const countryOfBirth = countryOfBirthFromCurp(curp);
    // Extrae datos oficiales corroborados exclusivamente de bloques oficiales (CURP/RENAPO/official_data), nunca de ocr_frontal.
    const officialBlock = data.curp_data || data.renapo || data.official_citizen || data.official_data || null;
    const normDate = raw => typeof raw === "string"
        ? raw.trim().replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, "$3-$2-$1")
        : "";
    const officialCitizen = officialBlock && typeof officialBlock === "object"
        ? {
            curp: upper(officialBlock.curp || ""),
            nombres: upper(officialBlock.nombres || officialBlock.nombre || ""),
            primerApellido: upper(officialBlock.primer_apellido || officialBlock.primerApellido || officialBlock.apellido_paterno || ""),
            segundoApellido: upper(officialBlock.segundo_apellido || officialBlock.segundoApellido || officialBlock.apellido_materno || ""),
            fechaNacimiento: normDate(officialBlock.fecha_nacimiento || officialBlock.fechaNacimiento || "")
        }
        : null;
    const hasCompleteOfficialCitizen = Boolean(
        officialCitizen && officialCitizen.curp && officialCitizen.nombres && officialCitizen.primerApellido && officialCitizen.fechaNacimiento
    );
    return { status: nameMatchesExpected ? "verified" : "identity_discrepancy", ...(nameMatchesExpected ? {} : { reason: "IDENTITY_DATA_MISMATCH" }), officialCitizen: hasCompleteOfficialCitizen ? officialCitizen : null, identity: { ...identity, legalName, curp, expiryYear: Number(expiry),
        ...(countryOfBirth ? { countryOfBirth, countryOfBirthSource: "validated_curp" } : {}),
        nationality: "MEXICANA", nationalitySource: "validated_ine", documentType: "CREDENCIAL PARA VOTAR", documentIssuer: "INSTITUTO NACIONAL ELECTORAL",
        address: typeof ocr.domicilio === "string" ? upper(ocr.domicilio).slice(0, 500) : null,
        documentId: typeof data.document_data?.cic === "string" && data.document_data.cic.trim() ? data.document_data.cic.slice(0, 30) : typeof data.document_data?.id_ciudadano === "string" && data.document_data.id_ciudadano.trim() ? data.document_data.id_ciudadano.slice(0, 30) : null,
        documentIdType: typeof data.document_data?.cic === "string" && data.document_data.cic.trim() ? "CIC" : typeof data.document_data?.id_ciudadano === "string" && data.document_data.id_ciudadano.trim() ? "IDENTIFICADOR CIUDADANO" : null } };
}
export const presentIdentitySession = (row, { withdrawalSessionId, captureRequired = true } = {}) => {
    const mode = row.providerMode || "verificamex_v3";
    const isAws = ["aws_verificamex_hybrid", "aws_only"].includes(mode);
    const officialPending = mode === "aws_only" && row.status === "verified";
    const unavailableCapture = isAws && row.status === "open" && !getIdentityProviderConfiguration().awsCaptureReady;
    const status = officialPending ? "review" : unavailableCapture ? "unavailable" : row.status;
    return {
        sessionId: row.sessionId,
        status,
        reason: officialPending ? "OFFICIAL_IDENTITY_CHECKS_REQUIRED" : unavailableCapture ? "AWS_LIVENESS_CAPTURE_UNAVAILABLE" : row.reason || null,
        ...(row.correctionId ? { correctionId: row.correctionId } : {}),
        ...(row.correctionStatus && row.correctionStatus !== "none" ? { correctionStatus: row.correctionStatus } : {}),
        providerStatus: row.providerStatus || null,
        providerMode: mode,
        fallbackUsed: Boolean(row.fallbackUsed),
        uncoveredServices: Array.isArray(row.uncoveredServices) ? row.uncoveredServices : [],
        providerSteps: Array.isArray(row.providerSteps) ? row.providerSteps : [],
        verified: status === "verified",
        result: row.result ?? null,
        faceMatch: row.faceMatch ?? null,
        awsConfidence: row.awsConfidence ?? null,
        providerValidated: mode !== "aws_only" && (status === "verified" || (status === "verifying" && row.providerValidated === true)),
        evidenceCount: row.files?.length || 0,
        evidenceStatus: row.evidenceStatus || "pending",
        checkedAt: row.checkedAt || null,
        ...(isAws && status === "open" && captureRequired && withdrawalSessionId && row.awsWithdrawalSessionId === withdrawalSessionId
            ? {
                awsLiveness: {
                    pendingStart: !row.awsCaptureStartedAt,
                    ...(row.awsLivenessSessionId ? { sessionId: row.awsLivenessSessionId, expiresAt: row.awsLivenessExpiresAt } : {}),
                    region: row.awsLivenessRegion
                }
            }
            : {}),
        ...(!isAws && ["open", "verifying"].includes(row.status) && usableIdentityLink(row)
            ? { verificationUrl: decryptJson(row.verificationUrl, evidenceContext(row, "verificationUrl")) }
            : {})
    };
};

async function resolveActiveIdentityPolicy(overridePolicy) {
    if (overridePolicy) return overridePolicy;
    return readIdentityProviderPolicy();
}

export async function startIdentity({ clientId, websiteUsernameId, customerName, idempotencyKey, body, requestId, withdrawalSessionId, identityPolicy, awsDeps }, send = fetch) {
    if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey))
        throw pldError(400, "IDEMPOTENCY_KEY_REQUIRED", "Indica Idempotency-Key de 8 a 128 caracteres.");
    if (body.biometricConsent !== true || body.consentVersion !== consentVersion)
        throw pldError(400, "PLD_CONSENT_REQUIRED", "Confirma el consentimiento biométrico vigente.");
    if (process.env.PLD_IDENTITY_ENABLED === "false") throw pldError(403, "PLD_IDENTITY_DISABLED", "El comercio no tiene habilitada la verificación de identidad de Perfect Flow.");
    if ((await getPldPolicy(clientId)).pldEnabled === false) throw pldError(403, "PLD_IDENTITY_DISABLED", "Identificación PLD desactivada por el comercio.");
    evidenceKey();
    const scope = { clientId, websiteUsernameId, idempotencyKey };
    const activeKey = createHash("sha256").update(JSON.stringify([clientId, websiteUsernameId])).digest("hex");
    const prior = await PldIdentitySession.findOne(scope).select("+verificationUrl").lean();
    if (prior) {
        if (compareNames(prior.customerName, customerName).decision !== "match") throw pldError(409, "IDEMPOTENCY_CONFLICT", "La sesión pertenece a otra identidad.");
        const isAwsPrior = ["aws_verificamex_hybrid", "aws_only"].includes(prior.providerMode);
        if (isAwsPrior && prior.awsWithdrawalSessionId && prior.awsWithdrawalSessionId !== withdrawalSessionId)
            throw pldError(409, "PLD_IDENTITY_CONFLICT", "La verificación está vinculada a otro retiro.");
        if (isAwsPrior) return { row: await expireAwsIdentity(prior), reused: true };
        if (!isAwsPrior && prior.status === "open" && !usableIdentityLink(prior)) return { row: await expireLegacyLink(prior), reused: true };
        return { row: prior, reused: true };
    }
    const active = await PldIdentitySession.findOne({ activeKey }).select("+verificationUrl").lean();
    if (active) {
        if (compareNames(active.customerName, customerName).decision !== "match") throw pldError(409, "PLD_IDENTITY_CONFLICT", "Ya hay una validación activa para este usuario.");
        const isAwsActive = ["aws_verificamex_hybrid", "aws_only"].includes(active.providerMode);
        if (isAwsActive) {
            const current = await expireAwsIdentity(active);
            if (current.activeKey) {
                if (current.awsWithdrawalSessionId && current.awsWithdrawalSessionId !== withdrawalSessionId)
                    throw pldError(409, "PLD_IDENTITY_CONFLICT", "La verificación está vinculada a otro retiro.");
                return { row: current, reused: true };
            }
        } else if (active.status === "open" && !usableIdentityLink(active)) {
            const retired = await expireLegacyLink(active);
            if (retired?.status !== "unavailable") return { row: retired, reused: true };
        } else return { row: active, reused: true };
    }
    if (body.reverify !== true) {
        const dossier = await PldCase.findOne({ clientId, websiteUsernameId }).lean();
        const verified = dossier?.identitySessionId && await PldIdentitySession.findOne({ clientId, websiteUsernameId, sessionId: dossier.identitySessionId, status: "verified", providerMode: { $ne: "aws_only" } }).select("+identity").lean();
        if (verified?.identity) {
            const identity = decryptJson(verified.identity, evidenceContext(verified, "identity"));
            if (identity.expiryYear >= new Date().getUTCFullYear() && compareNames(identity.legalName, customerName).decision === "match") return { row: verified, reused: true };
        }
    }
    const policy = snapshotIdentityProviderPolicy(await resolveActiveIdentityPolicy(identityPolicy));
    const mode = identityProviderMode(policy);
    const fallback = identityFallbackProvider(policy);
    const config = getIdentityProviderConfiguration();
    const awsCaptureReady = config.awsCaptureReady || Boolean(awsDeps?.livenessClient);
    if (mode === "verificamex_v3" && !fallback) assertVerificamexConfigured();
    if (mode === "aws_verificamex_hybrid" && awsCaptureReady) assertVerificamexConfigured();
    if (policy.primaryProvider === "aws" && !awsCaptureReady) {
        throw pldError(503, "AWS_LIVENESS_CAPTURE_UNAVAILABLE", "La captura oficial de Face Liveness no está habilitada en este despliegue. El comercio debe configurar Verificamex.");
    }
    if (policy.primaryProvider === "aws" && !withdrawalSessionId && !awsDeps?.livenessClient)
        throw pldError(409, "AWS_WITHDRAWAL_PORTAL_REQUIRED", "La identidad con Amazon AWS se captura dentro de la sesión de retiro de Perfect Flow.");
    if (!awsDeps?.livenessClient && !evaluateIdentityCoverage(policy).plannedComplete) {
        throw pldError(503, "PLD_IDENTITY_COVERAGE_INCOMPLETE", "La configuración de identidad no cubre todos los controles obligatorios.");
    }
    const sessionId = randomUUID();
    const consent = { version: consentVersion, text: consentText, acceptedAt: new Date(), requestId,
        ...normalizeDepositDeviceEvidence({ deviceId: body.deviceId, clientIp: body.clientIp, gameIp: body.gameIp }) };
    let row;
    try {
        row = await PldIdentitySession.create({ ...scope, activeKey, customerName, sessionId, providerMode: mode, policySnapshot: policy, status: "creating",
            ...(policy.primaryProvider === "aws" && withdrawalSessionId ? { awsWithdrawalSessionId: withdrawalSessionId, awsPreparationExpiresAt: new Date(Date.now() + 15 * 60000) } : {}),
            consent: encryptJson(consent, evidenceContext({ clientId, websiteUsernameId, sessionId }, "consent")) });
    } catch (error) {
        if (error.code !== 11000) throw error;
        const prior = await PldIdentitySession.findOne({ $or: [scope, { activeKey }] }).select("+verificationUrl").lean();
        if (!prior || compareNames(prior.customerName, customerName).decision !== "match") throw pldError(409, "PLD_IDENTITY_CONFLICT", "Ya hay una validación activa.");
        if (prior.awsWithdrawalSessionId && prior.providerMode !== "verificamex_v3" && prior.awsWithdrawalSessionId !== withdrawalSessionId)
            throw pldError(409, "PLD_IDENTITY_CONFLICT", "La verificación está vinculada a otro retiro.");
        return { row: prior, reused: true };
    }

    const startVerificamex = (fallbackUsed = false, initialSteps = []) =>
        startVerificamexForRow({ row, policy, send, requestId, fallbackUsed, initialSteps });

    try {
        if (policy.primaryProvider === "aws") {
            if (withdrawalSessionId) {
                const prepared = await prepareAwsIdentity({ row, mode, withdrawalSessionId }, { aws: awsDeps });
                return { row: prepared, reused: false };
            }
            try {
                const created = await initializeAwsIdentity({ row, policy, mode }, { aws: awsDeps });
                return { row: created, reused: false };
            } catch (awsError) {
                if (fallback === "verificamex" && awsError.requestNotSentConfirmed === true && identityProviderConfigured("verificamex", config)) {
                    const fallbackRow = await startVerificamex(true, [
                        { step: "aws_session_init", provider: "aws", status: "unavailable", at: new Date(), detail: awsError.code || "AWS_UNAVAILABLE" }
                    ]);
                    return { row: fallbackRow, reused: false };
                }
                throw awsError;
            }
        }
        try {
            const created = await startVerificamex(false, []);
            return { row: created, reused: false };
        } catch (vmexError) {
            if (fallback === "aws" && vmexError.requestNotSentConfirmed === true && Boolean(awsDeps?.livenessClient)) {
                const fallbackRow = await initializeAwsIdentity({
                    row,
                    policy,
                    mode: "aws_only",
                    fallbackUsed: true,
                    initialSteps: [{ step: "verificamex_session_init", provider: "verificamex", status: "unavailable", at: new Date(), detail: vmexError.code || "PLD_PROVIDER_UNAVAILABLE" }]
                }, { aws: awsDeps });
                return { row: fallbackRow, reused: false };
            }
            throw vmexError;
        }
    } catch (error) {
        await PldIdentitySession.updateOne({ _id: row._id, status: "creating" }, { $set: { status: "unavailable", reason: error.requestNotSentConfirmed === true ? "CREATION_NOT_CONFIRMED" : "RECONCILIATION_PENDING" },
            ...(error.requestNotSentConfirmed === true ? { $unset: { activeKey: 1 } } : {}) });
        await recordPldAlert(row, "pld_identity_unavailable");
        throw error;
    }
}

/** Abre Verificamex para el intento reservado. No vuelve a crear cuando el envío anterior es incierto. */
async function startVerificamexForRow({ row, policy, send, requestId, fallbackUsed = false, initialSteps = [], claim }) {
    const { sessionId, clientId, websiteUsernameId } = row;
    const payload = identityCreationBody(sessionId);
    const result = await providerRequest("v3/identity/sessions", payload, send, policy?.providers?.verificamex?.timeoutSeconds || 25);
    const confirmed = parseIdentityCreation(result);
    if (!confirmed) {
        const data = result?.uuid ? result : result?.data || result || {};
        let host = null, hasSignedToken = false, capturePathValid = false;
        try {
            const url = new URL(data.verification_url);
            host = url.hostname;
            hasSignedToken = Boolean(url.searchParams.get("t"));
            capturePathValid = /^\/verify\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(url.pathname);
        } catch {}
        console.error("PLD_PROVIDER_RESPONSE_INVALID", {
            requestId, sessionId, providerIdValid: uuid(data.uuid || data.id),
            statusOpen: data.status === "OPEN", host, hasSignedToken, capturePathValid
        });
        throw pldError(503, "PLD_PROVIDER_RESPONSE_INVALID", "El proveedor no devolvió una sesión válida.");
    }
    const { providerId, verificationUrl } = confirmed;
    const steps = [
        ...initialSteps,
        { step: "verificamex_session", provider: "verificamex", status: "open", at: new Date(), detail: fallbackUsed ? "fallback" : "primary" }
    ];
    const saved = await PldIdentitySession.updateOne(claim || { _id: row._id, status: "creating" }, { $set: {
        providerId,
        providerMode: "verificamex_v3",
        fallbackUsed,
        uncoveredServices: [],
        providerSteps: steps,
        verificationUrl: encryptJson(verificationUrl, evidenceContext(row, "verificationUrl")),
        status: "open",
        providerStatus: "OPEN",
        nextCheckAt: new Date(Date.now() + 10000)
    } });
    if (saved.matchedCount !== 1) throw pldError(409, "PLD_IDENTITY_CONFLICT", "La verificación cambió. Consulta su estado.");
    await PldCase.updateOne({ clientId, websiteUsernameId }, { $setOnInsert: { clientId, websiteUsernameId } }, { upsert: true });
    await PldAudit.create({ clientId, websiteUsernameId, sessionId, action: "identity_session_created", requestId });
    return await PldIdentitySession.findById(row._id).select("+verificationUrl").lean();
}

/** Sólo el portal de retiro puede abrir la captura; el respaldo conserva la misma referencia Perfect Flow. */
export async function openDeferredAwsIdentity(row, { withdrawalSessionId, requestId }, deps = {}) {
    try {
        return await openAwsIdentityCapture(row, { withdrawalSessionId }, deps);
    } catch (error) {
        const claim = error.captureClaim;
        if (!claim) throw error;
        const policy = row.policySnapshot;
        const steps = [...(row.providerSteps || []), { step: "aws_session_init", provider: "aws", status: "unavailable",
            at: new Date(), detail: "not_sent_confirmed" }];
        if (identityFallbackProvider(policy) === "verificamex" && identityProviderConfigured("verificamex", getIdentityProviderConfiguration())) {
            const changed = await PldIdentitySession.updateOne(claim, { $set: { providerMode: "verificamex_v3",
                providerSteps: steps, fallbackUsed: true } });
            if (changed.matchedCount !== 1) throw pldError(409, "PLD_IDENTITY_CONFLICT", "La verificación cambió. Consulta su estado.");
            try {
                const fallback = await startVerificamexForRow({ row, policy, send: deps.send || fetch, requestId,
                    fallbackUsed: true, initialSteps: steps, claim });
                return { identity: fallback };
            } catch (fallbackError) {
                await PldIdentitySession.updateOne(claim, { $set: { status: "unavailable", reason: fallbackError.requestNotSentConfirmed === true ? "CREATION_NOT_CONFIRMED" : "RECONCILIATION_PENDING" },
                    ...(fallbackError.requestNotSentConfirmed === true ? { $unset: { activeKey: 1 } } : {}) });
                await recordPldAlert(row, "pld_identity_unavailable");
                throw fallbackError;
            }
        }
        await PldIdentitySession.updateOne(claim, { $set: { status: "unavailable", reason: "CREATION_NOT_CONFIRMED", providerSteps: steps },
            $unset: { activeKey: 1 } });
        await recordPldAlert(row, "pld_identity_unavailable");
        throw error;
    }
}

export { completeAwsIdentity };
const terminal = ["verified", "review", "failed", "unavailable"];
const finalProviderStates = ["FINISHED", "FAILED"];
const finalIdentityStates = ["verified", "review", "failed"];
const evidenceStates = [...finalIdentityStates, "verifying"];
const processingLeaseMs = 90000;
const nextEvidenceCheck = (row, base = 15000) => new Date(Date.now() + Math.min(300000, base * Math.pow(2, Math.min(5, row.evidenceAttempts || 0))));
const leaseFilter = row => ({ _id: row._id, processingUntil: row.processingUntil });
const localIdentity = row => PldIdentitySession.findById(row._id).select("+verificationUrl").lean();

async function getIdentityDetails(row, send) {
    const result = await providerRequest("v2/identity/sessions/" + encodeURIComponent(row.providerId) + "?include=ine,renapo,files&with_binaries=false", undefined, send, row.policySnapshot?.providers?.verificamex?.timeoutSeconds || 25);
    const data = result?.data;
    if (data?.object !== "VerificationSession" || data.id !== row.providerId ||
        data.optionals?.perfectFlowSessionId !== row.sessionId || !["OPEN", "VERIFYING", "FINISHED", "FAILED"].includes(data.status))
        throw pldError(503, "PLD_PROVIDER_RESPONSE_INVALID", "La respuesta no corresponde a la sesión.");
    return data;
}

/** El proveedor puede entregar files directamente o en files.data. Nunca guardar enlaces temporales. */
export function identityEvidenceFiles(data) {
    if (Array.isArray(data?.files)) return data.files;
    if (Array.isArray(data?.files?.data)) return data.files.data;
    return null;
}

async function archiveFinalEvidence(row, data, archive, send) {
    const files = identityEvidenceFiles(data);
    const references = new Map((row.files || []).map(file => [file.providerFileId, file]));
    const requiresCapture = data.status === "FINISHED" && data.result === 100;
    let pending = !files || files.length > 50;
    const seen = new Set();
    if (!pending) {
        const missing = [];
        for (const file of files) {
            if (typeof file?.id !== "string" || seen.has(file.id)) { pending = true; continue; }
            seen.add(file.id);
            if (!references.has(file.id)) missing.push(file);
        }
        // Dos descargas por expediente, sin cargar videos de los 50 archivos en memoria a la vez.
        // Los avances se guardan tras cada grupo; GridFS recupera el archivo por su ID determinista tras un reinicio.
        for (let offset = 0; offset < missing.length; offset += 2) {
            const batch = missing.slice(offset, offset + 2);
            const results = await Promise.allSettled(batch.map(file => Promise.resolve().then(() => archive(row, file, send))));
            for (let index = 0; index < batch.length; index++) {
                const file = batch[index], result = results[index];
                if (result.status === "fulfilled") references.set(file.id, result.value);
                else {
                    pending = true;
                    console.error("PLD_EVIDENCE_ARCHIVE_PENDING", { sessionId: row.sessionId, mimeType: file.mime_type, code: result.reason?.code || result.reason?.name });
                }
            }
            const processingUntil = new Date(Date.now() + processingLeaseMs);
            const saved = await PldIdentitySession.updateOne(leaseFilter(row), { $set: { files: [...references.values()], processingUntil } });
            if (saved.matchedCount !== 1) throw pldError(409, "PLD_EVIDENCE_LEASE_CHANGED", "La recuperación de evidencias cambió de proceso.");
            row.processingUntil = processingUntil;
        }
        if (requiresCapture) {
            const stored = [...references.values()];
            if (!stored.some(file => ["ID_FRONT", "INE_FRONT"].includes(file.type)) ||
                !stored.some(file => ["ID_BACK", "INE_BACK"].includes(file.type)) ||
                !stored.some(file => ["video/webm", "video/mp4"].includes(file.mimeType))) pending = true;
        }
    }
    const evidenceStatus = pending ? "pending" : references.size ? "complete" : "not_available";
    return {
        files: [...references.values()],
        evidenceStatus,
        evidenceCheckedAt: new Date(),
        evidenceAttempts: (row.evidenceAttempts || 0) + 1,
        evidenceNextCheckAt: pending ? nextEvidenceCheck(row) : null
    };
}

/** Vincula una identidad definitivamente verificada sólo cuando se conservó toda su evidencia. */
async function finalizeIdentity(row, evaluated, evidence) {
    const { clientId, websiteUsernameId, sessionId } = row;
    const existingProfile = await WithdrawalProfile.findOne({ clientId, websiteUsernameId }).select("+curpEncrypted +curpDigest").lean();
    if (existingProfile?.webSiteKycStatus === "verified") {
        const persisted = await PldIdentitySession.updateOne(
            { ...leaseFilter(row), status: "verifying" },
            { $set: { ...evidence } }
        );
        if (persisted.matchedCount !== 1) throw pldError(409, "PLD_EVIDENCE_LEASE_CHANGED", "La recuperación de evidencias cambió de proceso.");
        const officialCitizen = evaluated.officialCitizen || null;
        const correction = await processPldIntegralCorrection({
            row: { ...row, ...evidence },
            profile: existingProfile,
            identity: evaluated.identity,
            backEvidenceValid: true,
            backConsistencyResult: "match",
            officialIne: { checked: true, valid: true },
            officialCurp: {
                checked: true,
                valid: true,
                officialCorroborated: Boolean(officialCitizen),
                officialCitizen
            },
            officialCitizen
        });
        if (correction.handled) {
            if (correction.outcome === "auto_apply") {
                await correction.apply({ expectedPldLeaseUntil: row.processingUntil });
                return;
            }
            const curpDigest = createHmac("sha256", evidenceKey()).update(JSON.stringify([clientId, evaluated.identity.curp])).digest("hex");
            const reviewUpdated = await PldIdentitySession.updateOne(
                { ...leaseFilter(row), status: "verifying" },
                {
                    $set: {
                        ...evidence,
                        status: "review",
                        providerValidated: false,
                        reason: correction.reason || "IDENTITY_DATA_MISMATCH",
                        ...(correction.correctionId ? { correctionId: correction.correctionId, correctionStatus: "pending_review" } : {}),
                        curpDigest,
                        identity: encryptJson(evaluated.identity, evidenceContext(row, "identity"))
                    },
                    $unset: { activeKey: 1 }
                }
            );
            if (reviewUpdated.matchedCount !== 1) {
                throw pldError(409, "PLD_EVIDENCE_LEASE_CHANGED", "La recuperación de evidencias cambió de proceso.");
            }
            await PldAudit.create({ clientId, websiteUsernameId, sessionId, action: "identity_evidence_archived" });
            await recordPldAlert(row, "pld_identity_review");
            return;
        }
    }
    if (evaluated.status === "identity_discrepancy") {
        await PldIdentitySession.updateOne(
            { ...leaseFilter(row), status: "verifying" },
            { $set: { ...evidence, status: "review", providerValidated: false, reason: "IDENTITY_DATA_MISMATCH" }, $unset: { activeKey: 1 } }
        );
        await recordPldAlert(row, "pld_identity_review");
        return;
    }
    await prepareRiskLock(clientId, websiteUsernameId);
    await inTransaction(async session => {
        await acquireRiskLock(clientId, websiteUsernameId, session);
        const profile = await WithdrawalProfile.findOne({ clientId, websiteUsernameId }).session(session);
        const existing = await PldCase.findOne({ clientId, websiteUsernameId }).session(session);
        const identity = evaluated.identity;
        const conflict = profile?.webSiteKycStatus === "verified" &&
            (compareNames(profile.customerName, identity.legalName).decision !== "match" || profile.fiscalIdentity?.fechaNacimiento !== identity.fechaNacimiento);
        const oldIdentity = existing?.identitySessionId && await PldIdentitySession.findOne({ clientId, websiteUsernameId, sessionId: existing.identitySessionId }).select("+identity").session(session);
        const previous = oldIdentity?.identity ? decryptJson(oldIdentity.identity, evidenceContext(oldIdentity, "identity")) : null;
        const mismatch = conflict || previous && previous.curp !== identity.curp;
        const state = mismatch ? "review" : "verified";
        const curpDigest = createHmac("sha256", evidenceKey()).update(JSON.stringify([clientId, identity.curp])).digest("hex");
        const updated = await PldIdentitySession.updateOne({ ...leaseFilter(row), status: "verifying" }, { $set: {
            ...evidence, status: state, providerValidated: !mismatch, reason: mismatch ? "PREVIOUS_IDENTITY_CONFLICT" : null,
            curpDigest, identity: encryptJson(identity, evidenceContext(row, "identity")) }, $unset: { activeKey: 1 } }, { session });
        if (updated.matchedCount !== 1) throw pldError(409, "PLD_EVIDENCE_LEASE_CHANGED", "La recuperación de evidencias cambió de proceso.");
        await PldAudit.create([{ clientId, websiteUsernameId, sessionId, action: "identity_evidence_archived" }], { session });
        if (mismatch) { await recordPldAlert(row, "pld_identity_review", [], session); return; }
        await alertSharedPldIdentity(row, curpDigest, session);
        if (profile?.webSiteKycStatus !== "verified" || profile.kycReferenceId !== row.providerId) {
            const fiscal = generarRfc(identity);
            const nowParts = getDateTimeParts();
            const priorFiscal = await findPldFiscalEvidence({ clientId, websiteUsernameId }, profile, session, identity);
            const fiscalIdentity = fiscalIdentityForIne(profile, identity, fiscal.rfc, priorFiscal, nowParts);
            await WithdrawalProfile.updateOne({ clientId, websiteUsernameId }, { $set: {
                customerName: identity.legalName, webSiteKycStatus: "verified", kycProvider: "verificamex_v3", kycReferenceId: row.providerId,
                kycVerifiedDate: nowParts.date, kycVerifiedTime: nowParts.time, fiscalIdentity
            } }, { session, upsert: true, runValidators: true });
            if (fiscalIdentity.satValidationId) await PldAudit.create([{ clientId, websiteUsernameId, sessionId,
                action: "fiscal_evidence_reused", evidenceId: fiscalIdentity.satValidationId }], { session });
        }
        await PldCase.updateOne({ clientId, websiteUsernameId }, { $set: { identitySessionId: sessionId, identityVerifiedAt: new Date() } }, { session, upsert: true });
        await PldAudit.create([{ clientId, websiteUsernameId, sessionId, action: "identity_verified" }], { session });
    });
}

/** Cola durable: el dictamen del proveedor ya fue consultado; descargar/completar no bloquea la respuesta HTTP. */
export async function reconcileIdentityEvidence(row, { send = fetch, archive = archiveProviderFile, force = false } = {}) {
    if (["aws_verificamex_hybrid", "aws_only"].includes(row?.providerMode) || !row?.providerId || !evidenceStates.includes(row.status) || !finalProviderStates.includes(row.providerStatus) ||
        ["complete", "not_available"].includes(row.evidenceStatus)) return row;
    const now = new Date();
    const locked = await PldIdentitySession.findOneAndUpdate({
        _id: row._id, status: { $in: evidenceStates },
        providerId: row.providerId, providerStatus: { $in: finalProviderStates },
        $and: [
            { $or: [{ evidenceStatus: "pending" }, { evidenceStatus: { $exists: false } }] },
            { $or: [{ processingUntil: null }, { processingUntil: { $lte: now } }] },
            ...(force ? [] : [{ $or: [{ evidenceNextCheckAt: null }, { evidenceNextCheckAt: { $lte: now } }] }])
        ]
    }, { $set: { processingUntil: new Date(Date.now() + processingLeaseMs) } }, { new: true }).lean();
    if (!locked) return await localIdentity(row) || row;
    try {
        const data = await getIdentityDetails(locked, send);
        if (!finalProviderStates.includes(data.status)) throw pldError(503, "PLD_EVIDENCE_PENDING", "Las evidencias del proveedor siguen pendientes.");
        const evaluated = evaluateIdentity(data, locked.customerName, new Date(), { allowCorrectionAnalysis: true });
        const finalizable = ["verified", "identity_discrepancy"].includes(evaluated.status);
        // No confiar en el mensaje anterior si el proveedor rectificó el resultado mientras se archivaba.
        if (locked.status === "verifying" && !finalizable) {
            await recordPldAlert(locked, "pld_identity_" + evaluated.status);
            await PldIdentitySession.updateOne(leaseFilter(locked), { $set: { providerStatus: data.status,
                providerValidated: false, status: evaluated.status, reason: evaluated.reason || null }, $unset: { activeKey: 1 } });
        }
        const evidence = await archiveFinalEvidence(locked, data, archive, send);
        if (locked.status === "verifying" && finalizable) {
            if (evidence.evidenceStatus === "complete") await finalizeIdentity(locked, evaluated, evidence);
            else await PldIdentitySession.updateOne(leaseFilter(locked), { $set: { ...evidence, providerValidated: evaluated.status === "verified", reason: "EVIDENCE_ARCHIVING" } });
        } else {
            const saved = await PldIdentitySession.updateOne(leaseFilter(locked), { $set: evidence });
            if (saved.matchedCount === 1 && evidence.evidenceStatus === "complete") {
                await PldAudit.create({ clientId: locked.clientId, websiteUsernameId: locked.websiteUsernameId, sessionId: locked.sessionId, action: "identity_evidence_archived" });
            }
        }
    } catch (error) {
        await PldIdentitySession.updateOne(leaseFilter(locked), { $set: { evidenceStatus: "pending", evidenceCheckedAt: new Date(), evidenceAttempts: (locked.evidenceAttempts || 0) + 1, evidenceNextCheckAt: nextEvidenceCheck(locked, 30000) } });
        throw error;
    } finally {
        await PldIdentitySession.updateOne(leaseFilter(locked), { $unset: { processingUntil: 1 } });
    }
    return PldIdentitySession.findById(locked._id).lean();
}

export async function refreshIdentity(row, { send = fetch, force = false, localOnly = false } = {}) {
    if (["aws_verificamex_hybrid", "aws_only"].includes(row?.providerMode)) return expireAwsIdentity(row);
    // Un GET del navegador nunca vuelve a consultar o descargar un dictamen final ya recibido ni sesiones AWS locales.
    if (localOnly || !row.providerId || ["aws_verificamex_hybrid", "aws_only"].includes(row.providerMode) || terminal.includes(row.status) || finalProviderStates.includes(row.providerStatus)) return row;
    const now = new Date();
    const locked = await PldIdentitySession.findOneAndUpdate({ _id: row._id, status: { $in: ["open", "verifying"] },
        $and: [{ providerStatus: { $ne: "FINISHED" } }, { providerStatus: { $ne: "FAILED" } },
            { $or: [{ processingUntil: null }, { processingUntil: { $lte: now } }] },
            ...(force ? [] : [{ $or: [{ nextCheckAt: null }, { nextCheckAt: { $lte: now } }] }])]
    }, { $set: { processingUntil: new Date(Date.now() + processingLeaseMs), nextCheckAt: new Date(Date.now() + 15000) } }, { new: true });
    if (!locked) return await localIdentity(row) || row;
    try {
        const data = await getIdentityDetails(locked, send);
        const evaluated = evaluateIdentity(data, row.customerName, new Date(), { allowCorrectionAnalysis: true });
        await recordPldBilling(row, data.status);
        const common = { providerStatus: data.status, result: typeof data.result === "number" ? data.result : null,
            faceMatch: typeof data.coincidence === "number" ? data.coincidence : null, checkedAt: new Date() };
        if (finalProviderStates.includes(data.status)) Object.assign(common, { evidenceStatus: "pending", evidenceNextCheckAt: new Date(), nextCheckAt: null });
        if (["review", "failed"].includes(evaluated.status)) await recordPldAlert(row, "pld_identity_" + evaluated.status);
        const accepted = evaluated.status === "verified";
        const needsFinalize = ["verified", "identity_discrepancy"].includes(evaluated.status);
        const status = needsFinalize ? "verifying" : evaluated.status;
        await PldIdentitySession.updateOne(leaseFilter(locked), { $set: { ...common, status, providerValidated: accepted,
            reason: needsFinalize ? "EVIDENCE_ARCHIVING" : evaluated.reason || null }, ...(terminal.includes(status) ? { $unset: { activeKey: 1 } } : {}) });
    } catch (error) {
        await PldIdentitySession.updateOne({ ...leaseFilter(locked), status: { $in: ["open", "verifying"] } }, { $set: { reason: "RECONCILIATION_PENDING" } });
        await recordPldAlert(row, "pld_identity_unavailable");
        throw error;
    } finally {
        await PldIdentitySession.updateOne(leaseFilter(locked), { $unset: { processingUntil: 1 } });
    }
    return PldIdentitySession.findById(row._id).select("+verificationUrl").lean();
}
export async function caseSummary(clientId, websiteUsernameId, exportAll = false) {
    const profile = await WithdrawalProfile.findOne({ clientId, websiteUsernameId }).lean();
    const dossier = await PldCase.findOne({ clientId, websiteUsernameId }).select("+profile +declarations +declarationsReview").lean();
    const identity = dossier?.identitySessionId ? await PldIdentitySession.findOne({ clientId, websiteUsernameId, sessionId: dossier.identitySessionId }).select("+identity").lean() : null;
    const identityData = identity?.status === "verified" && identity.providerMode !== "aws_only" && identity.identity ? decryptJson(identity.identity, evidenceContext(identity, "identity")) : null;
    const fiscal = await findPldFiscalEvidence({ clientId, websiteUsernameId }, profile, undefined, identityData);
    const fiscalPending = !fiscal && isDeferredFiscalFailure(await latestFiscalAttempt({ clientId, websiteUsernameId }, profile));
    const latest = await PldIdentitySession.findOne({ clientId, websiteUsernameId }).sort({ createdAt: -1 }).lean();
    const suppliedDocuments = await PldDocument.find({ clientId, websiteUsernameId }).select("documentId category status reference reviewedAt").sort({ createdAt: -1 }).limit(exportAll ? 1001 : 100).lean();
    if (exportAll && suppliedDocuments.length > 1000) throw pldError(413, "PLD_EXPORT_TOO_LARGE", "El expediente excede el límite de documentos de una exportación.");
    const declarationsState = declarationStatus({ clientId, websiteUsernameId }, dossier);
    return { websiteUsernameId, identity: identity ? presentIdentitySession(identity) : latest ? presentIdentitySession({ ...latest, verificationUrl: undefined }) : null,
        fiscal: fiscal ? { verified: true, checkedAt: fiscal.checkedAt } : { verified: false, ...(fiscalPending && { pendingNextWithdrawal: true }) },
        rfcOnFile: Boolean(registeredPldRfc(profile)),
        profileRecorded: !!dossier?.profile, declarationsRecorded: declarationsState !== "missing", declarationsStatus: declarationsState,
        withdrawalPld: await getWithdrawalPldStatus(clientId, websiteUsernameId),
        // Screening and regulatory review are independent; not a claim of complete PLD.
        status: "incomplete", screening: "not_evaluated", documents: [...((identity || latest)?.files?.map(({ type, mimeType, size, storageId }) => ({ type, mimeType, size, storageId, status: "provider_evidence" })) || []), ...suppliedDocuments.map(row => ({ documentId: row.documentId, type: row.category, status: row.status, mimeType: row.reference.mimeType, size: row.reference.size, storageId: row.reference.storageId }))] };
}
