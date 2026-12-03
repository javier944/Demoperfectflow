import { linkDepositToVerification } from "./depositVerificationLink.service.js";
import { hasManualBankAuthorization } from "./manualBankAuthorization.js";
/** Reevalúa el nombre del titular usando evidencia persistida y conserva los motivos de la decisión. */
import { compareBankRfc, describeRfcEvidence } from "./rfcWithdrawalMatch.service.js";
import { isProcessorAuthorized } from "../backoffice/processorPermission.service.js";

/**
 * Reevaluación local del titular al iniciar/consultar una sesión de retiro.
 *
 * No invoca proveedores externos ni crea nuevos eventos facturables.
 * La comparación utiliza el KYC vigente y la evidencia ya persistida para
 * el mismo clientId, websiteUsernameId, transacción y CLABE.
 *
 * Una decisión de backoffice nunca se reemplaza silenciosamente. Una negativa
 * respaldada por un nombre realmente incompatible tampoco se convierte en
 * aprobación por el simple hecho de volver a pedir una sesión.
  */
import { createHash } from "node:crypto";
import AccountVerification from "../models/AccountVerification.js";
import AccountVerificationSession from "../models/AccountVerificationSession.js";
import DepositTransaction from "../models/DepositTransaction.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import { getDateTimeParts } from "../utils/dateTime.js";
import { compareNames, NAME_MATCH_VERSION } from "../utils/nameComparison.js";
import { extractDepositAccount } from "../utils/paymentData.js";
import { getTrustedDepositEvidence } from "../utils/depositEvidence.js";
import { areTaxIdsCompatible, getKycName } from "./accountEligibility.service.js";
import { nameDecisionToStatus, statusMessage, DEMO_VALIDATION_SOURCE } from "../config/verificationPolicy.js";
import { inTransaction } from "../utils/mongoTransaction.js";

/**
 * Convierte el valor a texto con la normalización utilizada por el módulo.
  */

/**
 * Comprueba el formato de la CLABE recibida.
  */
const isClabe = value => {
    return /^\d{18}$/.test(String(value ?? "").trim());
};

/**
 * Comprueba si las reglas actuales permiten reevaluar un resultado negativo.
  */
const canReevaluateNegative = verification => {
    if (verification.status === "review") {
        return true;
    }
    if (verification.status === "verified") {
        return true;
    }
    // Un rechazo confirmado, salvo que faltara KYC, se conserva.
    return verification.status === "rejected" && ["missing_name", "missing_meaningful_name"].includes(verification.nameMatchReason);
};

// El lector común soporta tanto los payloads históricos como el nuevo body
// plano, siempre que la integración haya sido marcada como confiable.
const paymentEvidence = getTrustedDepositEvidence;

/**
 * Construye los datos de cuenta a partir de la evidencia de verificación recibida.
  */
const buildAccount = (verification, now) => {
    return {
        beneficiaryName: verification.verifiedBeneficiaryName,
        taxId: verification.taxId || null,
        matchRfc: verification.matchRfc ?? null,
        bankName: verification.bankName || null,
        clabe: verification.clabe,
        transactionId: verification.transactionId || null,
        paymentProcessor: verification.paymentProcessor || null,
        paymentReferenceId: verification.paymentReferenceId || null,
        accountVerificationId: String(verification._id),
        trackingCode: verification.trackingCode || null,
        source: verification.source,
        verificationMethod: verification.source === "payment_processor" ? "payment_processor" : "perfect_flow",
        verificationStatus: "verified",
        canWithdraw: true,
        verifiedDate: now.date,
        verifiedTime: now.time
    };
};

/**
 * Evalúa una sola evidencia. Mantener esta función pequeña y exportada permite
 * probar todas las decisiones sin una base de datos ni un servicio externo.
  */
