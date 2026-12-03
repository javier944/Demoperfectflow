import { createHash, randomUUID } from "node:crypto";
import { decryptJson, evidenceContext } from "./pldEvidence.service.js";

const failure = (message, code = "PLD_DECLARATIONS_REQUIRED", status = 400) => Object.assign(new Error(message), { status, code });
const text = "Declara si los recursos con los que juegas te pertenecen y si actúas por cuenta propia. Indica expresamente si conoces a un beneficiario controlador distinto de ti. Confirma que tus datos son verdaderos y que ya aceptaste el aviso de privacidad directamente con tu casino.";
const declarationVersion = "pld-declarations-v4";
const merchantAcceptanceConfirmation = "customer_confirmed_at_merchant";

const bounded = (value, field, maximum = 128) => {
    if (typeof value !== "string" || !value.trim() || value.trim().length > maximum)
        throw failure("Completa el campo " + field + ".");
    return value.trim();
};

/** La versión informada por el comercio es opcional. El aviso se acepta con el casino. */
export function normalizePldPrivacyNotice(settings = {}) {
    const version = settings.pldPrivacyNoticeVersion ?? "";
    if (typeof version !== "string" || version.trim().length > 128)
        throw failure("Indica una referencia válida del aviso de privacidad del comercio, o déjala vacía.", "INVALID_PLD_POLICY");
    return { pldPrivacyNoticeVersion: version.trim() };
}

export function declarationConsent(settings = {}) {
    const { pldPrivacyNoticeVersion } = normalizePldPrivacyNotice(settings);
    const digest = createHash("sha256").update(JSON.stringify([declarationVersion, text, pldPrivacyNoticeVersion])).digest("hex");
    return { version: declarationVersion + ":" + digest, text, privacyNoticeVersion: pldPrivacyNoticeVersion || null,
        privacyNoticeAcceptanceSource: merchantAcceptanceConfirmation };
}

/** Registra una aceptación real, o la referencia de una aceptación previamente recogida por el comercio. */
export function preparePldDeclarations(input, { consent, portal, operator, requestId, now = new Date() } = {}) {
    if (typeof input?.fundsOwnAndOnOwnBehalf !== "boolean" || typeof input.knowsBeneficialOwner !== "boolean" || input.dataAccurate !== true || input.privacyNoticeAccepted !== true)
        throw failure("Responde si los recursos te pertenecen, si actúas por cuenta propia, si conoces a un beneficiario controlador y confirma tus datos y que ya aceptaste el aviso de privacidad con tu casino.");
    let beneficialOwnerInfoAvailable = null;
    let beneficialOwnerName = null;
    let beneficialOwnerDetails = null;
    if (input.knowsBeneficialOwner) {
        if (typeof input.beneficialOwnerInfoAvailable !== "boolean")
            throw failure("Indica si cuentas con información para identificar al beneficiario controlador.");
        beneficialOwnerInfoAvailable = input.beneficialOwnerInfoAvailable;
        if (beneficialOwnerInfoAvailable) {
            beneficialOwnerName = typeof input.beneficialOwnerName === "string" && input.beneficialOwnerName.trim() ? bounded(input.beneficialOwnerName, "nombre del beneficiario controlador", 200).toLocaleUpperCase("es-MX") : null;
            beneficialOwnerDetails = typeof input.beneficialOwnerDetails === "string" && input.beneficialOwnerDetails.trim() ? bounded(input.beneficialOwnerDetails, "datos del beneficiario controlador", 500).toLocaleUpperCase("es-MX") : null;
            if (!beneficialOwnerName && !beneficialOwnerDetails) throw failure("Registra los datos de identificación de los que dispongas.");
        }
    }
    const common = { version: declarationVersion, fundsOwnAndOnOwnBehalf: input.fundsOwnAndOnOwnBehalf,
        knowsBeneficialOwner: input.knowsBeneficialOwner, beneficialOwnerInfoAvailable, beneficialOwnerName, beneficialOwnerDetails,
        reviewRequired: !input.fundsOwnAndOnOwnBehalf || input.knowsBeneficialOwner, dataAccurate: true,
        privacyNoticeAccepted: true, requestId };
    if (portal) {
        if (!consent || consent.privacyNoticeAcceptanceSource !== merchantAcceptanceConfirmation || input.declarationConsentVersion !== consent.version)
            throw failure("El texto de las declaraciones cambió. Consulta nuevamente el expediente.", "PLD_DECLARATIONS_CONSENT_CHANGED", 409);
        if (Object.hasOwn(input, "privacyNoticeVersion") || Object.hasOwn(input, "signatureReference") || Object.hasOwn(input, "privacyNoticeUrl"))
            throw failure("La referencia y versión de aceptación se generan en Perfect Flow.");
        return { ...common, source: "withdrawal_portal", version: consent.version, privacyNoticeVersion: consent.privacyNoticeVersion,
            privacyNoticeAcceptanceSource: merchantAcceptanceConfirmation, declarationText: consent.text, signatureReference: randomUUID(),
            confirmedAt: now, withdrawalSessionId: portal.session.sessionId };
    }
    if (operator && input.recordedByMerchant !== true)
        throw failure("Confirma que el titular realizó las declaraciones y que el comercio conserva su evidencia.");
    return { ...common, source: operator ? "merchant_backoffice" : "merchant_api",
        privacyNoticeVersion: bounded(input.privacyNoticeVersion, "privacyNoticeVersion"),
        signatureReference: bounded(input.signatureReference, "signatureReference"),
        recordedAt: now, ...(operator && { recordedBy: operator }) };
}

