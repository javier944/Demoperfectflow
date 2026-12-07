import { hasNonProductionKyc } from "../config/realEvidence.js";
import mongoose from "mongoose";
import MerchantRiskPolicy from "../models/MerchantRiskPolicy.js";
import { resolveIdentityMatchMode } from "./risk/identityMatchPolicy.js";
import FiscalRfcValidation from "../models/FiscalRfcValidation.js";
import { compareNames, isMinorNameDifference } from "../utils/nameComparison.js";
import { getTrustedDepositEvidence } from "../utils/depositEvidence.js";
import { extractDepositAccount } from "../utils/paymentData.js";
import { validarFechaNacimiento } from "./rfc.service.js";

const clean = value => typeof value === "string" ? value.trim() : "";
const upper = value => clean(value).toUpperCase();
const scopeMatches = (profile, evidence) => Boolean(clean(profile?.clientId) && clean(profile?.websiteUsernameId) &&
    profile.clientId === evidence?.clientId && profile.websiteUsernameId === evidence.websiteUsernameId);
const name = profile => [profile?.fiscalIdentity?.nombres, profile?.fiscalIdentity?.apellidoPaterno, profile?.fiscalIdentity?.apellidoMaterno].map(clean).filter(Boolean).join(" ");
const fullPersonalRfc = value => /^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/.test(value) && !["XAXX010101000", "XEXX010101000"].includes(value);
const genericRfc = value => ["XAXX010101000", "XEXX010101000"].includes(value);
const curp = value => /^[A-ZÑ]{4}\d{6}[HMX][A-Z]{5}[A-Z0-9]{2}$/.test(value);
const exact = (a, b) => compareNames(a, b).decision === "match";
const validDate = value => Boolean(value && Number.isFinite(new Date(value).getTime()) && new Date(value).getTime() <= Date.now());

/** Política persistida, sin confiar en opciones procedentes del navegador. */
export async function readIdentityMatchMode(clientId, model = MerchantRiskPolicy) {
    if (!clean(clientId)) return "strict";
    try {
        const record = await model.findOne({ clientId }).select("settings.identityMatchMode").lean();
        const mode = record?.settings?.identityMatchMode;
        return resolveIdentityMatchMode(mode);
    } catch {
        // Si no se pudo confirmar la política, nunca flexibilizar.
        return "strict";
    }
}

const dateConsistent = (rfc, profile) => {
    try { return rfc.slice(4, 10) === validarFechaNacimiento(profile?.fiscalIdentity?.fechaNacimiento); }
    catch { return false; }
};
const profileExternalRfc = profile => {
    const fiscal = profile?.fiscalIdentity;
    const supplied = upper(fiscal?.suppliedRfc);
    if (profile?.webSiteKycStatus !== "verified" || !clean(profile.kycReferenceId) || !clean(name(profile)) ||
        !["kyc_provider", "sat_provider"].includes(fiscal?.rfcSource) || !exact(name(profile), profile.customerName) ||
        !fullPersonalRfc(supplied) || supplied !== upper(fiscal?.rfc) || !dateConsistent(supplied, profile)) return null;
    if (fiscal.rfcSource === "kyc_provider" && (!clean(profile.kycProvider) || hasNonProductionKyc(profile))) return null;
    return supplied;
};

/** Evidencia fiscal persistida. Un flag de perfil no sustituye el resultado SAT vinculado ni cruza correcciones de identidad. */
export async function readNameCorroborationSatEvidence(profile, model = FiscalRfcValidation, session = null) {
    const fiscal = profile?.fiscalIdentity;
    if (!profileExternalRfc(profile)) return null;
    if (fiscal?.rfcSource === "sat_provider" && (!mongoose.isValidObjectId(fiscal.satValidationId) ||
        !validDate(fiscal.satVerifiedAt))) return null;
    try {
        const currentIdentityVersion = Number(profile.identityVersion || 0);
        const afterCorrection = profile.lastIdentityCorrectedAt ? new Date(profile.lastIdentityCorrectedAt) : null;
        const validAfterCorrection = Boolean(afterCorrection && Number.isFinite(afterCorrection.getTime()));
        const scope = {
            clientId: profile.clientId,
            websiteUsernameId: profile.websiteUsernameId,
            kycReferenceId: profile.kycReferenceId,
            ...(currentIdentityVersion > 0 ? { identityVersion: currentIdentityVersion } : {}),
            ...(validAfterCorrection ? { createdAt: { $gte: afterCorrection } } : {})
        };
        const query = model.findOne(scope).sort({ createdAt: -1, _id: -1 });
        const latest = await (session ? query.session(session) : query).lean();
        if (!latest) return null;
        // Una comprobación fiscal posterior no se puede ignorar. No reutilizar una versión previa.
        if (fiscal.rfcSource === "sat_provider" && String(latest._id) !== String(fiscal.satValidationId)) {
            return { ...latest, unresolved: true };
        }
        return latest;
    } catch { return { unresolved: true }; }
}