export const evaluateStoredVerification = (profile, verification, deposit = null, authorizedOverride = null) => {
    const validManualResolution = hasManualBankAuthorization(verification);
    const trustedName = getKycName(profile);
    const bankName = String(verification.verifiedBeneficiaryName ?? "").trim();
    const comparison = compareNames(trustedName, bankName, {
        identity: profile?.fiscalIdentity
    });
    const base = {
        comparison,
        status: "review",
        reason: "KYC_EVIDENCE_REQUIRED",
        eligible: false
    };
    if (!trustedName) {
        return base;
    }
    if (!isClabe(verification.clabe) || !bankName) {
        return {
            ...base,
            reason: "BANK_EVIDENCE_MISSING"
        };
    }
    if (!validManualResolution && !areTaxIdsCompatible(profile.fiscalIdentity?.rfc, verification.taxId)) {
        return {
            ...base,
            status: "rejected",
            reason: "TAX_ID_MISMATCH"
        };
    }
    if (comparison.decision === "no_match" && !validManualResolution) {
        return {
            ...base,
            status: "rejected",
            reason: comparison.reason
        };
    }
    if (verification.source === "payment_processor") {
        const extracted = deposit ? extractDepositAccount(deposit) : null;
        const evidence = paymentEvidence(deposit, authorizedOverride);
        if (!deposit || !extracted || extracted.conflict || !evidence || String(deposit.clientId ?? "").trim() !== String(verification.clientId ?? "").trim() || String(deposit.websiteUsernameId ?? "").trim() !== String(verification.websiteUsernameId ?? "").trim() || String(deposit.transactionId ?? "").trim() !== String(verification.transactionId ?? "").trim() || String(deposit.paymentProcessor ?? "").trim() !== String(verification.paymentProcessor ?? "").trim() || extracted.clabe !== verification.clabe || evidence.clabe !== verification.clabe || !evidence.holder) {
            return {
                ...base,
                reason: "DEPOSIT_EVIDENCE_MISSING_OR_CONFLICT"
            };
        }
        const providerToBank = compareNames(bankName, evidence.holder);
        const providerToKyc = compareNames(trustedName, evidence.holder);
        if (providerToBank.decision === "no_match" || (!validManualResolution && (providerToKyc.decision === "no_match" || !areTaxIdsCompatible(profile.fiscalIdentity?.rfc, evidence.taxId)))) {
            return {
                ...base,
                status: "rejected",
                reason: "PROVIDER_IDENTITY_CONFLICT"
            };
        }
        // El depósito informado por el comercio requiere evidencia de confianza:
        // metadatos originales o certificación autorizada del backend del comercio.
        if (providerToBank.decision !== "match" || (providerToKyc.decision === "review" && !validManualResolution)) {
            return {
                ...base,
                reason: "PROVIDER_IDENTITY_REVIEW"
            };
        }
    } else if (!String(verification.trackingCode ?? "").trim()) {
        return {
            ...base,
            reason: "BANK_TRACKING_REQUIRED"
        };
    }
    const policyStatus = nameDecisionToStatus(comparison);
    const status = validManualResolution ? "verified" : policyStatus;
    return {
        comparison,
        status,
        reason: validManualResolution ? "AUTHORIZED_REVIEW_BY_BACKOFFICE" : comparison.reason,
        eligible: status === "verified"
    };
};

/**
 * Calcula la huella utilizada para reconocer cambios en la evidencia evaluada.
  */
const fingerprintOf = (verification, profile, evaluated, deposit, authorizedOverride = null) => {
    return createHash("sha256").update(JSON.stringify({
        algorithm: NAME_MATCH_VERSION,
        kycName: getKycName(profile),
        kycReference: profile.kycReferenceId,
        fiscalRfc: profile.fiscalIdentity?.rfc,
        clabe: verification.clabe,
        bankName: verification.verifiedBeneficiaryName,
        taxId: verification.taxId,
        transactionId: verification.transactionId,
        depositRequestHash: deposit?.requestHash || null,
        providerEvidence: paymentEvidence(deposit, authorizedOverride),
        processorAuthorized: authorizedOverride,
        outcome: evaluated.status,
        reason: evaluated.reason,
        decisionSource: verification.decisionSource,
        manuallyAuthorized: verification.manuallyAuthorized,
        authorizedBy: verification.authorizedBy
    })).digest("hex");
};

