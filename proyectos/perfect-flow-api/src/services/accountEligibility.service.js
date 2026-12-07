import { DEMO_VALIDATION_SOURCE } from "../config/verificationPolicy.js";
import { hasNonProductionKyc, isHistoricalNonProductionBank } from "../config/realEvidence.js";
import { isBankAccountBlocked } from "./bankAccountControl.service.js";
import { hasManualBankAuthorization } from "./manualBankAuthorization.js";
/** Evalúa identidad, evidencia bancaria y bloqueos antes de permitir el uso de una cuenta para retirar. */
import { compareBankRfc } from "./rfcWithdrawalMatch.service.js";
import { isProcessorAuthorized } from "../backoffice/processorPermission.service.js";
import mongoose from "mongoose";
import AccountVerification from "../models/AccountVerification.js";
import DepositTransaction from "../models/DepositTransaction.js";
import { compareNames, isMinorNameDifference } from "../utils/nameComparison.js";
import { readIdentityMatchMode, readNameCorroborationSatEvidence, evaluateMinorNameCorroboration, trustedNameBankEvidence, hasNameIdentityConflict } from "./nameIdentityCorroboration.service.js";
import { extractDepositAccount } from "../utils/paymentData.js";
import { getTrustedDepositEvidence } from "../utils/depositEvidence.js";

/**
 * Indica si la evaluación permite retirar sin una confirmación fiscal pendiente.
 * @param {object} assessment Resultado de assessAccount, calculado con evidencia vigente.
 * @returns {boolean} true solo cuando la cuenta es elegible y no requiere confirmar identidad.
 * Una verificación bancaria aprobada puede conservar matchRfc=null y necesitar ese paso.
 * Esta presentación no crea consumos ni reemplaza la validación final de la transacción.
  */
export const isAccountReadyForWithdrawal = assessment => {
    return assessment?.eligible === true && assessment.evidence?.requiresIdentityConfirmation !== true;
};

/**
 * Normaliza el valor de entrada antes de utilizarlo.
  */
const clean = value => {
    return String(value ?? "").trim();
};

/**
 * Obtiene el nombre del perfil de identidad cuando existe evidencia verificada suficiente.
  */
export const getKycName = profile => {
    if (!profile || profile.webSiteKycStatus !== "verified" || !clean(profile.kycReferenceId)) {
        return null;
    }
    const fiscal = profile.fiscalIdentity;
    if (!clean(fiscal?.nombres) || !clean(fiscal?.apellidoPaterno)) {
        return null;
    }
    return [fiscal.nombres, fiscal.apellidoPaterno, fiscal.apellidoMaterno].map(clean).filter(Boolean).join(" ");
};

// Si ambos RFC se conocen, una contradicción en la parte de identidad bloquea.
// El sufijo/homoclave calculado localmente no es prueba de validación SAT.
// Solo se comparan RFC válidos. CURP no se utiliza como condición bancaria.
// Comparar la homoclave local como si fuera un dato oficial generaría
// falsos rechazos; la validación SAT sigue siendo otro servicio.

/**
 * Compara identificadores fiscales normalizados y devuelve si la evidencia bancaria es compatible con el perfil.
  */
export const areTaxIdsCompatible = (stored, reported) => {
    const a = clean(stored).toUpperCase();
    const b = clean(reported).toUpperCase();
    if (!a || !b) {
        return true;
    }

    /**
    * Comprueba el formato de RFC utilizado por la comparación actual.
      */
    const isRfc = value => {
        return /^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/.test(value);
    };

    // CURP y datos genéricos no se comparan como RFC ni determinan una contradicción.
    const generic = value => ["XAXX010101000", "XEXX010101000"].includes(value);
    if (!isRfc(a) || !isRfc(b) || generic(a) || generic(b)) return true;
    return a.slice(0, 10) === b.slice(0, 10);
};

// Reutilizar evidencia fiscal corroborada de otra CLABE del MISMO perfil.
// No cambia el matchRfc original ni la verificación bancaria de la cuenta elegida.
// Una discrepancia entre proveedores bloquea la reutilización automática.

/**
 * Busca evidencia fiscal compatible en otras cuentas del mismo perfil.
  */