const satMatchesCurrentIdentityVersion = (profile, evidence) => {
    const profileVersion = Number(profile?.identityVersion || 0);
    const evidenceVersion = Number(evidence?.identityVersion || 0);
    if (evidenceVersion !== profileVersion) return false;
    const afterCorrection = profile?.lastIdentityCorrectedAt ? new Date(profile.lastIdentityCorrectedAt) : null;
    if (afterCorrection && Number.isFinite(afterCorrection.getTime())) {
        const evidenceAt = evidence?.checkedAt || evidence?.createdAt;
        if (!evidenceAt || new Date(evidenceAt).getTime() < afterCorrection.getTime()) return false;
    }
    return true;
};

const validSatEvidence = (profile, evidence) => {
    const fiscal = profile?.fiscalIdentity;
    return Boolean(fiscal?.rfcSource === "sat_provider" && evidence && scopeMatches(profile, evidence) &&
        satMatchesCurrentIdentityVersion(profile, evidence) &&
        (!fiscal.satKycReferenceId || fiscal.satKycReferenceId === profile.kycReferenceId) &&
        evidence.kycReferenceId === profile.kycReferenceId &&
        clean(String(evidence._id ?? "")) && String(evidence._id) === String(fiscal.satValidationId) &&
        evidence.provider === "verificamex_sat" && evidence.status === "verified" &&
        evidence.satValid === true && evidence.nameMatch === true && evidence.birthDateMatch === true &&
        validDate(evidence.checkedAt) && validDate(fiscal.satVerifiedAt) &&
        upper(evidence.rfc) === profileExternalRfc(profile) &&
        exact(name(profile), evidence.registeredName));
};

/** Sólo acepta evidencia fuente de una cuenta. Datos del perfil o del request no bastan. */
export function trustedNameBankEvidence(profile, verification, deposit = null, processorAuthorized = null) {
    if (!scopeMatches(profile, verification) || !/^\d{18}$/.test(clean(verification.clabe)) ||
        !clean(verification.verifiedBeneficiaryName) || verification.bankDataMatchesClabe === false ||
        verification.reconciliationRequired === true || clean(verification.errorCode)) return null;
    if (verification.source === "payment_processor") {
        if (!scopeMatches(profile, deposit) || !clean(verification.transactionId) ||
            deposit.transactionId !== verification.transactionId || deposit.paymentProcessor !== verification.paymentProcessor) return null;
        const extracted = extractDepositAccount(deposit);
        const evidence = getTrustedDepositEvidence(deposit, processorAuthorized);
        if (!evidence || extracted.conflict || extracted.clabe !== verification.clabe || evidence.clabe !== verification.clabe ||
            !exact(verification.verifiedBeneficiaryName, evidence.holder)) return null;
        return { source: "payment_processor", provenance: evidence.provenance, holder: evidence.holder, taxId: upper(evidence.taxId) };
    }
    if (!["manual", "external_validation", "withdrawal"].includes(verification.source) ||
        verification.bankProvider !== "verificamex" || verification.bankEvidenceConfirmed !== true ||
        verification.bankDataMatchesClabe !== true || !clean(verification.trackingCode)) return null;
    return { source: verification.bankProvider, holder: verification.verifiedBeneficiaryName, taxId: upper(verification.taxId) };
}