/**
 * Recupera evidencia de depósitos previos al KYC que nunca tuvo una
 * AccountVerification. Esta función no consulta proveedores ni crea facturas.
 * Admite evidencia bancaria original o datos certificados por un comercio autorizado.
 * La autenticidad del payload debe asegurarse en la capa de ingestión.
  */
export const recoverStoredDepositVerifications = async ({
    clientId,
    websiteUsernameId,
    profile
}) => {
    const kycName = getKycName(profile);
    if (!kycName) {
        return 0;
    }
    const deposits = await DepositTransaction.find({
        clientId,
        websiteUsernameId
    }).sort({
        _id: -1
    }).limit(300);
    let recovered = 0;
    for (const deposit of deposits) {
        const permitted = deposit.confirmedData === true ? await isProcessorAuthorized({
            clientId: deposit.clientId,
            paymentProcessor: deposit.paymentProcessor
        }) : null;
        const evidence = paymentEvidence(deposit, permitted);
        const extracted = extractDepositAccount(deposit);
        if (!evidence || !extracted || extracted.conflict || !isClabe(evidence.clabe) || !evidence.holder || evidence.clabe !== extracted.clabe || !String(deposit.transactionId ?? "").trim()) {
            continue;
        }

        // Nunca generar registros adicionales para la misma referencia.
        const existing = await AccountVerification.findOne({
            clientId,
            websiteUsernameId,
            transactionId: deposit.transactionId
        });
        if (existing) {
            if (existing.source !== DEMO_VALIDATION_SOURCE) {
                await linkDepositToVerification(deposit, existing, false);
            }
            continue;
        }
        // Una decisión posterior para esta CLABE prevalece sobre depósitos antiguos.
        // No fabricar una aprobación nueva si ya existe una verificación de cuenta.
        const hasAccountDecision = await AccountVerification.exists({
            clientId,
            websiteUsernameId,
            clabe: evidence.clabe,
            source: { $ne: DEMO_VALIDATION_SOURCE }
        });
        if (hasAccountDecision) {
            continue;
        }

        // Exigir concordancia explícita entre payload y datos persistidos.
        if (String(deposit.clabe ?? "").trim() && String(deposit.clabe ?? "").trim() !== evidence.clabe) {
            continue;
        }
        if (String(deposit.beneficiaryName ?? "").trim() && compareNames(deposit.beneficiaryName, evidence.holder).decision !== "match") {
            continue;
        }
        const comparison = compareNames(kycName, evidence.holder, {
            identity: profile.fiscalIdentity
        });
        const fiscalOk = areTaxIdsCompatible(profile.fiscalIdentity?.rfc, evidence.taxId);
        const status = fiscalOk ? nameDecisionToStatus(comparison) : "rejected";
        const now = getDateTimeParts();
        try {
            const recoveredVerification = await AccountVerification.create({
                clientId,
                websiteUsernameId,
                transactionId: deposit.transactionId,
                paymentProcessor: deposit.paymentProcessor,
                paymentReferenceId: deposit.paymentReferenceId || null,
                source: "payment_processor",
                clabe: evidence.clabe,
                expectedBeneficiaryName: kycName,
                reportedBeneficiaryName: evidence.holder,
                verifiedBeneficiaryName: evidence.holder,
                taxId: evidence.taxId,
                nameMatch: comparison.match,
                nameMatchScore: comparison.score,
                nameMatchReason: comparison.reason,
                nameMatchStatus: comparison.decision,
                nameMatchDetails: {
                    matchedTokens: comparison.matchedTokens,
                    missingTokens: comparison.missingTokens,
                    unexpectedTokens: comparison.unexpectedTokens
                },
                matchAlgorithmVersion: NAME_MATCH_VERSION,
                decisionSource: "automatic",
                status,
                errorMessage: status === "verified" ? null : statusMessage(status),
                createdDate: now.date,
                createdTime: now.time,
                completedDate: now.date,
                completedTime: now.time
            });
            await linkDepositToVerification(deposit, recoveredVerification, false);
            recovered++;
        } catch (error) {
            // Idempotencia cuando dos sesiones se crean simultáneamente.
            if (error.code !== 11000) {
                throw error;
            }
        }
    }
    return recovered;
};