export const corroborateFiscalIdentityForWithdrawal = (profile, currentVerification, candidates) => {
    const kycName = getKycName(profile);
    const fiscalRfc = clean(profile?.fiscalIdentity?.rfc).toUpperCase();
    if (!kycName || !/^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/.test(fiscalRfc)) {
        return null;
    }

    // El resultado más reciente por CLABE prevalece, incluso si es negativo.
    // El listado recibido por MongoDB está ordenado de más reciente a más antiguo.
    const latestByClabe = new Map();
    for (const item of candidates) {
        if (!latestByClabe.has(item.clabe)) {
            latestByClabe.set(item.clabe, item);
        }
    }
    const accepted = [];
    for (const verification of latestByClabe.values()) {
        if (String(verification._id) === String(currentVerification._id)) {
            continue;
        }
        if (verification.bankProvider !== "verificamex" || verification.bankEvidenceConfirmed !== true || verification.status !== "verified" || !["manual", "external_validation"].includes(verification.source)) {
            continue;
        }
        if (!clean(verification.trackingCode)) {
            continue;
        }
        if (clean(verification.clientId) !== clean(profile.clientId) || clean(verification.websiteUsernameId) !== clean(profile.websiteUsernameId)) {
            continue;
        }
        const linkedAccount = (profile.accounts || []).find(account => account.clabe === verification.clabe && String(account.accountVerificationId || "") === String(verification._id) && account.verificationStatus === "verified" && account.withdrawalBlocked !== true);
        if (!linkedAccount) {
            continue;
        }
        const taxId = clean(verification.taxId).toUpperCase();
        if (!/^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/.test(taxId)) {
            continue;
        }
        if (compareNames(kycName, verification.verifiedBeneficiaryName).decision !== "match") {
            continue;
        }
        // matchRfc histórico es una pista; comprobar nuevamente contra el KYC vigente.
        const fiscal = compareBankRfc(profile, linkedAccount, verification);
        if (fiscal.matchRfc !== true || taxId.slice(0, 10) !== fiscalRfc.slice(0, 10)) {
            continue;
        }
        accepted.push({
            taxId,
            verificationId: String(verification._id)
        });
    }
    if (!accepted.length || accepted.some(item => item.taxId !== accepted[0].taxId)) {
        return null;
    }
    return {
        verificationId: accepted[0].verificationId,
        source: "bank_provider_other_account"
    };
};

/**
 * Consulta las verificaciones del perfil antes de intentar corroborar su identidad fiscal.
  */
const loadFiscalCorroboration = async (profile, currentVerification, session = null) => {
    const query = AccountVerification.find({
        clientId: profile.clientId,
        websiteUsernameId: profile.websiteUsernameId,
        source: { $ne: DEMO_VALIDATION_SOURCE }
    }).sort({
        createdAt: -1,
        _id: -1
    }).limit(200);
    const candidates = await (session ? query.session(session) : query).lean();
    return corroborateFiscalIdentityForWithdrawal(profile, currentVerification, candidates);
};

/**
 * Construye el resultado de elegibilidad con su código y evidencia.
  */
const result = (eligible, code, evidence = null) => {
    return {
        eligible,
        code,
        evidence
    };
};

/**
 * Evalúa la elegibilidad de la cuenta con identidad, titular, RFC y evidencia bancaria.
  */
