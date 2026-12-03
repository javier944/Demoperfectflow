import PldCase from "../models/PldCase.js";
import PldIdentitySession from "../models/PldIdentitySession.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import WithdrawalSession from "../models/WithdrawalSession.js";
import PldAudit from "../models/PldAudit.js";
import { compareNames } from "../utils/nameComparison.js";
import { inTransaction } from "../utils/mongoTransaction.js";
import { decryptJson, encryptJson, evidenceContext } from "./pldEvidence.service.js";
import { getDomicileStatus } from "./pldDomicile.service.js";
import { countryOfBirthFromCurp, humanUpper, normalizePhone, normalizeEmail } from "./profileContact.service.js";

const failure = (status, code, message) => Object.assign(new Error(message), { status, code });
const context = owner => evidenceContext({ ...owner, sessionId: "case" }, "profile");
const clean = (value, max) => typeof value === "string" && value.trim() && value.trim().length <= max ? humanUpper(value) : null;
const isMexicanCountry = value => ["MÉXICO", "MEXICO", "MEX"].includes(value);
const foreignBirth = curp => typeof curp === "string" && /^[A-Z]{4}\d{6}[HMX]NE[A-Z]{3}[A-Z0-9]\d$/.test(curp);

async function profileContext({ owner, dossier, row, identity, profile, mongoSession }) {
    const read = query => (mongoSession ? query.session(mongoSession) : query).lean();
    // Nunca reutilizar PII de un perfil recibido sin select de contacto.
    const contactProfile = await read(WithdrawalProfile.findOne(owner).select("+phone +email +occupation +countryOfBirth"));
    const current = contactProfile || profile;
    if (dossier === undefined) dossier = await read(PldCase.findOne(owner).select("+profile +domicile"));
    if (row === undefined) row = dossier?.identitySessionId ? await read(PldIdentitySession.findOne({ ...owner, sessionId: dossier.identitySessionId, status: "verified" }).select("+identity")) : null;
    if (identity === undefined) identity = row?.identity && decryptJson(row.identity, evidenceContext(row, "identity"));
    if (!row || !identity || row.status !== "verified" || !current || current.webSiteKycStatus !== "verified" ||
        current.kycReferenceId !== row.providerId || row.sessionId !== dossier?.identitySessionId ||
        !Number.isFinite(Number(identity.expiryYear)) || Number(identity.expiryYear) < new Date().getUTCFullYear() ||
        compareNames(identity.legalName, current.customerName).decision !== "match")
        throw failure(409, "PLD_IDENTITY_REQUIRED", "Primero completa la identificación del titular.");
    const saved = dossier?.profile ? decryptJson(dossier.profile, context(owner)) : null;
    // El contacto del casino tiene prioridad. Un perfil histórico de Backoffice/API puede conservar
    // su contacto previamente acreditado sin inventar datos ni pedirlos al jugador.
    const phone = normalizePhone(current.phone) || normalizePhone(saved?.phone);
    const email = normalizeEmail(current.email) || normalizeEmail(saved?.email);
    const occupation = clean(current.occupation, 200) || clean(saved?.occupation, 200);
    const curp = humanUpper(identity.curp);
    const derivedCountry = countryOfBirthFromCurp(curp);
    const validCountry = value => {
        const cleaned = clean(value, 80);
        return foreignBirth(curp) && isMexicanCountry(cleaned) ? null : cleaned;
    };
    const merchantCountry = validCountry(current.countryOfBirth);
    const savedCountry = validCountry(saved?.countryOfBirth);
    const country = derivedCountry || merchantCountry || savedCountry;
    const countrySource = derivedCountry ? "validated_curp" : merchantCountry ? "merchant_recorded" : savedCountry ? saved?.countryOfBirthSource || "merchant_recorded" : null;
    const nationality = "MEXICANA"; // Solo tras verificar la credencial INE ligada al titular.
    const domicile = await getDomicileStatus(owner, dossier, row, identity, current, mongoSession);
    const merchantContactRequired = !phone || !email;
    const occupationRequired = !occupation;
    const countryOfBirthRequired = !country;
    const domicileReady = ["confirmed_ine", "accepted"].includes(domicile.status);
    const recordRequired = !saved || saved.identitySessionId !== row.sessionId ||
        saved.phone !== phone || saved.email !== email || saved.occupation !== occupation ||
        saved.countryOfBirth !== country || saved.nationality !== nationality ||
        saved.addressConfirmed !== true || (domicileReady && saved.domicileEvidence !== domicile.status);
    const requirements = { merchantContactRequired, occupationRequired, countryOfBirthRequired, recordRequired,
        complete: !merchantContactRequired && !occupationRequired && !countryOfBirthRequired && !recordRequired && domicileReady };
    return { current, dossier, row, identity, saved, phone, email, occupation, country, countrySource, derivedCountry, nationality, domicile, domicileReady, requirements };
}