const declarationContext = (owner, section) => evidenceContext({ ...owner, sessionId: "case" }, section);
export const readPldDeclarations = (owner, dossier) => dossier?.declarations ? decryptJson(dossier.declarations, declarationContext(owner, "declarations")) : null;
export const readPldDeclarationsReview = (owner, dossier) => dossier?.declarationsReview ? decryptJson(dossier.declarationsReview, declarationContext(owner, "declarationsReview")) : null;
export const declarationFingerprint = declarations => createHash("sha256").update(JSON.stringify(declarations)).digest("hex");

/** Sólo una revisión explícita sobre la declaración vigente permite continuar; las declaraciones antiguas no inventan respuestas. */
export function declarationStatus(owner, dossier) {
    const declarations = readPldDeclarations(owner, dossier);
    const merchantConfirmation = declarations?.source === "withdrawal_portal" &&
        declarations.privacyNoticeAcceptanceSource === merchantAcceptanceConfirmation &&
        typeof declarations.withdrawalSessionId === "string" && declarations.withdrawalSessionId.trim() &&
        Boolean(declarations.confirmedAt) && Number.isFinite(new Date(declarations.confirmedAt).getTime());
    const noticeReference = typeof declarations?.privacyNoticeVersion === "string" && declarations.privacyNoticeVersion.trim();
    if (!declarations || typeof declarations.fundsOwnAndOnOwnBehalf !== "boolean" || typeof declarations.knowsBeneficialOwner !== "boolean" ||
        declarations.dataAccurate !== true || declarations.privacyNoticeAccepted !== true || typeof declarations.signatureReference !== "string" ||
        !declarations.signatureReference.trim() || (declarations.privacyNoticeAcceptanceSource === merchantAcceptanceConfirmation ? !merchantConfirmation : !noticeReference)) return "missing";
    if (declarations.knowsBeneficialOwner && typeof declarations.beneficialOwnerInfoAvailable !== "boolean") return "missing";
    if (declarations.knowsBeneficialOwner && declarations.beneficialOwnerInfoAvailable &&
        ![declarations.beneficialOwnerName, declarations.beneficialOwnerDetails].some(value => typeof value === "string" && value.trim())) return "missing";
    if (declarations.fundsOwnAndOnOwnBehalf && !declarations.knowsBeneficialOwner && declarations.reviewRequired !== true) return "recorded";
    const review = readPldDeclarationsReview(owner, dossier);
    if (!review || review.declarationFingerprint !== declarationFingerprint(declarations) || !["accepted", "rejected"].includes(review.status)) return "review_pending";
    return review.status === "accepted" ? "review_accepted" : "review_rejected";
}

/** Una nueva declaración no borra la necesidad previa de revisión de fondos ajenos o beneficiario controlador. */
export function preserveDeclarationReview(declarations, previous) {
    if (!previous || previous.reviewRequired !== true && previous.fundsOwnAndOnOwnBehalf !== false && previous.knowsBeneficialOwner !== true) return declarations;
    return { ...declarations, reviewRequired: true, correctionOf: declarationFingerprint(previous) };
}

export function preparePldDeclarationsReview(input, { owner, dossier, operator, requestId, now = new Date() } = {}) {
    const current = declarationStatus(owner, dossier);
    if (!["review_pending", "review_rejected"].includes(current))
        throw failure("La declaración no está pendiente de revisión.", "PLD_DECLARATIONS_REVIEW_CONFLICT", 409);
    const declarations = readPldDeclarations(owner, dossier);
    const fingerprint = declarationFingerprint(declarations);
    if (input?.declarationFingerprint !== fingerprint)
        throw failure("La declaración cambió. Consulta nuevamente el expediente.", "PLD_DECLARATIONS_REVIEW_CONFLICT", 409);
    if (!["accepted", "rejected"].includes(input.status)) throw failure("Indica el resultado de la revisión.", "PLD_REVIEW_INVALID");
    return { declarationFingerprint: fingerprint, status: input.status, reason: bounded(input.reason, "motivo de revisión", 500).toLocaleUpperCase("es-MX"),
        evidenceReference: input.status === "accepted" ? bounded(input.evidenceReference, "referencia de la evidencia revisada", 200) : null,
        reviewedBy: bounded(operator, "operador", 120), reviewedAt: now, requestId };
}
