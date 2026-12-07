import FiscalRfcValidation from "../models/FiscalRfcValidation.js";
import { normalizeCapturedRfc } from "./fiscalRfcValidation.service.js";
import { validarFechaNacimiento } from "./rfc.service.js";
import { compareNames } from "../utils/nameComparison.js";

const normalized = value => {
    try { return normalizeCapturedRfc(value); }
    catch { return null; }
};
const name = identity => identity?.legalName || [identity?.nombres, identity?.apellidoPaterno, identity?.apellidoMaterno].filter(Boolean).join(" ");
const matches = (expected, received) => typeof expected === "string" && !!expected.trim() && typeof received === "string" &&
    !!received.trim() && compareNames(expected, received).decision === "match";
const dateMatches = (rfc, identity) => {
    try { return rfc.slice(4, 10) === validarFechaNacimiento(identity?.fechaNacimiento); }
    catch { return false; }
};

/** RFC registrado o confirmado expresamente por el titular; no equivale a una consulta SAT. */
const explicitSelfConfirmation = fiscal => fiscal?.rfcSource === "calculated" &&
    fiscal.status === "confirmed" && fiscal.confirmationSource === "customer_self_attestation" &&
    Boolean(fiscal.confirmedDate && fiscal.confirmationReferenceId);

export function registeredPldRfc(profile) {
    const fiscal = profile?.fiscalIdentity;
    if (explicitSelfConfirmation(fiscal)) return normalized(fiscal.rfc);
    if (!fiscal || !["kyc_provider", "sat_provider", "payment_processor", "captured"].includes(fiscal.rfcSource)) return null;
    const rfc = normalized(fiscal.rfc);
    const supplied = normalized(fiscal.suppliedRfc);
    if (supplied && rfc && supplied !== rfc) return null;
    return supplied || rfc;
}

const sameIdentity = (profile, identity) => profile?.webSiteKycStatus === "verified" &&
    typeof identity?.fechaNacimiento === "string" &&
    profile.fiscalIdentity?.fechaNacimiento === identity.fechaNacimiento &&
    matches(profile.customerName, name(identity)) &&
    matches(name(profile.fiscalIdentity), name(identity));

const evidenceMatchesIdentityVersion = (evidence, profile) => {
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

/** Reutilización entre referencias KYC: el SAT original y las dos identidades deben coincidir sin cruzar correcciones. */
export function reusablePldFiscalEvidence(evidence, profile, identity) {
    const fiscal = profile?.fiscalIdentity;
    const rfc = registeredPldRfc(profile);
    return Boolean(evidence && fiscal?.rfcSource === "sat_provider" && rfc &&
        evidenceMatchesIdentityVersion(evidence, profile) &&
        evidence.provider === "verificamex_sat" && evidence.status === "verified" &&
        evidence.satValid === true && evidence.nameMatch === true && evidence.birthDateMatch === true &&
        fiscal.satValidationId && evidence._id && Number.isFinite(new Date(evidence.checkedAt || 0).valueOf()) && Boolean(evidence.checkedAt) &&
        String(evidence._id) === String(fiscal.satValidationId) &&
        evidence.kycReferenceId === (fiscal.satKycReferenceId || profile.kycReferenceId) &&
        evidence.clientId === profile.clientId && evidence.websiteUsernameId === profile.websiteUsernameId &&
        normalized(evidence.rfc) === rfc && sameIdentity(profile, identity) &&
        matches(name(identity), evidence.registeredName) && dateMatches(rfc, identity));
}

/** Busca la evidencia inmutable del mismo titular; permite referencias históricas sólo con prueba estricta. */
export async function findPldFiscalEvidence(owner, profile, mongoSession, identity) {
    const fiscal = profile?.fiscalIdentity;
    const rfc = normalized(fiscal?.rfc);
    if (!rfc || !fiscal?.satValidationId || (fiscal.rfcSource && fiscal.rfcSource !== "sat_provider") ||
        (fiscal.suppliedRfc && normalized(fiscal.suppliedRfc) !== rfc) || !profile.kycReferenceId || profile.webSiteKycStatus !== "verified" ||
        profile.clientId !== owner.clientId || profile.websiteUsernameId !== owner.websiteUsernameId) return null;
    const reference = fiscal.satKycReferenceId || profile.kycReferenceId;
    const query = FiscalRfcValidation.findOne({ ...owner, _id: fiscal.satValidationId, status: "verified", kycReferenceId: reference, rfc });
    const row = await (mongoSession ? query.session(mongoSession) : query).lean();
    if (!row || !evidenceMatchesIdentityVersion(row, profile) ||
        (row.provider && row.provider !== "verificamex_sat") || row.satValid === false || row.nameMatch === false || row.birthDateMatch === false ||
        (row.registeredName && !matches(name(profile.fiscalIdentity), row.registeredName)) ||
        (fiscal.fechaNacimiento && !dateMatches(rfc, fiscal)) ||
        (identity?.fechaNacimiento && !dateMatches(rfc, identity))) return null;
    return reference === profile.kycReferenceId || reusablePldFiscalEvidence(row, profile, identity) ? row : null;
}

/** No cambia el registro del SAT ni transforma un RFC calculado en evidencia. */
export function fiscalIdentityForIne(profile, identity, calculatedRfc, evidence, now) {
    const prior = profile?.fiscalIdentity;
    const candidate = registeredPldRfc(profile);
    const base = {
        nombres: identity.nombres, apellidoPaterno: identity.apellidoPaterno, apellidoMaterno: identity.apellidoMaterno,
        fechaNacimiento: identity.fechaNacimiento, rfc: calculatedRfc, rfcSource: "calculated", suppliedRfc: null, status: "generated",
        createdDate: now.date, createdTime: now.time, updatedDate: now.date, updatedTime: now.time
    };
    if (!sameIdentity(profile, identity) || !candidate || !dateMatches(candidate, identity)) return base;
    // No repetir al titular una confirmación ya registrada. Si la política exige evidencia SAT,
    // se consulta el RFC aceptado sin transformarlo de manera automática en validación oficial.
    if (explicitSelfConfirmation(prior)) return { ...base, rfc: candidate, status: "confirmed",
        confirmationSource: prior.confirmationSource, confirmationReferenceId: prior.confirmationReferenceId,
        confirmedDate: prior.confirmedDate, confirmedTime: prior.confirmedTime };
    if (reusablePldFiscalEvidence(evidence, profile, identity)) {
        return { ...base, rfc: candidate, suppliedRfc: candidate, rfcSource: "sat_provider", status: "confirmed",
            confirmationSource: "verificamex_sat", confirmationReferenceId: prior.confirmationReferenceId,
            confirmedDate: prior.confirmedDate, confirmedTime: prior.confirmedTime,
            satValidationId: String(evidence._id), satKycReferenceId: evidence.kycReferenceId, satVerifiedAt: evidence.checkedAt || prior.satVerifiedAt };
    }
    // La evidencia de RFC externo de KYC conserva su origen; sin prueba SAT no conserva el estado SAT.
    return { ...base, rfc: candidate, suppliedRfc: candidate,
        rfcSource: prior.rfcSource === "kyc_provider" ? "kyc_provider" : "captured",
        status: prior.rfcSource === "kyc_provider" ? "confirmed" : "pending" };
}