export const assessAccount = async (profile, account, { session = null } = {}) => {
    const withSession = query => (session ? query.session(session) : query);
    if (!profile || !account) {
        return result(false, "ACCOUNT_NOT_FOUND");
    }
    // Un nombre de prueba puede revisarse, nunca autorizar un retiro real.
    if (!clean(profile.kycProvider) || hasNonProductionKyc(profile)) return result(false, "KYC_EVIDENCE_REQUIRED");
    if (await isBankAccountBlocked(profile.clientId, account.clabe)) return result(false, "ACCOUNT_MANUALLY_BLOCKED");
    if (profile.requiresCustomerService || profile.withdrawalBlocked === true) {
        return result(false, "CUSTOMER_SERVICE_REQUIRED");
    }
    if (account.withdrawalBlocked === true) {
        return result(false, "ACCOUNT_MANUALLY_BLOCKED");
    }
    if (!/^\d{18}$/.test(clean(account.clabe))) {
        return result(false, "INVALID_CLABE");
    }
    if (account.canWithdraw !== true || account.verificationStatus !== "verified") {
        return result(false, "ACCOUNT_NOT_APPROVED");
    }
    const kycName = getKycName(profile);
    if (!kycName) {
        return result(false, "KYC_EVIDENCE_REQUIRED");
    }
    const filter = {
        clientId: profile.clientId,
        websiteUsernameId: profile.websiteUsernameId,
        clabe: account.clabe,
        source: { $ne: DEMO_VALIDATION_SOURCE }
    };
    // Una referencia explícita prevalece. La búsqueda antigua solo se usa para
    // migrar cuentas anteriores, siempre exigiendo un registro verificado real.
    if (account.accountVerificationId && !mongoose.isValidObjectId(account.accountVerificationId)) {
        return result(false, "INVALID_VERIFICATION_REFERENCE");
    }
    const verification = account.accountVerificationId ? await withSession(AccountVerification.findOne({
        ...filter,
        _id: account.accountVerificationId
    })) : await withSession(AccountVerification.findOne({
        ...filter,
        status: "verified"
    }).sort({
        createdAt: -1
    }));
    if (!verification) {
        return result(false, "VERIFICATION_EVIDENCE_MISSING");
    }
    // Una evidencia posterior de rechazo no se puede omitir escogiendo una
    // verificación histórica aprobada de la misma CLABE.
    const [latest] = await withSession(AccountVerification.find(filter).sort({
        createdAt: -1,
        _id: -1
    }).limit(1));
    if (latest && String(latest._id) !== String(verification._id) && ["rejected", "review", "pending"].includes(latest.status)) {
        return result(false, "NEWER_VERIFICATION_REQUIRES_REVIEW");
    }
    // El conector STP instalado era sandbox. Sus registros no acreditan titularidad real.
    if (isHistoricalNonProductionBank(verification)) return result(false, "BANK_REAL_EVIDENCE_REQUIRED");
    // Ni una autorización histórica permite usar una verificación hoy rechazada.
    if (verification.status !== "verified" || verification.bankDataMatchesClabe === false) {
        return result(false, "VERIFICATION_NOT_APPROVED");
    }
    if (verification.source !== "payment_processor" && (!["stp", "verificamex"].includes(verification.bankProvider) || verification.bankEvidenceConfirmed !== true)) {
        return {
            eligible: false,
            code: "BANK_EVIDENCE_REQUIRED",
            message: "La cuenta requiere evidencia bancaria vigente."
        };
    }
    const bankName = clean(verification.verifiedBeneficiaryName);
    if (!bankName || !clean(account.beneficiaryName)) {
        return result(false, "BANK_HOLDER_MISSING");
    }
    const verifiedHolder = compareNames(kycName, bankName);
    const registeredHolder = compareNames(kycName, account.beneficiaryName);
    const manuallyAuthorized = hasManualBankAuthorization(verification);
    if (!manuallyAuthorized && (verifiedHolder.decision === "no_match" || registeredHolder.decision === "no_match")) {
        return result(false, "NAME_MISMATCH");
    }
    const nameNeedsReview = !manuallyAuthorized && (verifiedHolder.decision === "review" || registeredHolder.decision === "review");
    // El nombre de la cuenta guardada nunca puede sustituir el titular bancario original.
    if (nameNeedsReview && (!latest || String(latest._id) !== String(verification._id))) return result(false, "NEWER_VERIFICATION_REQUIRES_REVIEW");
    if (nameNeedsReview && (!isMinorNameDifference(verifiedHolder) || !isMinorNameDifference(registeredHolder) ||
        compareNames(bankName, account.beneficiaryName).decision !== "match")) return result(false, "NAME_REVIEW_REQUIRED");
    if (!manuallyAuthorized && !areTaxIdsCompatible(profile.fiscalIdentity?.rfc, verification.taxId)) {
        return result(false, "TAX_ID_MISMATCH");
    }
    let trustedProcessorRfc = null;
    let sourceDeposit = null;
    let processorAuthorized = null;
    let sourceHolderReview = false;
    if (verification.source === "payment_processor") {
        if (!clean(verification.transactionId)) {
            return result(false, "DEPOSIT_REFERENCE_REQUIRED");
        }
        const deposit = await withSession(DepositTransaction.findOne({
            clientId: profile.clientId,
            websiteUsernameId: profile.websiteUsernameId,
            transactionId: verification.transactionId
        }));
        if (!deposit) {
            return result(false, "DEPOSIT_EVIDENCE_MISSING");
        }
        const extracted = extractDepositAccount(deposit);
        if (extracted.conflict || extracted.clabe !== account.clabe || deposit.paymentProcessor !== verification.paymentProcessor) {
            return result(false, "DEPOSIT_EVIDENCE_CONFLICT");
        }
        // Sólo se confía en la procedencia reconocida por Perfect Flow.
        // Un paymentProcessor recibido en el body no basta.
        const authorized = deposit.confirmedData === true ? await isProcessorAuthorized({
            clientId: deposit.clientId,
            paymentProcessor: deposit.paymentProcessor
        }) : null;
        const provider = getTrustedDepositEvidence(deposit, authorized);
        if (!provider || provider.clabe !== account.clabe) {
            return result(false, "PROVIDER_EVIDENCE_MISSING");
        }
        if ((!manuallyAuthorized && compareNames(kycName, provider.holder).decision === "no_match") || compareNames(bankName, provider.holder).decision !== "match") {
            return result(false, "PROVIDER_NAME_CONFLICT");
        }
        sourceHolderReview = !manuallyAuthorized && compareNames(kycName, provider.holder).decision === "review";
        sourceDeposit = deposit;
        processorAuthorized = authorized;
        trustedProcessorRfc = provider.taxId || null;
        if (!manuallyAuthorized && !areTaxIdsCompatible(profile.fiscalIdentity?.rfc, provider.taxId)) {
            return result(false, "TAX_ID_MISMATCH");
        }
    } else if (!clean(verification.trackingCode)) {
        // En verificaciones externas necesitamos identificador del proveedor.
        return result(false, "BANK_TRACKING_REQUIRED");
    }
    let nameReconciliation = null;
    if (nameNeedsReview) {
        const mode = await readIdentityMatchMode(profile.clientId);
        const satEvidence = mode === "strict" ? null : await readNameCorroborationSatEvidence(profile, undefined, session);
        const corroboration = evaluateMinorNameCorroboration(profile, verification, {
            mode, deposit: sourceDeposit, processorAuthorized, satEvidence, comparison: verifiedHolder
        });
        if (!corroboration.verified) return result(false, corroboration.reason === "NAME_FISCAL_CONTRADICTION" ? "TAX_ID_MISMATCH" : "NAME_REVIEW_REQUIRED");
        nameReconciliation = corroboration;
    }
    if (sourceHolderReview && !nameReconciliation) return result(false, "PROVIDER_NAME_REVIEW_REQUIRED");
    const fiscalMatch = compareBankRfc(profile, account, verification, trustedProcessorRfc);
    if (nameReconciliation && (fiscalMatch.matchRfc !== true || fiscalMatch.corroboratedFullRfc !== true)) return result(false, "TAX_ID_MISMATCH");
    if (fiscalMatch.matchRfc === false && !manuallyAuthorized) {
        return result(false, fiscalMatch.reason);
    }

    // Una cuenta sin RFC externo puede reutilizar la corroboración fiscal que
    // ya obtuvo otra CLABE, sin heredar la aprobación bancaria de esa CLABE.
    // No reescribir fiscalMatch.matchRfc: corresponde a la cuenta actual.
    const corroboration = fiscalMatch.identityRequired && fiscalMatch.reason === "NO_TRUSTED_RFC" ? await loadFiscalCorroboration(profile, verification, session) : null;
    return result(true, "AUTHORIZED", {
        matchRfc: fiscalMatch.matchRfc,
        matchRfcReason: corroboration ? "RFC_CORROBORATED_OTHER_ACCOUNT" : fiscalMatch.reason,
        rfcSource: corroboration?.source || fiscalMatch.rfcSource || profile.fiscalIdentity?.rfcSource || "calculated",
        fiscalEvidenceVerificationId: corroboration?.verificationId || null,
        requiresIdentityConfirmation: manuallyAuthorized || corroboration ? false : fiscalMatch.identityRequired,
        manuallyAuthorized,
        verificationId: String(verification._id),
        matchAlgorithmVersion: verifiedHolder.algorithmVersion,
        nameMatchScore: verifiedHolder.score,
        ...(nameReconciliation ? { nameCorroborated: true, nameReconciliation } : {})
    });
};