/**
 * Reevalúa la coincidencia de nombres sin sustituir evidencia bancaria real.
  */
export const reevaluateWithdrawalNames = async ({
    clientId,
    websiteUsernameId,
    profile: providedProfile
}) => {
    const profile = providedProfile || (await WithdrawalProfile.findOne({
        clientId,
        websiteUsernameId
    }));
    if (!profile) {
        return {
            checked: 0,
            verified: 0,
            review: 0,
            rejected: 0,
            pending: 0,
            blocked: 0,
            updated: 0
        };
    }
    const recovered = await recoverStoredDepositVerifications({
        clientId,
        websiteUsernameId,
        profile
    });
    const verifications = await AccountVerification.find({
        clientId,
        websiteUsernameId,
        source: { $ne: DEMO_VALIDATION_SOURCE },
        status: {
            $in: ["verified", "review", "rejected", "pending"]
        }
    }).sort({
        createdAt: -1
    });

    // Prevalece la verificación más reciente de cada CLABE. Una evidencia más
    // antigua no debe reabrir una cuenta que acaba de resultar rechazada.
    const latestByClabe = new Map();
    for (const verification of verifications) {
        if (!latestByClabe.has(verification.clabe)) {
            latestByClabe.set(verification.clabe, verification);
        }
    }
    const counts = {
        checked: 0,
        verified: 0,
        review: 0,
        rejected: 0,
        pending: 0,
        blocked: 0,
        updated: 0
    };
    const now = getDateTimeParts();
    const dirty = [];
    const changedStatuses = [];
    let profileChanged = false;
    for (const verification of latestByClabe.values()) {
        counts.checked++;
        const account = (profile.accounts || []).find(item => item.clabe === verification.clabe);
        // Una consulta más reciente que aún no terminó suspende temporalmente
        // cualquier autorización anterior. No inventar su resultado ni facturar.
        if (verification.status === "pending") {
            counts.pending++;
            if (account && (account.canWithdraw || account.verificationStatus !== "pending")) {
                account.canWithdraw = false;
                account.verificationStatus = "pending";
                profileChanged = true;
            }
            continue;
        }
        const deposit = verification.source === "payment_processor" && String(verification.transactionId ?? "").trim() ? await DepositTransaction.findOne({
            clientId,
            websiteUsernameId,
            transactionId: verification.transactionId
        }) : null;
        const authorized = deposit?.confirmedData === true ? await isProcessorAuthorized({
            clientId: deposit.clientId,
            paymentProcessor: deposit.paymentProcessor
        }) : null;
        const evaluated = evaluateStoredVerification(profile, verification, deposit, authorized);

        // Las decisiones manuales no se degradan/actualizan a escondidas; se
        // revalida la evidencia en assessAccount al seleccionar la cuenta.
        const lockedDecision = verification.decisionSource === "backoffice" || !canReevaluateNegative(verification);
        const decisionStatus = lockedDecision ? verification.status : evaluated.status;
        counts[decisionStatus] = (counts[decisionStatus] || 0) + 1;
        if (lockedDecision) {
            counts.blocked++;
        }
        const digest = fingerprintOf(verification, profile, evaluated, deposit, authorized);
        if (verification.matchEvaluationHash !== digest || !lockedDecision && verification.status !== decisionStatus) {
            const priorStatus = verification.status;
            verification.nameMatch = evaluated.comparison.match;
            verification.nameMatchScore = evaluated.comparison.score;
            verification.nameMatchStatus = evaluated.comparison.decision;
            verification.nameMatchReason = evaluated.comparison.reason;
            verification.nameMatchDetails = {
                matchedTokens: evaluated.comparison.matchedTokens,
                missingTokens: evaluated.comparison.missingTokens,
                unexpectedTokens: evaluated.comparison.unexpectedTokens,
                approximateMatches: evaluated.comparison.approximateMatches,
                joinedTokens: evaluated.comparison.joinedTokens,
                warnings: evaluated.comparison.warnings
            };
            const fiscal = compareBankRfc(profile, account || {
                taxId: verification.taxId
            }, verification);
            verification.matchRfc = fiscal.matchRfc;
            verification.matchRfcReason = fiscal.reason;
            verification.rfcEvidence = describeRfcEvidence(profile, fiscal, verification);
            verification.matchAlgorithmVersion = NAME_MATCH_VERSION;
            verification.matchEvaluationHash = digest;
            verification.matchLastEvaluatedAt = new Date();
            if (!lockedDecision) {
                verification.previousStatus = priorStatus;
                verification.status = decisionStatus;
                if (priorStatus !== decisionStatus && String(verification.trackingCode ?? "").trim()) {
                    changedStatuses.push(verification);
                }
                verification.errorMessage = decisionStatus === "verified" ? null : evaluated.reason === "TAX_ID_MISMATCH" ? "La información fiscal presenta una contradicción que impide el retiro." : statusMessage(decisionStatus);
            }
            verification.matchEvaluationHistory = (verification.matchEvaluationHistory || []).slice(-19);
            verification.matchEvaluationHistory.push({
                evaluatedAt: new Date(),
                source: "withdrawal_session",
                previousStatus: priorStatus,
                resultStatus: decisionStatus,
                nameMatchStatus: evaluated.comparison.decision,
                nameMatchReason: evaluated.comparison.reason,
                evidenceReason: evaluated.reason,
                algorithmVersion: NAME_MATCH_VERSION
            });
            dirty.push(verification);
            counts.updated++;
        }
        const mayEnable = decisionStatus === "verified" && evaluated.eligible && (!lockedDecision || verification.status === "verified") && account?.withdrawalBlocked !== true;
        if (mayEnable) {
            if (!account) {
                profile.accounts.push(buildAccount(verification, now));
                profileChanged = true;
            } else {
                const updatedAccount = buildAccount(verification, now);
                // Guardar sólo los campos de autorización que realmente cambian,
                // evitando refrescar fechas o invalidar sesiones cada cinco segundos.
                for (const [key, value] of Object.entries(updatedAccount)) {
                    if (["verifiedDate", "verifiedTime"].includes(key) && account.canWithdraw) {
                        continue;
                    }
                    if (String(account[key] ?? "") !== String(value ?? "")) {
                        account[key] = value;
                        profileChanged = true;
                    }
                }
            }
        } else if (account) {
            if (account.canWithdraw !== false || account.verificationStatus !== decisionStatus) {
                account.canWithdraw = false;
                account.verificationStatus = decisionStatus;
                profileChanged = true;
            }
        }
    }
    if (dirty.length || profileChanged) {
        await inTransaction(async session => {
            for (const verification of dirty) {
                await verification.save({
                    session
                });
            }
            if (profileChanged) {
                await profile.save({
                    session
                });
            }
            // Mantener la sesión bancaria relacionada en el mismo estado definitivo.
            // Esto no crea otra sesión, ni un evento de cobro.
            for (const verification of changedStatuses) {
                await AccountVerificationSession.updateMany({
                    clientId,
                    websiteUsernameId,
                    clabe: verification.clabe,
                    trackingCode: verification.trackingCode,
                    status: {
                        $in: ["review", "rejected", "pending"]
                    }
                }, {
                    $set: {
                        status: verification.status,
                        completedDate: verification.completedDate || now.date,
                        completedTime: verification.completedTime || now.time,
                        updatedDate: now.date,
                        updatedTime: now.time
                    }
                }, {
                    session
                });
            }
        });
    }
    return {
        ...counts,
        recovered
    };
};
