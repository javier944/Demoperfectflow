import PldCase from "../models/PldCase.js";
import PldIdentitySession from "../models/PldIdentitySession.js";
import PldDocument from "../models/PldDocument.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import { decryptJson, evidenceContext } from "./pldEvidence.service.js";
import { compareNames } from "../utils/nameComparison.js";
import { humanUpper, normalizePhone, normalizeEmail, countryOfBirthFromCurp } from "./profileContact.service.js";

const profileError = (message, status = 400, code = "PLD_PROFILE_INVALID") => Object.assign(new Error(message), { status, code });
const bounded = (value, field, maximum = 200, optional = false) => {
    if (optional && (value === undefined || value === null || value === "")) return null;
    if (typeof value !== "string" || !value.trim() || value.trim().length > maximum)
        throw profileError("Completa el campo " + field + ".");
    return humanUpper(value);
};

/** La dirección procede de una evidencia del titular vigente, no del body del comercio. */
export function verifiedIneAddress(row, identity, profile, now = new Date()) {
    if (!row?.providerId || row.status !== "verified" || row.providerMode === "aws_only" || row.evidenceStatus !== "complete" ||
        !profile || profile.webSiteKycStatus !== "verified" || profile.kycReferenceId !== row.providerId ||
        !identity || !Number.isFinite(identity.expiryYear) || identity.expiryYear < now.getUTCFullYear() ||
        compareNames(identity.legalName, profile.customerName).decision !== "match" ||
        typeof identity.address !== "string" || !identity.address.trim() || identity.address.trim().length > 500) {
        throw profileError("No hay un domicilio disponible en la identificación vigente del titular. Registra el domicilio declarado.", 409, "PLD_INE_ADDRESS_UNAVAILABLE");
    }
    return { raw: humanUpper(identity.address), source: "verified_ine", identitySessionId: row.sessionId };
}

/** Normaliza datos reales del titular; jamás completa datos personales o declaraciones por inferencia. */
export function normalizePldProfile(input = {}, addressEvidence = null) {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw profileError("Completa los datos del titular.");
    if (input.addressConfirmed !== true) throw profileError("Confirma el domicilio declarado.");
    const profile = {
        countryOfBirth: bounded(input.countryOfBirth, "countryOfBirth", 80),
        nationality: bounded(input.nationality, "nationality", 80),
        occupation: bounded(input.occupation, "occupation"),
        phone: normalizePhone(input.phone),
        email: normalizeEmail(input.email),
        addressConfirmed: true,
        domicileEvidence: "pending_review"
    };
    if (!profile.phone || !profile.email) throw profileError("El comercio debe registrar un teléfono y correo válidos.");
    if (input.addressSource === "verified_ine") {
        if (!addressEvidence) throw profileError("No hay un domicilio disponible en la identificación vigente del titular. Registra el domicilio declarado.", 409, "PLD_INE_ADDRESS_UNAVAILABLE");
        return { ...profile, addressSource: "verified_ine", address: addressEvidence, interiorNumber: null };
    }
    if (input.addressSource !== undefined && input.addressSource !== "declared") throw profileError("Origen del domicilio inválido.");
    const address = input.address || {};
    return { ...profile,
        address: { ...Object.fromEntries(["street", "exteriorNumber", "neighborhood", "postalCode", "municipality", "state", "country"].map(field => [field, bounded(address[field], field, 150)])), ...(address.city && { city: bounded(address.city, "city", 150) }) },
        interiorNumber: bounded(address.interiorNumber, "interiorNumber", 30, true)
    };
}

/** Reutiliza el domicilio OCR sólo si pertenece a la identidad vinculada al expediente. */
export async function preparePldProfile(owner, input, mongoSession) {
    const filter = { clientId: owner.clientId, websiteUsernameId: owner.websiteUsernameId };
    const read = query => (mongoSession ? query.session(mongoSession) : query).lean();
    const dossier = await read(PldCase.findOne(filter).select("identitySessionId +domicile +profile"));
    const profile = await read(WithdrawalProfile.findOne(filter).select("+phone +email +occupation +countryOfBirth"));
    const previous = dossier?.profile && decryptJson(dossier.profile, evidenceContext({ ...filter, sessionId: "case" }, "profile"));
    input = { ...input };
    for (const key of ["phone", "email", "occupation", "countryOfBirth"])
        if (input[key] === undefined) input[key] = profile?.[key] || previous?.[key];
    const row = dossier?.identitySessionId ? await read(PldIdentitySession.findOne({ ...filter,
        sessionId: dossier.identitySessionId, status: "verified", providerMode: { $ne: "aws_only" } }).select("+identity")) : null;
    const identity = row?.identity ? decryptJson(row.identity, evidenceContext(row, "identity")) : null;
    const identityCurrent = Boolean(row?.providerId && row.providerId === profile?.kycReferenceId && profile.webSiteKycStatus === "verified" && identity &&
        Number.isFinite(Number(identity.expiryYear)) && Number(identity.expiryYear) >= new Date().getUTCFullYear() &&
        compareNames(identity.legalName, profile.customerName).decision === "match");
    const linked = {};
    if (identityCurrent) {
        input.nationality = "MEXICANA";
        const country = countryOfBirthFromCurp(identity.curp);
        if (country) input.countryOfBirth = country;
        else if (typeof identity.curp === "string" && identity.curp.slice(11, 13) === "NE" && ["MÉXICO", "MEXICO", "MEX"].includes(humanUpper(input.countryOfBirth)))
            throw profileError("La CURP indica nacimiento en el extranjero. Registra el país real.");
        Object.assign(linked, { identitySessionId: row.sessionId, nationalitySource: "validated_ine",
            countryOfBirthSource: country ? "validated_curp" : previous && previous.countryOfBirth === humanUpper(input.countryOfBirth) ? previous.countryOfBirthSource || "merchant_recorded" : "merchant_recorded" });
    }
    const saved = dossier?.domicile && decryptJson(dossier.domicile, evidenceContext({ ...filter, sessionId: "case" }, "domicile"));
    if (saved && saved.identitySessionId === dossier.identitySessionId) {
        input = { ...input, addressSource: saved.matchesIne ? "verified_ine" : "declared", addressConfirmed: true, address: saved.address };
        if (!saved.matchesIne) {
            const result = normalizePldProfile(input);
            const proof = identityCurrent && saved.documentId ? await read(PldDocument.findOne({ ...filter, documentId: saved.documentId, category: "address_proof" }).select("status")) : null;
            return { ...result, ...linked, addressSource: "declared", domicileEvidence: proof?.status || "pending_review",
                address: { ...result.address, city: humanUpper(saved.address.city) } };
        }
    }
    if (input?.addressSource !== "verified_ine" || input.addressConfirmed !== true) return { ...normalizePldProfile(input), ...linked };
    return { ...normalizePldProfile(input, verifiedIneAddress(row, identity, profile)), ...linked, domicileEvidence: "confirmed_ine" };
}