/**
 * Evalúa las cuentas del perfil y conserva los resultados de elegibilidad.
  */
export const getEligibleAccounts = async profile => {
    if (!profile) {
        return [];
    }
    const approved = await Promise.all((profile.accounts || []).map(async account => ({
        account,
        check: await assessAccount(profile, account)
    })));
    return approved.filter(item => item.check.eligible).map(({
        account,
        check
    }) => ({
        beneficiaryName: account.beneficiaryName || null,
        customerName: getKycName(profile),
        rfc: profile.fiscalIdentity?.rfc || null,
        taxId: account.taxId || null,
        bankName: account.bankName || null,
        clabe: account.clabe,
        verificationStatus: "verified",
        verificationMethod: account.verificationMethod || null,
        // La cuenta supera la evidencia bancaria, pero el retiro todavía
        // necesita confirmación KYC cuando el proveedor omitió RFC/CURP.
        canWithdraw: check.evidence?.requiresIdentityConfirmation !== true,
        matchRfc: check.evidence?.matchRfc ?? null,
        matchRfcReason: check.evidence?.matchRfcReason || null,
        rfcSource: check.evidence?.rfcSource || "calculated",
        requiresIdentityConfirmation: check.evidence?.requiresIdentityConfirmation === true,
        ...(check.evidence?.nameCorroborated === true ? { nameCorroborated: true } : {}),
        verifiedDate: account.verifiedDate || null,
        verifiedTime: account.verifiedTime || null
    }));
};