/** Los identificadores externos incompatibles son una contradicción, no una baja puntuación. */
export function hasNameIdentityConflict(profile, verification, bankEvidence = null) {
    const fiscal = profile?.fiscalIdentity || {};
    const bankIds = [upper(verification?.taxId), upper(bankEvidence?.taxId)].filter(Boolean);
    const external = ["kyc_provider", "sat_provider"].includes(fiscal.rfcSource) ? upper(fiscal.suppliedRfc) : "";
    const knownRfcs = bankIds.filter(fullPersonalRfc);
    if (knownRfcs.some(value => value !== knownRfcs[0])) return true;
    if (fullPersonalRfc(external)) {
        if (upper(fiscal.rfc) !== external || !dateConsistent(external, profile) ||
            knownRfcs.some(value => value !== external)) return true;
    }
    const stored = upper(fiscal.rfc);
    if (fullPersonalRfc(stored) && knownRfcs.some(value => value.slice(0, 10) !== stored.slice(0, 10))) return true;
    // CURP no es corroboración bancaria; si ambas fuentes lo indican y se contradicen, no resolver.
    const knownCurp = upper(fiscal.curp || profile?.curp);
    const bankCurps = bankIds.filter(curp);
    if (bankCurps.some(value => value !== bankCurps[0]) || curp(knownCurp) && bankCurps.some(value => value !== knownCurp)) return true;
    return bankIds.some(value => !fullPersonalRfc(value) && !genericRfc(value) && !curp(value));
}

/** Evalúa una posible errata, jamás autoriza por similitud de nombre. */
export function evaluateMinorNameCorroboration(profile, verification, {
    mode = "strict", deposit = null, processorAuthorized = null, satEvidence = null, comparison = null
} = {}) {
    // Recalcular incluso cuando el llamante ya evaluó un nombre: no aceptar una comparación histórica.
    comparison = compareNames(name(profile), verification?.verifiedBeneficiaryName);
    const bank = trustedNameBankEvidence(profile, verification, deposit, processorAuthorized);
    const fail = reason => ({ verified: false, reason, mode });
    if (!isMinorNameDifference(comparison)) return fail("NOT_MINOR_NAME_DIFFERENCE");
    if (hasNameIdentityConflict(profile, verification, bank)) return fail("NAME_FISCAL_CONTRADICTION");
    const sameFiscalScope = satEvidence && scopeMatches(profile, satEvidence) &&
        satEvidence.kycReferenceId === profile.kycReferenceId && satEvidence.provider === "verificamex_sat";
    if (sameFiscalScope && (upper(satEvidence.rfc) === profileExternalRfc(profile) &&
        (satEvidence.satValid === false || satEvidence.nameMatch === false || satEvidence.birthDateMatch === false) ||
        satEvidence.status === "verified" && (upper(satEvidence.rfc) !== profileExternalRfc(profile) ||
            !exact(name(profile), satEvidence.registeredName)))) return fail("NAME_FISCAL_CONTRADICTION");
    if (satEvidence?.unresolved || sameFiscalScope && satEvidence.status !== "verified") return fail("NAME_CORROBORATION_REQUIRED");
    if (mode !== "balanced" && mode !== "flexible") return fail("NAME_REVIEW_REQUIRED");
    if (!bank) return fail("BANK_EVIDENCE_REQUIRED");
    if (!["verified", "review"].includes(verification.status) || verification.decisionSource === "backoffice" || verification.manuallyAuthorized === true) return fail("NAME_REVIEW_REQUIRED");
    const fiscalRfc = profileExternalRfc(profile);
    if (!fiscalRfc || !fullPersonalRfc(bank.taxId) || bank.taxId !== fiscalRfc) return fail("NAME_CORROBORATION_REQUIRED");
    const fiscalSource = profile.fiscalIdentity.rfcSource;
    // Para depósito certificado por el comercio, KYC del mismo comercio no es evidencia independiente.
    if (fiscalSource === "sat_provider" && !validSatEvidence(profile, satEvidence) ||
        bank.source === "payment_processor" && fiscalSource !== "sat_provider") return fail("NAME_CORROBORATION_REQUIRED");
    return { verified: true, reason: "MINOR_NAME_CORROBORATED_FULL_RFC", mode,
        fiscalSource, bankSource: bank.source, ...(fiscalSource === "sat_provider" ? { fiscalEvidenceId: String(satEvidence._id) } : {}) };
}