/** Devuelve sólo requisitos; nunca publica contacto o datos personales al portal. */
export async function getPldProfileRequirements(options) {
    return (await profileContext(options)).requirements;
}

/** Vincula la declaración de ocupación/país con la identidad y dirección ya confirmadas. */
export async function recordWithdrawalPldProfile({ owner, session, body, requestId }, { transaction = inTransaction } = {}) {
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => !["occupation", "countryOfBirth"].includes(key)))
        throw failure(400, "PLD_PROFILE_INVALID", "Sólo puedes completar ocupación y país de nacimiento pendientes.");
    return transaction(async mongoSession => {
        const activeQuery = WithdrawalSession.findOne({ ...owner, sessionId: session.sessionId, status: "pending", portalClosedAt: null,
            expiresAt: { $gt: new Date() }, "pendingPldAccount.clabe": session.pendingPldAccount?.clabe,
            "pendingPldAccount.verificationId": session.pendingPldAccount?.verificationId });
        const active = await (mongoSession ? activeQuery.session(mongoSession) : activeQuery).lean();
        if (!active) throw failure(409, "PLD_PORTAL_STAGE_REQUIRED", "La sesión de retiro ya no está disponible.");
        const current = await profileContext({ owner, mongoSession });
        const { requirements } = current;
        if (requirements.merchantContactRequired)
            throw failure(409, "PLD_MERCHANT_CONTACT_REQUIRED", "Tu comercio necesita registrar tu teléfono y correo electrónico.");
        if (!current.domicileReady)
            throw failure(409, "PLD_DOMICILE_REQUIRED", "Primero confirma tu domicilio.");
        const occupation = requirements.occupationRequired ? clean(body.occupation, 200) : current.occupation;
        const country = requirements.countryOfBirthRequired ? clean(body.countryOfBirth, 80) : current.country;
        if (!occupation || !country || (foreignBirth(humanUpper(current.identity.curp)) && isMexicanCountry(country)))
            throw failure(400, "PLD_PROFILE_INVALID", "Completa tu ocupación y país de nacimiento reales.");
        if ((!requirements.occupationRequired && body.occupation !== undefined && clean(body.occupation, 200) !== current.occupation) ||
            (!requirements.countryOfBirthRequired && body.countryOfBirth !== undefined && clean(body.countryOfBirth, 80) !== current.country))
            throw failure(409, "PLD_PROFILE_ALREADY_RECORDED", "Los datos registrados deben corregirse con tu comercio.");
        if (requirements.complete) return { profileRecorded: true, reused: true };
        const address = current.domicile.saved?.address;
        if (!address) throw failure(409, "PLD_DOMICILE_REQUIRED", "No consta tu domicilio confirmado.");
        const normalized = Object.fromEntries(Object.entries(address).map(([key, value]) =>
            [key, ["source", "identitySessionId"].includes(key) ? value : humanUpper(value)]));
        const profile = { ...(current.saved || {}), countryOfBirth: country,
            countryOfBirthSource: requirements.countryOfBirthRequired ? "customer_declaration" : current.countrySource,
            nationality: current.nationality, nationalitySource: "validated_ine",
            occupation, phone: current.phone, email: current.email,
            address: normalized, addressConfirmed: true, addressSource: current.domicile.saved.matchesIne ? "verified_ine" : "declared",
            interiorNumber: normalized.interiorNumber || null, domicileEvidence: current.domicile.status,
            source: "withdrawal_portal", identitySessionId: current.row.sessionId, recordedAt: new Date() };
        const encrypted = encryptJson(profile, context(owner));
        const updated = await PldCase.updateOne({ ...owner, identitySessionId: current.row.sessionId }, { $set: { profile: encrypted } }, { session: mongoSession });
        if (updated.matchedCount !== 1) throw failure(409, "PLD_PROFILE_CHANGED", "El expediente cambió. Consulta nuevamente tu sesión.");
        await PldAudit.create([{ ...owner, sessionId: "case", withdrawalSessionId: session.sessionId, action: "profile_recorded",
            snapshot: encrypted, requestId }], { session: mongoSession });
        return { profileRecorded: true, reused: false };
    });
}