/**
 * Candidato EXCLUSIVAMENTE para recopilar evidencia de revisión nominal.
 * No crea cuenta, no modifica el estado bancario y no concede elegibilidad.
 */
export async function getNameReviewCandidate(profile, verificationId) {
    if (!profile || profile.withdrawalBlocked === true || profile.requiresCustomerService === true ||
        !getKycName(profile) || !mongoose.isValidObjectId(verificationId)) return null;
    const mode = await readIdentityMatchMode(profile.clientId);
    if (!["balanced", "flexible"].includes(mode)) return null;
    const owner = { clientId: profile.clientId, websiteUsernameId: profile.websiteUsernameId };
    if (!owner.clientId || !owner.websiteUsernameId) return null;
    const verification = await AccountVerification.findOne({ ...owner, _id: verificationId,
        status: "review", source: { $ne: DEMO_VALIDATION_SOURCE } }).lean();
    if (!verification || verification.decisionSource === "backoffice" || verification.manuallyAuthorized === true ||
        verification.bankDataMatchesClabe === false || verification.reconciliationRequired === true ||
        !/^\d{18}$/.test(String(verification.clabe || ""))) return null;
    if (await isBankAccountBlocked(profile.clientId, verification.clabe) ||
        (profile.accounts || []).some(account => account.clabe === verification.clabe && account.withdrawalBlocked === true)) return null;
    const [latest] = await AccountVerification.find({ ...owner, clabe: verification.clabe,
        source: { $ne: DEMO_VALIDATION_SOURCE } }).sort({ createdAt: -1, _id: -1 }).limit(1).lean();
    if (!latest || String(latest._id) !== String(verification._id)) return null;
    const comparison = compareNames(getKycName(profile), verification.verifiedBeneficiaryName);
    if (!isMinorNameDifference(comparison) || compareNames(getKycName(profile), profile.customerName).decision !== "match") return null;
    const deposit = verification.source === "payment_processor" && clean(verification.transactionId) ?
        await DepositTransaction.findOne({ ...owner, transactionId: verification.transactionId }).lean() : null;
    const processorAuthorized = deposit?.confirmedData === true ?
        await isProcessorAuthorized({ clientId: deposit.clientId, paymentProcessor: deposit.paymentProcessor }) : null;
    const bank = trustedNameBankEvidence(profile, verification, deposit, processorAuthorized);
    if (!bank || hasNameIdentityConflict(profile, verification, bank) ||
        !areTaxIdsCompatible(profile.fiscalIdentity?.rfc, verification.taxId) ||
        !areTaxIdsCompatible(profile.fiscalIdentity?.rfc, bank.taxId)) return null;
    const corroboration = evaluateMinorNameCorroboration(profile, verification, { mode, deposit, processorAuthorized,
        satEvidence: await readNameCorroborationSatEvidence(profile), comparison });
    if (corroboration.reason === "NAME_FISCAL_CONTRADICTION" || corroboration.verified) return null;
    return {
        account: { clabe: verification.clabe, beneficiaryName: verification.verifiedBeneficiaryName,
            bankName: verification.bankName || null, taxId: verification.taxId || bank.taxId || null,
            accountVerificationId: String(verification._id) },
        evidence: { verificationId: String(verification._id), mode, reason: "NAME_EVIDENCE_REVIEW" }
    };
}