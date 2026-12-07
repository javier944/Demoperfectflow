/** Servicio de análisis, custodia cifrada y aplicación atómica de correcciones de identidad tras lectura INE. */
import { createHash, createHmac, randomUUID } from "node:crypto";
import mongoose from "mongoose";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import WithdrawalSession from "../models/WithdrawalSession.js";
import WithdrawalIdentityCheck from "../models/WithdrawalIdentityCheck.js";
import AccountVerification from "../models/AccountVerification.js";
import IdentityCorrection from "../models/IdentityCorrection.js";
import MerchantRiskPolicy from "../models/MerchantRiskPolicy.js";
import StandaloneIdentityServicePolicy from "../models/StandaloneIdentityServicePolicy.js";
import StandaloneIdentityOperation from "../models/StandaloneIdentityOperation.js";
import StandaloneLivenessSession from "../models/StandaloneLivenessSession.js";
import PldAudit from "../models/PldAudit.js";
import PldCase from "../models/PldCase.js";
import PldIdentitySession from "../models/PldIdentitySession.js";
import RiskAlert from "../models/RiskAlert.js";
import { DEMO_VALIDATION_SOURCE } from "../config/verificationPolicy.js";
import { hasNonProductionKyc } from "../config/realEvidence.js";
import { compareNames, normalizeName, isMinorNameDifference } from "../utils/nameComparison.js";
import { generarRfc } from "./rfc.service.js";
import { getDateTimeParts } from "../utils/dateTime.js";
import { inTransaction } from "../utils/mongoTransaction.js";
import { prepareRiskLock, acquireRiskLock } from "./risk/withdrawalRisk.service.js";
import { assessAccount, getKycName, getNameReviewCandidate } from "./accountEligibility.service.js";
import { reevaluateWithdrawalNames } from "./withdrawalNameReevaluation.service.js";
import { evidenceKey, sealEvidence, openEvidence, evidenceContext, encryptJson } from "./pldEvidence.service.js";
import { readStandaloneIdentityPolicy, standaloneEvidenceKeyValue } from "./standaloneIdentityPolicy.service.js";
import { alertSharedPldIdentity, recordPldAlert } from "./pldOperationalEvents.service.js";
import { standaloneIdentityInput } from "./standaloneIdentityProvider.service.js";
import { digestInput } from "./standaloneIdentityOperation.service.js";
import { ineBirthConsistency } from "../utils/ineDocumentConsistency.js";
import { trustedNameBankEvidence } from "./nameIdentityCorroboration.service.js";

const SERVICE_IDS = ["ine_ocr_front", "ine_ocr_back", "ine_nominal", "curp_renapo", "face_liveness", "face_comparison"];
const AUTHORIZED_OPERATOR_ROLES = new Set(["superadmin", "admin", "compliance", "operations", "risk_officer", "supervisor"]);
const GENERIC_RFCS = new Set(["XAXX010101000", "XEXX010101000"]);

const serviceError = (status, code, message, extra = {}) =>
    Object.assign(new Error(message), { status, code, ...extra });

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const digest = (key, value) => createHmac("sha256", key).update(JSON.stringify(value)).digest("hex");
const cleanUpper = value => typeof value === "string" ? value.trim().replace(/\s+/g, " ").normalize("NFC").toLocaleUpperCase("es-MX") : "";
const text = value => typeof value === "string" ? value.trim().toUpperCase() : "";
const dateText = value => text(value).replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, "$3-$2-$1");
const validDate = value => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(value + "T00:00:00.000Z");
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
const curpValid = value => /^[A-Z]{4}\d{6}[HMX][A-Z]{5}[A-Z0-9]\d$/.test(value);
const personalRfc = value => /^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/.test(value) && !GENERIC_RFCS.has(value);
const keyOf = env => evidenceKey(standaloneEvidenceKeyValue(env || process.env));
const read = (query, mongoSession) => mongoSession ? query.session(mongoSession) : query;

/** Convierte ISO YYYY-MM-DD a DD/MM/AAAA para visualización; nunca inventa fechas. */
export const formatIsoDateToDisplay = value => {
    const iso = dateText(value);
    if (!validDate(iso)) return "";
    const [year, month, day] = iso.split("-");
    return `${day}/${month}/${year}`;
};

const birthDateFromCurp = curp => {
    if (!curpValid(curp)) return "";
    const yy = Number(curp.slice(4, 6));
    const mm = Number(curp.slice(6, 8));
    const dd = Number(curp.slice(8, 10));
    const century = /[A-Z]/.test(curp[16]) ? 2000 : 1900;
    const iso = `${String(century + yy).padStart(4, "0")}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
    return validDate(iso) ? iso : "";
};

const curpAad = (clientId, websiteUsernameId) => JSON.stringify([clientId, websiteUsernameId, "profile_curp"]);
const correctionAad = (clientId, websiteUsernameId, correctionId) =>
    JSON.stringify([clientId, websiteUsernameId, correctionId, "identity_correction"]);
const auditAad = (clientId, websiteUsernameId, correctionId) =>
    JSON.stringify([clientId, websiteUsernameId, correctionId, "identity_correction_audit"]);

/** Cifra la CURP para custodia en WithdrawalProfile sin almacenar texto plano. */
export const sealProfileCurp = (curp, clientId, websiteUsernameId, key) => {
    const normalized = text(curp);
    if (!curpValid(normalized)) throw serviceError(400, "INVALID_CURP", "CURP inválida para custodia.");
    return {
        curpEncrypted: sealEvidence(Buffer.from(normalized, "utf8"), curpAad(clientId, websiteUsernameId), key).toString("base64"),
        curpDigest: digest(key, [clientId, websiteUsernameId, "curp", normalized])
    };
};

/** Recupera la CURP custodiada en memoria para validaciones internas; jamás se expone en logs ni respuestas públicas. */
export const openProfileCurp = (profile, key) => {
    if (!profile) return "";
    if (profile.curpEncrypted && key) {
        try {
            const raw = openEvidence(Buffer.from(profile.curpEncrypted, "base64"), curpAad(profile.clientId, profile.websiteUsernameId), key).toString("utf8");
            return curpValid(text(raw)) ? text(raw) : "";
        } catch {
            return "";
        }
    }
    const legacy = text(profile.fiscalIdentity?.curp || profile.curp);
    return curpValid(legacy) ? legacy : "";
};

/** Huella optimista del estado actual de identidad del perfil para bloquear concurrencia y datos obsoletos. */
export const computeProfileIdentityFingerprint = (profile, storedCurp = "") => hash([
    profile?.clientId || "",
    profile?.websiteUsernameId || "",
    profile?.kycReferenceId || "",
    Number(profile?.identityVersion || 0),
    normalizeName(profile?.customerName || ""),
    normalizeName(getKycName(profile) || ""),
    dateText(profile?.fiscalIdentity?.fechaNacimiento || ""),
    text(profile?.fiscalIdentity?.rfc || ""),
    text(profile?.fiscalIdentity?.rfcSource || ""),
    text(profile?.fiscalIdentity?.suppliedRfc || ""),
    text(storedCurp || "")
]);

/** Huella del núcleo de identidad (sin depender del prefijo/homoclave RFC) para evitar repetir OCR tras confirmar o validar RFC SAT en la misma sesión. */
export const computeIdentityCoreFingerprint = ({
    clientId, websiteUsernameId, sessionId, profile, clabe, verificationId, bankName, policyFingerprint, key, storedCurp = ""
}) => digest(key, [
    clientId,
    websiteUsernameId,
    sessionId,
    profile?.kycReferenceId || "",
    normalizeName(profile?.customerName || ""),
    normalizeName(getKycName(profile) || ""),
    dateText(profile?.fiscalIdentity?.fechaNacimiento || ""),
    text(storedCurp || ""),
    String(clabe || ""),
    String(verificationId || ""),
    normalizeName(bankName || ""),
    String(policyFingerprint || "")
]);

/** Huella completa de sujeto usada por WithdrawalIdentityCheck. */
export const computeSubjectFingerprint = ({
    session, profile, account, bank, verificationId, key, storedCurp = ""
}) => digest(key, [
    session.clientId,
    session.websiteUsernameId,
    profile.kycReferenceId,
    normalizeName(profile.customerName),
    normalizeName(getKycName(profile)),
    dateText(profile.fiscalIdentity?.fechaNacimiento),
    text(profile.fiscalIdentity?.rfc),
    text(storedCurp || profile.fiscalIdentity?.curp || profile.curp),
    account.clabe,
    String(verificationId || ""),
    normalizeName(account.beneficiaryName),
    normalizeName(bank?.verifiedBeneficiaryName),
    text(bank?.taxId)
]);

/** Consulta CURP de expediente PLD verificado si existe y está disponible en el entorno local. */
export async function loadVerifiedPldCurp(clientId, websiteUsernameId, env = process.env, mongoSession = null, deps = {}) {
    if (deps.pldCurp !== undefined) return text(deps.pldCurp);
    if (deps.store && !deps.pldCases && mongoose.connection.readyState !== 1) return "";
    const pldKeyValue = env?.PLD_EVIDENCE_KEY;
    if (!pldKeyValue) return "";
    try {
        const dossier = await read((deps.pldCases || PldCase).findOne({ clientId, websiteUsernameId }).select("identitySessionId"), mongoSession).lean();
        if (!dossier?.identitySessionId) return "";
        const row = await read((deps.pldSessions || PldIdentitySession).findOne({
            clientId, websiteUsernameId, sessionId: dossier.identitySessionId, status: "verified", providerValidated: true
        }).select("+identity"), mongoSession).lean();
        if (!row?.identity) return "";
        const identity = JSON.parse(openEvidence(Buffer.from(row.identity, "base64"), evidenceContext(row, "identity"), evidenceKey(pldKeyValue)).toString("utf8"));
        return curpValid(text(identity?.curp)) ? text(identity.curp) : "";
    } catch {
        return "";
    }
}

/** Valida estrictamente la lectura frontal del INE sin inferir caracteres faltantes. */
export function inspectIneFrontObservation(fields, now = new Date()) {
    const nombres = cleanUpper(fields?.nombres);
    const apellidoPaterno = cleanUpper(fields?.primer_apellido);
    const apellidoMaterno = cleanUpper(fields?.segundo_apellido);
    const legalName = [nombres, apellidoPaterno, apellidoMaterno].filter(Boolean).join(" ");
    const fechaNacimiento = dateText(fields?.fecha_nacimiento);
    const curp = text(fields?.curp);
    const vigencia = Number(fields?.vigencia);
    const domicilio = cleanUpper(fields?.domicilio) || null;

    if (!nombres || !apellidoPaterno) {
        return { ok: false, reason: "DOCUMENT_NAME_UNREADABLE" };
    }
    const todayIso = now.toISOString().slice(0, 10);
    if (!validDate(fechaNacimiento) || Number(fechaNacimiento.slice(0, 4)) < 1900 || fechaNacimiento > todayIso) {
        return { ok: false, reason: "BIRTH_DATE_REVIEW" };
    }
    if (!curpValid(curp)) {
        return { ok: false, reason: "CURP_REVIEW" };
    }
    const curpBirth = birthDateFromCurp(curp);
    if (!curpBirth || curpBirth !== fechaNacimiento || curp.slice(4, 10) !== fechaNacimiento.slice(2).replaceAll("-", "")) {
        return { ok: false, reason: "CURP_REVIEW" };
    }
    if (!Number.isInteger(vigencia) || vigencia < now.getUTCFullYear() || vigencia > now.getUTCFullYear() + 20) {
        return { ok: false, reason: "DOCUMENT_EXPIRY_REVIEW" };
    }
    let generated;
    try {
        generated = generarRfc({ nombres, apellidoPaterno, apellidoMaterno, fechaNacimiento });
    } catch {
        return { ok: false, reason: "RFC_REVIEW" };
    }
    return {
        ok: true,
        observed: {
            nombres,
            apellidoPaterno,
            apellidoMaterno,
            legalName,
            fechaNacimiento,
            fechaNacimientoDisplay: formatIsoDateToDisplay(fechaNacimiento),
            curp,
            vigencia,
            domicilio,
            calculatedRfc: generated.rfc.toUpperCase(),
            calculatedRfcBase: generated.rfcBase.toUpperCase()
        }
    };
}

/**
 * Separa coincidencias exactas, discrepancias corregibles y contradicciones graves.
 * Una contradicción grave (titular distinto) detiene el flujo en el frente sin consumir reverso ni padrones.
 */
export function classifyDocumentDiscrepancy(observed, profile, bank, storedCurp = "", pldCurp = "") {
    const registeredName = getKycName(profile);
    const fiscal = profile?.fiscalIdentity || {};
    if (!registeredName) {
        return { status: "grave_mismatch", reason: "NAME_REVIEW" };
    }

    const profileNameComp = compareNames(registeredName, observed.legalName);
    const customerNameComp = compareNames(profile.customerName, observed.legalName);
    const hasBankHolder = Boolean(bank?.verifiedBeneficiaryName);
    const bankNameComp = hasBankHolder ? compareNames(bank.verifiedBeneficiaryName, observed.legalName) : { decision: "review" };

    // Titular claramente distinto: detener inmediatamente sin abrir corrección ni consultar reverso.
    if (profileNameComp.decision === "no_match" || customerNameComp.decision === "no_match" || (hasBankHolder && bankNameComp.decision === "no_match")) {
        return { status: "grave_mismatch", reason: "NAME_REVIEW" };
    }

    const nameChanged =
        normalizeName(fiscal.nombres || "") !== normalizeName(observed.nombres) ||
        normalizeName(fiscal.apellidoPaterno || "") !== normalizeName(observed.apellidoPaterno) ||
        normalizeName(fiscal.apellidoMaterno || "") !== normalizeName(observed.apellidoMaterno) ||
        normalizeName(profile.customerName || "") !== normalizeName(observed.legalName);
    const profileNameMatches = profileNameComp.decision === "match" && customerNameComp.decision === "match";
    const isMinorProfileName = !profileNameMatches &&
        (isMinorNameDifference(profileNameComp) || profileNameComp.decision === "match") &&
        (isMinorNameDifference(customerNameComp) || customerNameComp.decision === "match") &&
        (isMinorNameDifference(profileNameComp) || isMinorNameDifference(customerNameComp));
    const bankMatchesObserved = hasBankHolder && bankNameComp.decision === "match";

    const profileBirthDate = dateText(fiscal.fechaNacimiento);
    const birthDateMismatch = !validDate(profileBirthDate) || profileBirthDate !== observed.fechaNacimiento;

    const existingCurp = text(storedCurp || fiscal.curp || profile.curp);
    const curpMismatch = Boolean(existingCurp && existingCurp !== observed.curp);
    const pldCurpConflict = Boolean(text(pldCurp) && text(pldCurp) !== observed.curp);
    const bankTaxId = text(bank?.taxId);
    const bankCurp = curpValid(bankTaxId) ? bankTaxId : "";
    const bankCurpConflict = Boolean(bankCurp && bankCurp !== observed.curp);

    const registeredRfc = text(fiscal.rfc);
    const rfcSource = text(fiscal.rfcSource);
    const hasVerifiedExternalRfc = ["SAT_PROVIDER", "KYC_PROVIDER"].includes(rfcSource);
    const externalRfc = hasVerifiedExternalRfc ? text(fiscal.suppliedRfc || registeredRfc) : "";
    const bankRfc = personalRfc(bankTaxId) ? bankTaxId : "";
    const rfcBaseMismatch = !personalRfc(registeredRfc) || registeredRfc.slice(0, 10) !== observed.calculatedRfcBase;
    const bankRfcBaseConflict = Boolean(bankRfc && bankRfc.slice(0, 10) !== observed.calculatedRfcBase);
    const externalBankRfcConflict = Boolean(personalRfc(externalRfc) && bankRfc && externalRfc !== bankRfc);
    const verifiedRfcConflict = Boolean(hasVerifiedExternalRfc && (
        !personalRfc(externalRfc) || externalRfc.slice(0, 10) !== observed.calculatedRfcBase || nameChanged || birthDateMismatch
    ));

    const discrepancyTypes = [];
    if (!profileNameMatches) discrepancyTypes.push(isMinorProfileName ? "name_minor" : "name_review");
    if (hasBankHolder && !bankMatchesObserved) discrepancyTypes.push("bank_name_review");
    if (birthDateMismatch) discrepancyTypes.push("birth_date_mismatch");
    if (curpMismatch) discrepancyTypes.push("curp_mismatch");
    if (pldCurpConflict) discrepancyTypes.push("pld_curp_conflict");
    if (bankCurpConflict) discrepancyTypes.push("bank_curp_conflict");
    if (verifiedRfcConflict) discrepancyTypes.push("verified_rfc_conflict");
    if (rfcBaseMismatch) discrepancyTypes.push("rfc_base_mismatch");
    if (bankRfcBaseConflict) discrepancyTypes.push("bank_rfc_conflict");
    if (externalBankRfcConflict) discrepancyTypes.push("external_bank_rfc_conflict");

    // Si todo coincide exactamente con el perfil y el banco, no se abre flujo de corrección.
    if (discrepancyTypes.length === 0) {
        return { status: "match", discrepancyTypes: [], changedFields: [] };
    }

    const changedFields = [];
    if (normalizeName(fiscal.nombres || "") !== normalizeName(observed.nombres)) changedFields.push("nombres");
    if (normalizeName(fiscal.apellidoPaterno || "") !== normalizeName(observed.apellidoPaterno)) changedFields.push("apellidoPaterno");
    if (normalizeName(fiscal.apellidoMaterno || "") !== normalizeName(observed.apellidoMaterno)) changedFields.push("apellidoMaterno");
    if (birthDateMismatch) changedFields.push("fechaNacimiento");
    if (curpMismatch || !existingCurp) changedFields.push("curp");
    if (nameChanged || birthDateMismatch || rfcBaseMismatch || (rfcSource === "CALCULATED" && registeredRfc !== observed.calculatedRfc)) {
        changedFields.push("rfc");
    }

    // Si ningún dato del perfil necesita corregirse (el desacuerdo es únicamente del banco), mantener revisión directa.
    const profileHasChange = changedFields.some(field => field !== "curp" || curpMismatch);
    if (!profileHasChange) {
        const reason = bankCurpConflict ? "CURP_REVIEW" : (bankRfcBaseConflict || externalBankRfcConflict) ? "RFC_REVIEW" : "NAME_REVIEW";
        return { status: "grave_mismatch", reason };
    }

    return {
        status: "correctable",
        discrepancyTypes,
        changedFields,
        nameChanged,
        profileNameMatches,
        isMinorProfileName,
        bankMatchesObserved,
        birthDateMismatch,
        curpMismatch,
        pldCurpConflict,
        bankCurpConflict,
        bankRfcBaseConflict,
        verifiedRfcConflict,
        rfcBaseMismatch,
        externalBankRfcConflict
    };
}

/**
 * Decide si la corrección puede aplicarse automáticamente por evidencia oficial independiente
 * o si debe quedar pendiente de revisión documentada por un operador autorizado del comercio.
 */
export function nameCorrectionBankCorroborated(candidate, clabe, observed) {
    if (!candidate || candidate.account.clabe !== clabe ||
        compareNames(candidate.account.beneficiaryName, observed.legalName).decision !== "match") return false;
    const taxId = text(candidate.account.taxId);
    if (curpValid(taxId)) return taxId === observed.curp;
    if (personalRfc(taxId)) return taxId.slice(0, 10) === observed.calculatedRfcBase;
    return true; // Sin identificador fiscal independiente: la titularidad bancaria acreditada y el nombre exacto son obligatorios.
}

const legacyKyc = hasNonProductionKyc;

/** Para sustituir KYC de simulación, exige confirmación independiente de banco: no basta
 * un depósito declarado por el mismo comercio ni el nombre contenido en el perfil. */
export function legacyCorrectionBankCorroborated(bank, observed) {
    if (!bank || !observed || !["manual", "external_validation", "withdrawal"].includes(bank.source) ||
        !["verified", "review"].includes(bank.status) || bank.decisionSource === "backoffice" || bank.manuallyAuthorized === true ||
        !trustedNameBankEvidence(bank, bank) ||
        compareNames(bank.verifiedBeneficiaryName, observed.legalName).decision !== "match") return false;
    const taxId = text(bank.taxId);
    if (curpValid(taxId)) return taxId === observed.curp;
    if (personalRfc(taxId)) return taxId.slice(0, 10) === observed.calculatedRfcBase;
    return !taxId || GENERIC_RFCS.has(taxId);
}

export function evaluateCorrectionEligibility({
    profile, bank, observed, classification,
    backEvidenceValid, backConsistencyResult,
    ineNominalResult, curpRenapoResult,
    requiredServices = [], completedServices = [], bankCorroborated = null,
    faceComparisonResult = null, livenessEvidenceVerified = false,
    trustedOcrAutoReplace = false, trustedOcrValidations = null
}) {
    const pending = reason => ({ decision: "pending_review", reason });

    // Politica explicita del comercio: reemplazar campos inconsistentes con datos OCR
    // confiables (validados matematicamente: CURP RENAPO + MRZ ICAO + cruce), recalcular
    // RFC con auditoria exacta de evento/fecha/hora y dejar pasar el retiro.
    if (trustedOcrAutoReplace === true) {
        if (requiredServices.some(id => !completedServices.includes(id))) {
            return pending("REQUIRED_CHECKS_INCOMPLETE");
        }
        if (backConsistencyResult === "mismatch" || backConsistencyResult === "untrusted") {
            return pending("DOCUMENT_BACK_EVIDENCE_REQUIRED");
        }
        if (trustedOcrValidations && trustedOcrValidations.passed === false) {
            return pending("DOCUMENT_OCR_VALIDATION_FAILED");
        }
        if (classification.verifiedRfcConflict) {
            return pending("VERIFIED_RFC_CONFLICT_REVIEW");
        }
        if (classification.pldCurpConflict) {
            return pending("PLD_CURP_CONFLICT_REVIEW");
        }
        if (classification.bankCurpConflict || classification.bankRfcBaseConflict || classification.externalBankRfcConflict) {
            return pending("BANK_FISCAL_CONFLICT_REVIEW");
        }
        if (!classification.bankMatchesObserved && bankCorroborated !== true) {
            return pending("BANK_HOLDER_CORROBORATION_REQUIRED");
        }
        return {
            decision: "auto_apply",
            authorizationType: "trusted_ine_ocr",
            reason: "TRUSTED_INE_OCR_REPLACEMENT_APPLIED"
        };
    }

    const legacy = legacyKyc(profile);
    if (bank?.source === DEMO_VALIDATION_SOURCE) {
        return pending("DEMO_SIMULATION_NOT_ELIGIBLE");
    }
    if (legacy && (!SERVICE_IDS.every(id => requiredServices.includes(id) && completedServices.includes(id)) ||
        faceComparisonResult?.match !== true || livenessEvidenceVerified !== true)) {
        return pending("DEMO_SIMULATION_NOT_ELIGIBLE");
    }
    if (!backEvidenceValid || backConsistencyResult === "mismatch" || backConsistencyResult === "untrusted") {
        return pending("DOCUMENT_BACK_EVIDENCE_REQUIRED");
    }
    if (requiredServices.some(id => !completedServices.includes(id))) {
        return pending("REQUIRED_CHECKS_INCOMPLETE");
    }

    // Exigir validaciones oficiales independientes completas (INE Nominal + CURP RENAPO).
    const officialIneValid = ineNominalResult?.checked === true && ineNominalResult?.valid === true;
    const officialCurpValid = curpRenapoResult?.checked === true && curpRenapoResult?.valid === true;
    if (!officialIneValid || !officialCurpValid) {
        return pending("OFFICIAL_VALIDATION_REQUIRED");
    }

    // RENAPO debe devolver datos ciudadanos coincidentes con el OCR del INE.
    const citizen = curpRenapoResult?.officialCitizen;
    const citizenName = [citizen?.nombres, citizen?.primerApellido, citizen?.segundoApellido].map(cleanUpper).filter(Boolean).join(" ");
    const citizenMatches = Boolean(
        citizen &&
        text(citizen.curp) === observed.curp &&
        citizenName &&
        compareNames(citizenName, observed.legalName).decision === "match" &&
        (legacy ? dateText(citizen.fechaNacimiento) === observed.fechaNacimiento :
            (!citizen.fechaNacimiento || dateText(citizen.fechaNacimiento) === observed.fechaNacimiento))
    );
    if (!citizenMatches) {
        return pending("OFFICIAL_CITIZEN_DATA_INCONCLUSIVE");
    }

    // No sobreescribir automáticamente RFC verificado SAT/KYC ni CURP PLD en conflicto.
    if (classification.verifiedRfcConflict) {
        return pending("VERIFIED_RFC_CONFLICT_REVIEW");
    }
    if (classification.pldCurpConflict) {
        return pending("PLD_CURP_CONFLICT_REVIEW");
    }
    if (classification.bankCurpConflict || classification.bankRfcBaseConflict || classification.externalBankRfcConflict) {
        return pending("BANK_FISCAL_CONFLICT_REVIEW");
    }

    // La evidencia bancaria real debe corresponder al titular corregido.
    if (legacy ? bankCorroborated !== true || !legacyCorrectionBankCorroborated(bank, observed) :
        !classification.bankMatchesObserved || bankCorroborated === false) {
        return pending("BANK_HOLDER_CORROBORATION_REQUIRED");
    }

    // Sólo se auto-corrige nombre si no cambió o es una diferencia ortográfica menor (ej. ISAS -> ISLAS).
    if (classification.nameChanged && !classification.profileNameMatches && !classification.isMinorProfileName) {
        return pending("NAME_CHANGE_OPERATOR_REVIEW");
    }

    // Una fecha de nacimiento contradictoria exige además concordancia MRZ + RENAPO + RFC bancario independiente.
    if (classification.birthDateMismatch) {
        const bankTaxId = text(bank?.taxId);
        const bankCorroboratesBirth = personalRfc(bankTaxId) && bankTaxId.slice(0, 10) === observed.calculatedRfcBase;
        const citizenHasBirth = Boolean(citizen?.fechaNacimiento && dateText(citizen.fechaNacimiento) === observed.fechaNacimiento);
        if (backConsistencyResult !== "match" || !citizenHasBirth || !bankCorroboratesBirth) {
            return pending("BIRTH_DATE_CONTRADICTION_REVIEW");
        }
    }

    return {
        decision: "auto_apply",
        authorizationType: "official_corroborated",
        reason: "OFFICIAL_INE_RENAPO_BANK_CORROBORATED"
    };
}

/** Relee y autentica la evidencia efectivamente persistida para sustituir un KYC
 * histórico de laboratorio. No confía en banderas del portal, referencias sueltas
 * ni propuestas previamente aprobadas. Todas las lecturas comparten la transacción. */
export async function validateLegacyKycReplacementEvidence({
    correction, check, profile, bank, candidate, proposed, storedCurp = "", pldCurp = "",
    key, mongoSession, now = new Date(), deps = {}
}) {
    const denied = () => serviceError(409, "DEMO_SIMULATION_CORRECTION_FORBIDDEN",
        "Sustituir un KYC histórico requiere documento, padrones oficiales, biometría reciente y titularidad bancaria real.");
    const owner = { clientId: profile?.clientId, websiteUsernameId: profile?.websiteUsernameId };
    const version = Number(profile?.identityVersion || 0);
    const since = new Date(check?.consentAt).getTime();
    const afterConsent = value => {
        if (!value) return false;
        const at = new Date(value).getTime();
        return Number.isFinite(at) && at >= since && at <= now.getTime();
    };
    if (!legacyKyc(profile) || !owner.clientId || !owner.websiteUsernameId ||
        correction?.source !== "withdrawal_identity" || correction.clientId !== owner.clientId ||
        correction.websiteUsernameId !== owner.websiteUsernameId || Number(correction.profileVersionBefore) !== version ||
        !check?.checkId || check.checkId !== correction.checkId || check.sessionId !== correction.sessionId ||
        check.clientId !== owner.clientId || check.websiteUsernameId !== owner.websiteUsernameId ||
        check.correctionId !== correction.correctionId || check.status !== "processing" ||
        check.nameReviewOnly !== true || check.correctionStatus !== "collecting" ||
        !check.consentAt || !Number.isFinite(since) || since > now.getTime() ||
        !check.consentVersion || !SERVICE_IDS.every(id => check.services?.includes(id) && check.completed?.includes(id)) ||
        !check.frontEvidence || !check.backEvidence || !check.livenessSessionId ||
        correction.evidenceRefs?.face_liveness !== check.livenessSessionId ||
        !bank || bank.clientId !== owner.clientId || bank.websiteUsernameId !== owner.websiteUsernameId ||
        bank.clabe !== check.clabe || String(bank._id) !== String(check.verificationId)) throw denied();
    const refKey = serviceId => "wd-id-" + digest(key, [check.checkId, serviceId]);
    const readSealed = (sealed, aad) => JSON.parse(openEvidence(Buffer.from(sealed, "base64"), aad, key).toString("utf8"));
    const openDocument = purpose => readSealed(check[purpose], JSON.stringify([
        owner.clientId, owner.websiteUsernameId, check.sessionId, check.checkId, purpose
    ]));
    const operations = deps.operationStore || StandaloneIdentityOperation;
    const loadResult = async (id, body, allowedProviders = ["aws", "verificamex"]) => {
        const operationId = check.operationRefs?.[id];
        if (!operationId || correction.evidenceRefs?.[id] !== operationId) throw denied();
        const operation = await read(operations.findOne({ ...owner, operationId, serviceId: id,
            idempotencyKey: refKey(id), status: "completed" }).select("+encryptedResult"), mongoSession).lean();
        if (!operation || !operation.encryptedResult || !allowedProviders.includes(operation.provider) ||
            operation.profileIdentityVersion !== version || !afterConsent(operation.consentAt) ||
            !afterConsent(operation.completedAt) || new Date(operation.completedAt) < new Date(operation.consentAt) ||
            !(operation.providerSteps || []).some(step => step.provider === operation.provider &&
                step.service === id && step.status === "accepted" && afterConsent(step.occurredAt))) throw denied();
        const input = standaloneIdentityInput(id, { ...body, ...owner, consent: true });
        if (operation.payloadHash !== digestInput(key, id, input)) throw denied();
        return readSealed(operation.encryptedResult, JSON.stringify([owner.clientId, owner.websiteUsernameId, operationId, id]));
    };
    try {
        const frontImage = openDocument("frontEvidence");
        const backImage = openDocument("backEvidence");
        const front = await loadResult("ine_ocr_front", { image: frontImage });
        const back = await loadResult("ine_ocr_back", { image: backImage });
        const inspection = inspectIneFrontObservation(front?.fields || {}, now);
        if (!inspection.ok) throw denied();
        const observed = inspection.observed;
        if (!proposed || ["nombres", "apellidoPaterno", "apellidoMaterno", "fechaNacimiento", "curp", "vigencia"]
            .some(field => String(proposed[field] ?? "") !== String(observed[field] ?? ""))) throw denied();
        const backFields = back?.fields || {};
        if (!/^\d{8,9}$/.test(backFields.cic || "") || !/^\d{8,9}$/.test(backFields.id_ciudadano || "")) throw denied();
        const officialIne = await loadResult("ine_nominal", { cic: backFields.cic, idCiudadano: backFields.id_ciudadano }, ["verificamex"]);
        const officialCurp = await loadResult("curp_renapo", { curp: observed.curp }, ["verificamex"]);
        const liveness = await read((deps.livenessStore || StandaloneLivenessSession).findOne({
            ...owner, sessionId: check.livenessSessionId, idempotencyKey: refKey("face_liveness"),
            provider: "aws", status: "verified"
        }).select("+sealedEvidence +providerSessionId"), mongoSession).lean();
        if (!liveness?.sealedEvidence || !liveness.providerSessionId || liveness.providerStatus !== "SUCCEEDED" ||
            liveness.profileIdentityVersion !== version || !afterConsent(liveness.consentAt) ||
            !afterConsent(liveness.providerAttemptedAt) || !afterConsent(liveness.resultObservedAt) ||
            !afterConsent(liveness.billingRecordedAt) || !Number.isInteger(liveness.evidenceCount) || liveness.evidenceCount < 1) throw denied();
        const live = readSealed(liveness.sealedEvidence, JSON.stringify([
            owner.clientId, owner.websiteUsernameId, liveness.sessionId, "capture"
        ]));
        if (!Number.isFinite(live.confidence) || live.confidence < 80 || live.confidence > 100 || !live.referenceImage) throw denied();
        const targetImage = { mimeType: Buffer.from(live.referenceImage, "base64")[0] === 255 ? "image/jpeg" : "image/png", base64: live.referenceImage };
        const faceComparison = await loadResult("face_comparison", { sourceImage: frontImage, targetImage });
        const classification = classifyDocumentDiscrepancy(observed, profile, bank, storedCurp, pldCurp);
        if (classification.status === "grave_mismatch") throw denied();
        const bankCorroborated = nameCorrectionBankCorroborated(candidate, check.clabe, observed) &&
            legacyCorrectionBankCorroborated(bank, observed);
        const outcome = evaluateCorrectionEligibility({
            profile, bank, observed, classification,
            backEvidenceValid: true,
            backConsistencyResult: ineBirthConsistency(front.fields?.fecha_nacimiento, back?.documentConsistency),
            ineNominalResult: officialIne, curpRenapoResult: officialCurp,
            requiredServices: check.services, completedServices: check.completed,
            bankCorroborated, livenessEvidenceVerified: true, faceComparisonResult: faceComparison
        });
        if (outcome.decision !== "auto_apply") throw denied();
        return { provider: "perfect_flow_identity", reference: check.checkId };
    } catch {
        throw denied();
    }
}

const buildFieldOrigins = (changedFields, { officialCurpValid = false } = {}) => {
    const origins = {};
    for (const field of changedFields) {
        if (["nombres", "apellidoPaterno", "apellidoMaterno", "fechaNacimiento"].includes(field)) {
            origins[field] = "ine_ocr_front";
        } else if (field === "curp") {
            origins[field] = officialCurpValid ? "curp_renapo_and_ine_ocr_front" : "ine_ocr_front";
        } else if (field === "rfc") {
            origins[field] = "generated_from_corrected_identity";
        }
    }
    return origins;
};

const buildBeforeSnapshot = (profile, storedCurp) => {
    const fiscal = profile?.fiscalIdentity || {};
    const birthIso = dateText(fiscal.fechaNacimiento);
    return {
        customerName: cleanUpper(profile?.customerName || ""),
        kycProvider: profile?.kycProvider || null,
        kycReferenceId: profile?.kycReferenceId || null,
        nombres: cleanUpper(fiscal.nombres || ""),
        apellidoPaterno: cleanUpper(fiscal.apellidoPaterno || ""),
        apellidoMaterno: cleanUpper(fiscal.apellidoMaterno || ""),
        fechaNacimiento: birthIso || "",
        fechaNacimientoDisplay: formatIsoDateToDisplay(birthIso),
        curp: text(storedCurp || "") || null,
        rfc: text(fiscal.rfc || "") || null,
        rfcSource: fiscal.rfcSource || null,
        rfcStatus: fiscal.status || null,
        satValidationId: fiscal.satValidationId || null
    };
};

const sealCorrectionPayload = (clientId, websiteUsernameId, correctionId, payload, key) =>
    sealEvidence(Buffer.from(JSON.stringify(payload), "utf8"), correctionAad(clientId, websiteUsernameId, correctionId), key).toString("base64");

const openCorrectionPayload = (row, key) =>
    JSON.parse(openEvidence(Buffer.from(row.encryptedPayload, "base64"), correctionAad(row.clientId, row.websiteUsernameId, row.correctionId), key).toString("utf8"));

const safeCorrectionSummary = row => ({
    correctionId: row.correctionId,
    clientId: row.clientId,
    websiteUsernameId: row.websiteUsernameId,
    sessionId: row.sessionId,
    checkId: row.checkId,
    source: row.source || "withdrawal_identity",
    pldIdentitySessionId: row.pldIdentitySessionId || null,
    status: row.status,
    authorizationType: row.authorizationType || null,
    discrepancyTypes: row.discrepancyTypes || [],
    changedFields: row.changedFields || [],
    fieldOrigins: row.fieldOrigins || {},
    reason: row.reason || null,
    profileVersionBefore: row.profileVersionBefore ?? 0,
    profileVersionAfter: row.profileVersionAfter ?? null,
    profileFingerprintBefore: row.profileFingerprintBefore,
    profileFingerprintAfter: row.profileFingerprintAfter || null,
    rfcChanged: row.rfcChanged === true,
    rfcConfirmationRequired: row.rfcConfirmationRequired === true,
    previousRfcSource: row.previousRfcSource || null,
    preservedFiscalValidationId: row.preservedFiscalValidationId || null,
    clabeLast4: row.clabeLast4 || null,
    evidenceRefs: row.evidenceRefs || {},
    authorizedBy: row.authorizedBy || null,
    authorizedRole: row.authorizedRole || null,
    resolutionReason: row.resolutionReason || null,
    resolvedAt: row.resolvedAt || null,
    createdAt: row.createdAt || null,
    updatedAt: row.updatedAt || null
});

/** Crea o actualiza de manera idempotente la propuesta cifrada de corrección vinculada al checkId. */
export async function upsertIdentityCorrectionProposal({
    session, profile, account, bank, checkId, observed, classification,
    storedCurp = "", status = "collecting", reason = null, evidenceRefs = {},
    officialCitizen = null, requestId = null, source = "withdrawal_identity",
    pldIdentitySessionId = null, pldIdentity = null, key, deps = {}
}) {
    const store = deps.correctionStore || IdentityCorrection;
    if (deps.store && !deps.correctionStore && mongoose.connection.readyState !== 1) return null;

    const existing = await store.findOne({ clientId: session.clientId, checkId }).select("+encryptedPayload").lean();
    const correctionId = existing?.correctionId || randomUUID();
    const profileVersionBefore = existing ? existing.profileVersionBefore : Number(profile?.identityVersion || 0);
    const profileFingerprintBefore = existing ? existing.profileFingerprintBefore : computeProfileIdentityFingerprint(profile, storedCurp);
    const before = existing?.encryptedPayload ? openCorrectionPayload(existing, key).before : buildBeforeSnapshot(profile, storedCurp);

    const payload = {
        before,
        proposed: {
            nombres: observed.nombres,
            apellidoPaterno: observed.apellidoPaterno,
            apellidoMaterno: observed.apellidoMaterno,
            legalName: observed.legalName,
            fechaNacimiento: observed.fechaNacimiento,
            fechaNacimientoDisplay: observed.fechaNacimientoDisplay,
            curp: observed.curp,
            vigencia: observed.vigencia,
            domicilio: observed.domicilio,
            calculatedRfc: observed.calculatedRfc,
            calculatedRfcBase: observed.calculatedRfcBase
        },
        officialCitizen: officialCitizen || null,
        ...(pldIdentity ? { pldIdentity } : {}),
        bankHolder: bank?.source !== DEMO_VALIDATION_SOURCE ? cleanUpper(bank?.verifiedBeneficiaryName || "") : "",
        bankHolderVerified: Boolean(bank?.verifiedBeneficiaryName && bank?.source !== DEMO_VALIDATION_SOURCE),
        clabe: account?.clabe || bank?.clabe || null,
        accountVerificationId: String(account?.accountVerificationId || bank?._id || "")
    };

    const encryptedPayload = sealCorrectionPayload(session.clientId, session.websiteUsernameId, correctionId, payload, key);
    const fieldsToSet = {
        source,
        pldIdentitySessionId: pldIdentitySessionId || null,
        status,
        discrepancyTypes: classification.discrepancyTypes || [],
        changedFields: classification.changedFields || [],
        fieldOrigins: buildFieldOrigins(classification.changedFields || [], { officialCurpValid: evidenceRefs.officialCurpValid === true }),
        reason,
        rfcChanged: (classification.changedFields || []).includes("rfc"),
        rfcConfirmationRequired: (classification.changedFields || []).includes("rfc"),
        previousRfcSource: profile?.fiscalIdentity?.rfcSource || null,
        preservedFiscalValidationId: profile?.fiscalIdentity?.satValidationId || null,
        clabeLast4: (account?.clabe || bank?.clabe) ? String(account?.clabe || bank?.clabe).slice(-4) : null,
        accountVerificationId: String(account?.accountVerificationId || bank?._id || "") || null,
        evidenceRefs,
        encryptedPayload,
        ...(requestId ? { requestId } : {})
    };

    if (existing) {
        if (["applied", "rejected"].includes(existing.status)) return existing;
        await store.updateOne({ clientId: session.clientId, checkId, status: { $in: ["collecting", "pending_review"] } }, { $set: fieldsToSet });
        return { ...existing, ...fieldsToSet };
    }

    const created = await store.create({
        correctionId,
        clientId: session.clientId,
        websiteUsernameId: session.websiteUsernameId,
        sessionId: session.sessionId,
        checkId,
        profileVersionBefore,
        profileFingerprintBefore,
        ...fieldsToSet
    });
    if (status === "pending_review") {
        await recordCorrectionAudit({
            clientId: session.clientId,
            websiteUsernameId: session.websiteUsernameId,
            sessionId: session.sessionId,
            correctionId,
            action: "identity_correction_proposed",
            operator: "system_ocr",
            requestId,
            key,
            summary: { changedFields: fieldsToSet.changedFields, discrepancyTypes: fieldsToSet.discrepancyTypes, reason }
        }, null, deps);
    }
    return created.toObject ? created.toObject() : created;
}

async function recordCorrectionAudit({ clientId, websiteUsernameId, sessionId, correctionId, action, operator, requestId, key, summary }, mongoSession, deps = {}) {
    if (deps.store && !deps.auditStore && mongoose.connection.readyState !== 1) return;
    const model = deps.auditStore || PldAudit;
    const snapshot = sealEvidence(Buffer.from(JSON.stringify(summary), "utf8"), auditAad(clientId, websiteUsernameId, correctionId), key).toString("base64");
    const doc = {
        clientId,
        websiteUsernameId,
        sessionId,
        withdrawalSessionId: sessionId,
        action,
        operator: operator || null,
        requestId: requestId || null,
        evidenceId: correctionId,
        snapshot
    };
    if (mongoSession) {
        await model.create([doc], { session: mongoSession });
    } else {
        await model.create(doc);
    }
}

async function emitPostCorrectionAlert({ clientId, websiteUsernameId, sessionId, checkId, customerName, reason, message }, mongoSession = null, deps = {}) {
    const source = deps.alerts || RiskAlert;
    const fp = hash([clientId, checkId, reason]);
    await source.updateOne({ clientId, sessionId, fingerprint: fp }, {
        $setOnInsert: {
            websiteUsernameId,
            customerName,
            operationType: "identity",
            evidenceSource: "withdrawal_identity",
            noticeType: "withdrawal_identity_review",
            state: "open",
            evaluation: {
                status: "complete",
                action: "review",
                score: null,
                evaluatedAt: new Date(),
                customerMessage: message
            }
        }
    }, { upsert: true, ...(mongoSession ? { session: mongoSession } : {}) });
}

/**
 * Aplica atómicamente la corrección de identidad al perfil, cifra la CURP, recalcula RFC si aplica,
 * invalida autorizaciones obsoletas, reevalúa titularidad bancaria y actualiza el check de retiro sin repetir OCR.
 */
export async function applyProfileCorrectionAtomic({
    clientId,
    correctionId,
    authorizationType,
    operatorId = null,
    operatorRole = null,
    operatorAttributionMode = null,
    resolutionReason = null,
    triggerEventType = null,
    triggerOperationId = null,
    triggerProvider = null,
    expectedProfileVersion = null,
    expectedProfileFingerprint = null,
    expectedPldLeaseUntil = null,
    requestId = null,
    env = process.env,
    deps = {}
}) {
    const key = keyOf(env);
    const correctionStore = deps.correctionStore || IdentityCorrection;
    const checkStore = deps.store || WithdrawalIdentityCheck;

    const correction = await correctionStore.findOne({ clientId, correctionId }).select("websiteUsernameId checkId status").lean();
    if (!correction) {
        throw serviceError(404, "IDENTITY_CORRECTION_NOT_FOUND", "No se encontró la propuesta de corrección en este comercio.");
    }
    if (!["collecting", "pending_review"].includes(correction.status)) {
        throw serviceError(409, "IDENTITY_CORRECTION_ALREADY_RESOLVED", "Esta propuesta de corrección ya fue resuelta.");
    }

    const websiteUsernameId = correction.websiteUsernameId;
    await prepareRiskLock(clientId, websiteUsernameId);

    const riskPolicy = await MerchantRiskPolicy.findOne({ clientId }).select("settings").lean();
    const contracts = await readStandaloneIdentityPolicy(clientId, env, StandaloneIdentityServicePolicy);

    const nowDate = new Date();
    const nowParts = getDateTimeParts(nowDate);
    let txResult;

    await inTransaction(async mongoSession => {
        await acquireRiskLock(clientId, websiteUsernameId, mongoSession);

        // Recargar y descifrar la propuesta dentro de la transacción para garantizar consistencia e impedir concurrencia.
        const currentCorrection = await correctionStore.findOne({ clientId, correctionId }).select("+encryptedPayload").session(mongoSession).lean();
        if (!currentCorrection || !["collecting", "pending_review"].includes(currentCorrection.status)) {
            throw serviceError(409, "IDENTITY_CORRECTION_ALREADY_RESOLVED", "Esta propuesta de corrección ya fue resuelta.");
        }

        const payload = openCorrectionPayload(currentCorrection, key);
        const proposed = payload.proposed;
        if (!proposed?.nombres || !proposed?.apellidoPaterno || !validDate(proposed?.fechaNacimiento) || !curpValid(proposed?.curp)) {
            throw serviceError(409, "IDENTITY_CORRECTION_INCOMPLETE", "La propuesta no contiene datos observados completos y válidos.");
        }

        // Exigir corroboración documental mínima también en aprobación manual (nunca mutar KYC con OCR frontal aislado o rechazo oficial).
        if (authorizationType === "merchant_operator") {
            const refs = currentCorrection.evidenceRefs || {};
            if (refs.officialIneValid === false || refs.officialCurpValid === false) {
                throw serviceError(
                    409,
                    "IDENTITY_CORRECTION_OFFICIAL_REJECTED",
                    "Una consulta oficial (INE Lista Nominal o RENAPO) no confirmó la credencial o CURP; no se permite sobrescribir el perfil."
                );
            }
            const hasFrontOcr = Boolean(refs.ine_ocr_front);
            const hasValidBackOcr = refs.backEvidenceValid === true &&
                refs.backConsistency !== "untrusted" &&
                refs.backConsistency !== "mismatch";
            const hasConfirmedOfficial = refs.officialIneValid === true || refs.officialCurpValid === true;
            const officialRequired = refs.officialRequired === true;
            if (!hasFrontOcr || !hasValidBackOcr || (officialRequired && !hasConfirmedOfficial)) {
                throw serviceError(
                    409,
                    "IDENTITY_CORRECTION_INSUFFICIENT_EVIDENCE",
                    "La aprobación manual requiere OCR frontal y reverso válido (y confirmación oficial cuando la política del comercio la exige)."
                );
            }
        }

        const profile = await WithdrawalProfile.findOne({ clientId, websiteUsernameId }).select("+curpEncrypted +curpDigest").session(mongoSession).lean();
        if (!profile || profile.webSiteKycStatus !== "verified" || !profile.kycReferenceId) {
            throw serviceError(409, "IDENTITY_PROFILE_UNAVAILABLE", "El perfil de identidad no permite aplicar esta corrección.");
        }
        const legacyMigration = legacyKyc(profile);
        const trustedOcrFlow = authorizationType === "trusted_ine_ocr" &&
            riskPolicy?.settings?.withdrawalIdentityAutoReplaceFromOcr === true;
        if (legacyMigration && !trustedOcrFlow && (authorizationType !== "official_corroborated" || currentCorrection.source !== "withdrawal_identity")) {
            throw serviceError(409, "DEMO_SIMULATION_CORRECTION_FORBIDDEN", "Un perfil de simulación no puede autorizar correcciones reales de identidad.");
        }

        const currentCurp = openProfileCurp(profile, key);
        const currentVersion = Number(profile.identityVersion || 0);
        const currentFingerprint = computeProfileIdentityFingerprint(profile, currentCurp);

        // El bloqueo optimista exige SIEMPRE coincidir con el estado original sobre el que nació la propuesta
        // y, si el operador envió expectedProfileVersion/expectedProfileFingerprint, también con esos valores.
        if (currentVersion !== Number(currentCorrection.profileVersionBefore) ||
            currentFingerprint !== currentCorrection.profileFingerprintBefore) {
            throw serviceError(409, "IDENTITY_PROFILE_CONCURRENT_CHANGE", "El perfil de identidad cambió respecto a la propuesta original. Genera una nueva revisión.");
        }
        if ((expectedProfileVersion !== null && expectedProfileVersion !== undefined && currentVersion !== Number(expectedProfileVersion)) ||
            (expectedProfileFingerprint && currentFingerprint !== expectedProfileFingerprint)) {
            throw serviceError(409, "IDENTITY_PROFILE_CONCURRENT_CHANGE", "El perfil de identidad cambió durante la revisión. Consulta los datos actuales.");
        }

        // El candidato nominal debe conservar una corroboración bancaria real al aplicar
        // la propuesta. El riesgo de una cuenta sustituida, bloqueada o no confirmada
        // no se resuelve mediante el OCR, aun con padrones oficiales correctos.
        let legacyProvenance = null;
        if (authorizationType === "official_corroborated" && currentCorrection.checkId) {
            const currentCheck = await checkStore.findOne({
                clientId, websiteUsernameId, checkId: currentCorrection.checkId
            }).select("+frontEvidence +backEvidence").session(mongoSession).lean();
            if (currentCheck?.nameReviewOnly) {
                const candidate = await (deps.nameReviewCandidate || getNameReviewCandidate)(profile, currentCheck.verificationId);
                const proposedName = [proposed.nombres, proposed.apellidoPaterno, proposed.apellidoMaterno].map(cleanUpper).filter(Boolean).join(" ");
                if (!nameCorrectionBankCorroborated(candidate, payload.clabe, { ...proposed, legalName: proposedName, calculatedRfcBase: generarRfc({
                    nombres: proposed.nombres, apellidoPaterno: proposed.apellidoPaterno,
                    apellidoMaterno: proposed.apellidoMaterno || "", fechaNacimiento: proposed.fechaNacimiento
                }).rfcBase })) {
                    throw serviceError(409, "ACCOUNT_CORROBORATION_REQUIRED", "La cuenta bancaria requiere corroboración antes de corregir la identidad.");
                }
                if (legacyMigration) {
                    // Reconsultar la última verificación dentro de la transacción; una
                    // verificación vieja, de simulación o sustituida no permite promoción.
                    const bank = await AccountVerification.findOne({
                        clientId, websiteUsernameId, clabe: currentCheck.clabe,
                        source: { $ne: DEMO_VALIDATION_SOURCE }
                    }).sort({ createdAt: -1, _id: -1 }).session(mongoSession).lean();
                    const pldCurp = await loadVerifiedPldCurp(clientId, websiteUsernameId, env, mongoSession, deps);
                    legacyProvenance = await validateLegacyKycReplacementEvidence({
                        correction: currentCorrection, check: currentCheck, profile, bank,
                        candidate, proposed, storedCurp: currentCurp, pldCurp, key, mongoSession, now: nowDate, deps
                    });
                }
            }
        }
        if (legacyMigration && !legacyProvenance && !trustedOcrFlow) {
            throw serviceError(409, "DEMO_SIMULATION_CORRECTION_FORBIDDEN", "El perfil histórico requiere una nueva comprobación real de identidad.");
        }

        const priorFiscal = profile.fiscalIdentity || {};
        const newNombres = cleanUpper(proposed.nombres);
        const newPaterno = cleanUpper(proposed.apellidoPaterno);
        const newMaterno = cleanUpper(proposed.apellidoMaterno || "");
        const newLegalName = [newNombres, newPaterno, newMaterno].filter(Boolean).join(" ");
        const newBirthDate = dateText(proposed.fechaNacimiento);
        const newCurp = text(proposed.curp);
        const generated = generarRfc({
            nombres: newNombres,
            apellidoPaterno: newPaterno,
            apellidoMaterno: newMaterno,
            fechaNacimiento: newBirthDate
        });
        const newCalculatedRfc = generated.rfc.toUpperCase();

        const nameChanged =
            normalizeName(priorFiscal.nombres || "") !== normalizeName(newNombres) ||
            normalizeName(priorFiscal.apellidoPaterno || "") !== normalizeName(newPaterno) ||
            normalizeName(priorFiscal.apellidoMaterno || "") !== normalizeName(newMaterno) ||
            normalizeName(profile.customerName || "") !== normalizeName(newLegalName);
        const birthChanged = dateText(priorFiscal.fechaNacimiento || "") !== newBirthDate;
        const curpChanged = text(currentCurp || "") !== newCurp;
        const priorRfc = text(priorFiscal.rfc || "");
        const priorRfcSource = priorFiscal.rfcSource || null;
        const rfcBaseChanged = !personalRfc(priorRfc) || priorRfc.slice(0, 10) !== newCalculatedRfc.slice(0, 10);

        // Nunca transferir una validación SAT/KYC previa ni una confirmación anterior a una identidad modificada
        // (incluyendo correcciones exclusivamente de CURP para evitar herencia transversal de evidencia SAT).
        const mustRecalculateRfc = legacyMigration || nameChanged || birthChanged || rfcBaseChanged ||
            (curpChanged && priorRfcSource === "sat_provider") ||
            (priorRfcSource === "calculated" && priorRfc !== newCalculatedRfc);
        const preservedFiscalValidationId = priorFiscal.satValidationId || null;

        const nextFiscal = {
            ...priorFiscal,
            nombres: newNombres,
            apellidoPaterno: newPaterno,
            apellidoMaterno: newMaterno,
            fechaNacimiento: newBirthDate,
            updatedDate: nowParts.date,
            updatedTime: nowParts.time
        };
        if (mustRecalculateRfc) {
            nextFiscal.rfc = newCalculatedRfc;
            nextFiscal.rfcSource = "calculated";
            nextFiscal.suppliedRfc = null;
            nextFiscal.status = "generated";
            nextFiscal.confirmationSource = null;
            nextFiscal.confirmationReferenceId = null;
            nextFiscal.confirmedDate = null;
            nextFiscal.confirmedTime = null;
            nextFiscal.satValidationId = null;
            nextFiscal.satKycReferenceId = null;
            nextFiscal.satVerifiedAt = null;
        }

        const sealedCurp = sealProfileCurp(newCurp, clientId, websiteUsernameId, key);
        const curpReferenceId = currentCorrection.evidenceRefs?.curp_renapo ||
            currentCorrection.evidenceRefs?.ine_ocr_front ||
            currentCorrection.pldIdentitySessionId || correctionId;

        const isPldIntegral = currentCorrection.source === "pld_integral" && Boolean(currentCorrection.pldIdentitySessionId);
        const pldRow = isPldIntegral
            ? await (deps.pldSessions || PldIdentitySession).findOne({
                clientId, websiteUsernameId, sessionId: currentCorrection.pldIdentitySessionId
            }).session(mongoSession).lean()
            : null;
        if (isPldIntegral) {
            if (!pldRow) {
                throw serviceError(409, "PLD_IDENTITY_SESSION_NOT_FOUND", "La sesión de identidad PLD vinculada no existe.");
            }
            const expectedPldStatus = authorizationType === "official_corroborated" ? "verifying" : "review";
            if (pldRow.status !== expectedPldStatus) {
                throw serviceError(409, "PLD_SESSION_CONCURRENT_CHANGE", "La sesión de identidad PLD cambió de estado de forma concurrente.");
            }
            if (authorizationType === "official_corroborated" && expectedPldLeaseUntil) {
                const rowLeaseMs = pldRow.processingUntil ? new Date(pldRow.processingUntil).getTime() : null;
                const expLeaseMs = new Date(expectedPldLeaseUntil).getTime();
                if (!Number.isFinite(rowLeaseMs) || rowLeaseMs !== expLeaseMs || rowLeaseMs <= Date.now()) {
                    throw serviceError(409, "PLD_SESSION_LEASE_CHANGED", "El proceso de identidad PLD perdió vigencia de forma concurrente.");
                }
            }
            if (authorizationType === "merchant_operator" && pldRow.correctionId && pldRow.correctionId !== correctionId) {
                throw serviceError(409, "PLD_SESSION_CONCURRENT_CHANGE", "La sesión PLD ya está vinculada a otra propuesta de corrección.");
            }
        }
        const canFinalizePld = Boolean(
            isPldIntegral &&
            pldRow &&
            pldRow.providerMode !== "aws_only" &&
            pldRow.evidenceStatus === "complete" &&
            pldRow.providerId
        );

        const effectiveTriggerEventType = triggerEventType ||
            currentCorrection.evidenceRefs?.triggerEventType ||
            (authorizationType === "trusted_ine_ocr" ? "identity_ocr_front_internal" : "identity_ocr_front");
        const effectiveTriggerOperationId = triggerOperationId ||
            currentCorrection.evidenceRefs?.ine_ocr_front ||
            correctionId;
        const publicReplacementAudit = {
            correctionId,
            triggerEventType: effectiveTriggerEventType,
            triggerOperationId: effectiveTriggerOperationId,
            replacedFields: Array.isArray(currentCorrection.changedFields) ? [...currentCorrection.changedFields] : [],
            rfcBefore: priorRfc || null,
            rfcAfter: nextFiscal.rfc || null,
            replacedDate: nowParts.date,
            replacedTime: nowParts.time,
            replacedAtUtc: nowDate.toISOString()
        };
        const fullReplacementAudit = {
            ...publicReplacementAudit,
            triggerProvider: triggerProvider || null
        };

        const nextReplacementHistory = Array.isArray(profile.identityReplacementHistory)
            ? [...profile.identityReplacementHistory, publicReplacementAudit].slice(-20)
            : [publicReplacementAudit];

        const profileSet = {
            customerName: newLegalName,
            fiscalIdentity: nextFiscal,
            curpEncrypted: sealedCurp.curpEncrypted,
            curpDigest: sealedCurp.curpDigest,
            curpReferenceId,
            curpVerifiedAt: nowDate,
            lastIdentityCorrectionId: correctionId,
            lastIdentityCorrectedAt: nowDate,
            lastIdentityReplacement: publicReplacementAudit,
            identityReplacementHistory: nextReplacementHistory,
            ...(canFinalizePld ? {
                kycProvider: pldRow.providerMode,
                kycReferenceId: pldRow.providerId,
                kycVerifiedDate: nowParts.date,
                kycVerifiedTime: nowParts.time
            } : {}),
            ...(legacyProvenance ? {
                kycProvider: legacyProvenance.provider,
                kycReferenceId: legacyProvenance.reference,
                kycVerifiedDate: nowParts.date,
                kycVerifiedTime: nowParts.time
            } : {})
        };

        const updatedProfile = await WithdrawalProfile.findOneAndUpdate(
            {
                _id: profile._id,
                clientId,
                websiteUsernameId,
                $or: currentVersion === 0 ? [{ identityVersion: 0 }, { identityVersion: null }, { identityVersion: { $exists: false } }] : [{ identityVersion: currentVersion }]
            },
            {
                $set: profileSet,
                $inc: { identityVersion: 1 }
            },
            { new: true, session: mongoSession }
        ).select("+curpEncrypted +curpDigest").lean();

        if (!updatedProfile) {
            throw serviceError(409, "IDENTITY_PROFILE_CONCURRENT_CHANGE", "El perfil cambió de manera concurrente. Reintenta consultando la versión actual.");
        }

        // Invalidar confirmaciones de RFC obsoletas en sesiones abiertas y conservar referencia de cuenta PLD
        // marcada para revalidación obligatoria (sin perder la sesión ni repetir OCR, y sin autorizar retiro).
        await WithdrawalSession.updateMany(
            { clientId, websiteUsernameId, status: "pending" },
            {
                $set: { customerName: newLegalName },
                $unset: { identityConfirmation: 1, pendingNameReview: 1 }
            },
            { session: mongoSession }
        );
        await WithdrawalSession.updateMany(
            { clientId, websiteUsernameId, status: "pending", "pendingPldAccount.clabe": { $exists: true, $ne: null } },
            {
                $set: {
                    "pendingPldAccount.requiresRevalidation": true,
                    "pendingPldAccount.confirmationFingerprint": null,
                    "pendingPldAccount.identityVersion": Number(updatedProfile.identityVersion || currentVersion + 1)
                }
            },
            { session: mongoSession }
        );

        // Marcar como superadas otras propuestas abiertas del mismo usuario para impedir aplicaciones concurrentes.
        await correctionStore.updateMany(
            { clientId, websiteUsernameId, correctionId: { $ne: correctionId }, status: { $in: ["collecting", "pending_review"] } },
            { $set: { status: "superseded", reason: "SUPERSEDED_BY_APPLIED_CORRECTION", resolvedAt: nowDate } },
            { session: mongoSession }
        );

        const nextVersion = Number(updatedProfile.identityVersion || currentVersion + 1);
        const nextFingerprint = computeProfileIdentityFingerprint(updatedProfile, newCurp);
        const nextPayload = {
            ...payload,
            after: {
                customerName: newLegalName,
                nombres: newNombres,
                apellidoPaterno: newPaterno,
                apellidoMaterno: newMaterno,
                fechaNacimiento: newBirthDate,
                fechaNacimientoDisplay: formatIsoDateToDisplay(newBirthDate),
                curp: newCurp,
                rfc: nextFiscal.rfc,
                rfcSource: nextFiscal.rfcSource,
                rfcStatus: nextFiscal.status,
                kycProvider: updatedProfile.kycProvider,
                kycReferenceId: updatedProfile.kycReferenceId
            }
        };
        const encryptedPayload = sealCorrectionPayload(clientId, websiteUsernameId, correctionId, nextPayload, key);

        const resolvedCorrection = await correctionStore.findOneAndUpdate(
            { clientId, correctionId, status: { $in: ["collecting", "pending_review"] } },
            {
                $set: {
                    status: "applied",
                    authorizationType,
                    profileVersionAfter: nextVersion,
                    profileFingerprintAfter: nextFingerprint,
                    rfcChanged: mustRecalculateRfc && (priorRfc !== nextFiscal.rfc || ["sat_provider", "kyc_provider"].includes(priorRfcSource) || priorFiscal.status === "confirmed"),
                    rfcConfirmationRequired: mustRecalculateRfc,
                    previousRfcSource: priorRfcSource,
                    preservedFiscalValidationId,
                    authorizedBy: operatorId || (authorizationType === "trusted_ine_ocr" ? "system_trusted_ine_ocr" : authorizationType === "official_corroborated" ? "system_official_corroborated" : null),
                    authorizedRole: operatorRole || (["official_corroborated", "trusted_ine_ocr"].includes(authorizationType) ? "system" : null),
                    resolutionReason: resolutionReason || (authorizationType === "trusted_ine_ocr" ? "Datos confiables de validacion INE reemplazados con recalculo de RFC." : authorizationType === "official_corroborated" ? "Evidencia oficial INE/RENAPO y evidencia bancaria consistentes." : null),
                    resolvedAt: nowDate,
                    replacementAudit: fullReplacementAudit,
                    encryptedPayload,
                    ...(requestId ? { requestId } : {})
                }
            },
            { new: true, session: mongoSession }
        ).lean();

        if (!resolvedCorrection) {
            throw serviceError(409, "IDENTITY_CORRECTION_ALREADY_RESOLVED", "La propuesta de corrección cambió de estado concurrentemente.");
        }

        await recordCorrectionAudit({
            clientId,
            websiteUsernameId,
            sessionId: currentCorrection.sessionId,
            correctionId,
            action: authorizationType === "merchant_operator" ? "identity_correction_approved" : "identity_correction_auto_applied",
            operator: operatorId || "system_official_corroborated",
            requestId,
            key,
            summary: {
                authorizationType,
                operatorRole: operatorRole || "system",
                changedFields: currentCorrection.changedFields || [],
                profileVersionBefore: currentVersion,
                profileVersionAfter: nextVersion,
                rfcChanged: resolvedCorrection.rfcChanged,
                previousRfcSource: priorRfcSource,
                preservedFiscalValidationId,
                ...(legacyProvenance ? { legacyKycReplaced: true, kycProviderAfter: legacyProvenance.provider,
                    kycReferenceAfter: legacyProvenance.reference } : {}),
                ...(operatorAttributionMode ? { operatorAttributionMode } : {})
            }
        }, mongoSession, deps);

        // Reevaluar titularidad bancaria y elegibilidad DENTRO de la misma transacción para mantener
        // atomicidad estricta entre WithdrawalProfile, IdentityCorrection, AccountVerification y WithdrawalIdentityCheck.
        await reevaluateWithdrawalNames({ clientId, websiteUsernameId, session: mongoSession });

        const freshProfile = await WithdrawalProfile.findOne({ clientId, websiteUsernameId }).select("+curpEncrypted +curpDigest").session(mongoSession).lean();
        const freshAccount = (freshProfile?.accounts || []).find(item => item.clabe === payload.clabe) || null;
        const assessment = freshAccount
            ? await assessAccount(freshProfile, freshAccount, { session: mongoSession })
            : { eligible: false, code: "ACCOUNT_NOT_FOUND", evidence: null };

        let checkStatus = "review";
        let trustedPassEligible = false;
        if (isPldIntegral) {
            if (!pldRow) {
                throw serviceError(409, "PLD_IDENTITY_SESSION_NOT_FOUND", "La sesión de identidad PLD vinculada no existe.");
            }
            const pldIdentityObj = payload.pldIdentity || {
                nombres: newNombres,
                apellidoPaterno: newPaterno,
                apellidoMaterno: newMaterno,
                fechaNacimiento: newBirthDate,
                legalName: newLegalName,
                curp: newCurp,
                expiryYear: Number(proposed.vigencia),
                nationality: "MEXICANA",
                nationalitySource: "validated_ine",
                documentType: "CREDENCIAL PARA VOTAR",
                documentIssuer: "INSTITUTO NACIONAL ELECTORAL",
                address: proposed.domicilio || null
            };
            const pldKeyValue = env?.PLD_EVIDENCE_KEY;
            const pldCurpDigest = pldKeyValue
                ? createHmac("sha256", evidenceKey(pldKeyValue)).update(JSON.stringify([clientId, newCurp])).digest("hex")
                : sealedCurp.curpDigest;
            const pldEncryptedIdentity = pldKeyValue
                ? sealEvidence(Buffer.from(JSON.stringify(pldIdentityObj)), evidenceContext(pldRow, "identity"), evidenceKey(pldKeyValue)).toString("base64")
                : encryptJson(pldIdentityObj, evidenceContext(pldRow, "identity"));
            const pldTransitionFilter = {
                _id: pldRow._id,
                clientId,
                websiteUsernameId,
                status: authorizationType === "official_corroborated" ? "verifying" : "review",
                ...(authorizationType === "official_corroborated" && expectedPldLeaseUntil ? { processingUntil: expectedPldLeaseUntil } : {})
            };
            if (canFinalizePld) {
                checkStatus = "verified";
                const pldUpdated = await (deps.pldSessions || PldIdentitySession).updateOne(
                    pldTransitionFilter,
                    {
                        $set: {
                            status: "verified",
                            providerValidated: true,
                            reason: null,
                            correctionId,
                            correctionStatus: "applied",
                            curpDigest: pldCurpDigest,
                            identity: pldEncryptedIdentity,
                            customerName: newLegalName
                        },
                        $unset: { activeKey: 1, processingUntil: 1 }
                    },
                    { session: mongoSession }
                );
                if (pldUpdated.matchedCount !== 1) {
                    throw serviceError(409, "PLD_SESSION_CONCURRENT_CHANGE", "La sesión de identidad PLD cambió concurrentemente antes de finalizar.");
                }
                await alertSharedPldIdentity(pldRow, pldCurpDigest, mongoSession);
                await (deps.pldCases || PldCase).updateOne(
                    { clientId, websiteUsernameId },
                    { $set: { identitySessionId: pldRow.sessionId, identityVerifiedAt: nowDate } },
                    { session: mongoSession, upsert: true }
                );
                await (deps.auditStore || PldAudit).create([{
                    clientId, websiteUsernameId, sessionId: pldRow.sessionId, action: "identity_verified"
                }], { session: mongoSession });
            } else {
                checkStatus = "review";
                const pldUpdated = await (deps.pldSessions || PldIdentitySession).updateOne(
                    pldTransitionFilter,
                    {
                        $set: {
                            status: "review",
                            providerValidated: false,
                            correctionId,
                            correctionStatus: "applied",
                            reason: pldRow.providerMode === "aws_only" ? "OFFICIAL_IDENTITY_CHECKS_REQUIRED" : "EVIDENCE_INCOMPLETE",
                            curpDigest: pldCurpDigest,
                            identity: pldEncryptedIdentity
                        },
                        $unset: { activeKey: 1, processingUntil: 1 }
                    },
                    { session: mongoSession }
                );
                if (pldUpdated.matchedCount !== 1) {
                    throw serviceError(409, "PLD_SESSION_CONCURRENT_CHANGE", "La sesión de identidad PLD cambió concurrentemente.");
                }
            }
        } else {
            if (!currentCorrection.checkId) {
                throw serviceError(409, "IDENTITY_CHECK_NOT_FOUND", "La propuesta de corrección no tiene una comprobación de identidad vinculada.");
            }
            const existingCheck = await checkStore.findOne({ clientId, websiteUsernameId, checkId: currentCorrection.checkId }).session(mongoSession).lean();
            if (!existingCheck) {
                throw serviceError(409, "IDENTITY_CHECK_NOT_FOUND", "La comprobación de identidad vinculada no existe.");
            }
            const services = Array.isArray(existingCheck.services) ? existingCheck.services : [];
            const completed = Array.isArray(existingCheck.completed) ? existingCheck.completed : [];
            const allDone = services.length > 0 && services.every(id => completed.includes(id));
            const standardServices = SERVICE_IDS.filter(id => riskPolicy?.settings?.withdrawalIdentityServices?.[id] === true);
            const effectiveServices = standardServices.length ? standardServices : services;
            const standardPolicyFingerprint = hash([effectiveServices, effectiveServices.map(id => contracts.policy.services[id])]);

            let checkUpdate;
            trustedPassEligible = trustedOcrFlow && freshAccount &&
                compareNames(freshAccount.beneficiaryName || "", newLegalName).decision === "match";
            if ((assessment.eligible === true || trustedPassEligible) && freshAccount) {
                if (trustedPassEligible && assessment.eligible !== true) {
                    // Tras reemplazar los campos inconsistentes con validacion INE confiable y recalcular RFC,
                    // rehabilitar la cuenta cuyo titular coincide con los datos corregidos para dejar pasar el retiro.
                    await WithdrawalProfile.updateOne(
                        { _id: freshProfile._id, clientId, websiteUsernameId, "accounts.clabe": freshAccount.clabe },
                        {
                            $set: {
                                "accounts.$.canWithdraw": true,
                                "accounts.$.withdrawalBlocked": false,
                                "accounts.$.withdrawalBlockReason": null,
                                "accounts.$.matchRfc": true
                            }
                        },
                        { session: mongoSession }
                    );
                }
                const verificationId = String(assessment.evidence?.verificationId || freshAccount.accountVerificationId || "");
                const targetBankRow = verificationId
                    ? await AccountVerification.findOne({ _id: verificationId, clientId, websiteUsernameId }).session(mongoSession).lean()
                    : null;
                const sessionLike = { clientId, websiteUsernameId, sessionId: existingCheck.sessionId };
                const correctedSubjectFingerprint = computeSubjectFingerprint({
                    session: sessionLike,
                    profile: freshProfile,
                    account: freshAccount,
                    bank: targetBankRow,
                    verificationId,
                    key,
                    storedCurp: newCurp
                });
                const identityCoreFingerprint = computeIdentityCoreFingerprint({
                    clientId,
                    websiteUsernameId,
                    sessionId: existingCheck.sessionId,
                    profile: freshProfile,
                    clabe: freshAccount.clabe,
                    verificationId,
                    bankName: targetBankRow?.verifiedBeneficiaryName || freshAccount.beneficiaryName || "",
                    policyFingerprint: standardPolicyFingerprint,
                    key,
                    storedCurp: newCurp
                });
                checkStatus = allDone ? "verified" : "pending";
                checkUpdate = await checkStore.updateOne(
                    { clientId, websiteUsernameId, checkId: existingCheck.checkId },
                    {
                        $set: {
                            status: checkStatus,
                            nameReviewOnly: false,
                            correctionId,
                            correctionStatus: "applied",
                            clabe: freshAccount.clabe,
                            verificationId,
                            correctedSubjectFingerprint,
                            correctedPolicyFingerprint: standardPolicyFingerprint,
                            identityCoreFingerprint,
                            ...(allDone ? { verifiedAt: nowDate } : {})
                        },
                        $unset: { reason: 1, processingSince: 1 }
                    },
                    { session: mongoSession }
                );
            } else {
                checkStatus = "review";
                checkUpdate = await checkStore.updateOne(
                    { clientId, websiteUsernameId, checkId: existingCheck.checkId },
                    {
                        $set: {
                            status: "review",
                            correctionId,
                            correctionStatus: "applied",
                            reason: "ACCOUNT_CORROBORATION_REQUIRED"
                        },
                        $unset: { processingSince: 1 }
                    },
                    { session: mongoSession }
                );
                await emitPostCorrectionAlert({
                    clientId,
                    websiteUsernameId,
                    sessionId: currentCorrection.sessionId,
                    checkId: existingCheck.checkId,
                    customerName: getKycName(freshProfile) || freshProfile.customerName,
                    reason: "ACCOUNT_CORROBORATION_REQUIRED",
                    message: "La identidad del perfil se actualizó, pero la cuenta bancaria sigue pendiente de corroboración antes de autorizar el retiro."
                }, mongoSession, deps);
            }
            if (checkUpdate.matchedCount !== 1) {
                throw serviceError(409, "IDENTITY_CHECK_CONCURRENT_CHANGE", "La comprobación de identidad cambió de forma concurrente.");
            }
        }

        txResult = {
            correction: resolvedCorrection,
            profile: freshProfile,
            account: freshAccount,
            assessment,
            effectiveEligible: assessment.eligible === true || trustedPassEligible,
            mustRecalculateRfc,
            checkStatus,
            replacementAudit: publicReplacementAudit
        };
    });

    return {
        correction: safeCorrectionSummary(txResult.correction),
        profile: txResult.profile,
        assessment: txResult.assessment,
        accountEligible: txResult.effectiveEligible === true,
        clabe: txResult.effectiveEligible === true ? txResult.account?.clabe || null : null,
        rfcConfirmationRequired: txResult.effectiveEligible === true
            ? txResult.assessment.evidence?.requiresIdentityConfirmation === true
            : txResult.mustRecalculateRfc,
        checkStatus: txResult.checkStatus,
        replacementAudit: txResult.replacementAudit,
        rfcRecalculado: txResult.replacementAudit?.rfcAfter || null
    };
}

/** Lista propuestas de corrección estrictamente acotadas al comercio. */
export async function listIdentityCorrections({ clientId, status = null, websiteUsernameId = null, page = 1, limit = 50 }) {
    if (!clientId) throw serviceError(400, "CLIENT_ID_REQUIRED", "El comercio es requerido.");
    const filter = { clientId };
    if (status) {
        if (!["collecting", "pending_review", "applied", "rejected", "superseded"].includes(status)) {
            throw serviceError(400, "INVALID_CORRECTION_STATUS", "Estado de corrección no permitido.");
        }
        filter.status = status;
    }
    if (websiteUsernameId) filter.websiteUsernameId = String(websiteUsernameId).trim();

    const skip = (page - 1) * limit;
    const [rows, total] = await Promise.all([
        IdentityCorrection.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
        IdentityCorrection.countDocuments(filter)
    ]);
    const totalPages = Math.max(1, Math.ceil(total / limit));
    return {
        items: rows.map(safeCorrectionSummary),
        pagination: { page, limit, total, totalPages, hasNext: page < totalPages, hasPrev: page > 1 }
    };
}

/** Obtiene el detalle autorizado para revisión de Backoffice dentro del mismo comercio. */
export async function getIdentityCorrectionDetail({ clientId, correctionId, env = process.env }) {
    if (!clientId || !correctionId) throw serviceError(400, "INVALID_CORRECTION_LOOKUP", "Comercio y corrección son requeridos.");
    const row = await IdentityCorrection.findOne({ clientId, correctionId }).select("+encryptedPayload").lean();
    if (!row) throw serviceError(404, "IDENTITY_CORRECTION_NOT_FOUND", "No se encontró la propuesta de corrección en este comercio.");

    const key = keyOf(env);
    const payload = openCorrectionPayload(row, key);
    const profile = await WithdrawalProfile.findOne({ clientId, websiteUsernameId: row.websiteUsernameId }).select("+curpEncrypted +curpDigest").lean();
    const currentCurp = profile ? openProfileCurp(profile, key) : "";
    const currentProfileVersion = profile ? Number(profile.identityVersion || 0) : null;
    const currentProfileFingerprint = profile ? computeProfileIdentityFingerprint(profile, currentCurp) : null;

    const maskCurp = value => curpValid(text(value)) ? `${text(value).slice(0, 4)}******${text(value).slice(-4)}` : null;

    return {
        ...safeCorrectionSummary(row),
        currentProfileVersion,
        currentProfileFingerprint,
        staleProfile: Boolean(currentProfileFingerprint && currentProfileFingerprint !== row.profileFingerprintBefore && row.status === "pending_review"),
        reviewData: {
            before: {
                customerName: payload.before?.customerName || null,
                nombres: payload.before?.nombres || null,
                apellidoPaterno: payload.before?.apellidoPaterno || null,
                apellidoMaterno: payload.before?.apellidoMaterno || null,
                fechaNacimiento: payload.before?.fechaNacimiento || null,
                fechaNacimientoDisplay: payload.before?.fechaNacimientoDisplay || null,
                curpMasked: maskCurp(payload.before?.curp),
                rfc: payload.before?.rfc || null,
                rfcSource: payload.before?.rfcSource || null
            },
            proposed: {
                legalName: payload.proposed?.legalName || null,
                nombres: payload.proposed?.nombres || null,
                apellidoPaterno: payload.proposed?.apellidoPaterno || null,
                apellidoMaterno: payload.proposed?.apellidoMaterno || null,
                fechaNacimiento: payload.proposed?.fechaNacimiento || null,
                fechaNacimientoDisplay: payload.proposed?.fechaNacimientoDisplay || null,
                curpMasked: maskCurp(payload.proposed?.curp),
                vigencia: payload.proposed?.vigencia || null,
                calculatedRfc: payload.proposed?.calculatedRfc || null
            },
            ...(payload.after ? {
                after: {
                    customerName: payload.after.customerName || null,
                    fechaNacimiento: payload.after.fechaNacimiento || null,
                    fechaNacimientoDisplay: payload.after.fechaNacimientoDisplay || null,
                    curpMasked: maskCurp(payload.after.curp),
                    rfc: payload.after.rfc || null,
                    rfcSource: payload.after.rfcSource || null
                }
            } : {}),
            bankHolder: payload.bankHolder || null
        }
    };
}

/** Consulta controlada de evidencias asociadas a una corrección dentro del mismo comercio (sin enlaces públicos ni PII masiva). */
export async function getIdentityCorrectionEvidence({ clientId, correctionId, env = process.env, deps = {} }) {
    if (!clientId || !correctionId) throw serviceError(400, "INVALID_CORRECTION_LOOKUP", "Comercio y corrección son requeridos.");
    const row = await (deps.corrections || IdentityCorrection).findOne({ clientId, correctionId }).select("+encryptedPayload").lean();
    if (!row) throw serviceError(404, "IDENTITY_CORRECTION_NOT_FOUND", "No se encontró la propuesta de corrección en este comercio.");

    const key = keyOf(env);
    const payload = openCorrectionPayload(row, key);
    const maskCurp = value => curpValid(text(value)) ? `${text(value).slice(0, 4)}******${text(value).slice(-4)}` : null;

    let linkedPldSession = null;
    let linkedFiles = [];
    if (row.pldIdentitySessionId) {
        const pldRow = await (deps.pldSessions || PldIdentitySession)
            .findOne({ clientId, websiteUsernameId: row.websiteUsernameId, sessionId: row.pldIdentitySessionId })
            .lean();
        if (pldRow) {
            linkedPldSession = {
                sessionId: pldRow.sessionId,
                status: pldRow.status,
                providerMode: pldRow.providerMode || null,
                providerValidated: pldRow.providerValidated === true,
                officialCorroboration: row.evidenceRefs?.officialCorroborationStatus || null,
                createdAt: pldRow.createdAt || null
            };
            linkedFiles = (pldRow.files || [])
                .filter(file => typeof file?.storageId === "string" && file.storageId.trim())
                .map(file => ({
                    storageId: file.storageId,
                    type: file.type || "EVIDENCE",
                    mimeType: file.mimeType || "application/octet-stream",
                    size: file.size || null,
                    authorizedProxyPath: `/api/pld/expedients/${encodeURIComponent(row.websiteUsernameId)}/files/${encodeURIComponent(file.storageId)}`
                }));
        }
    }

    let linkedCheck = null;
    let originalImageArchived = linkedFiles.length > 0;
    let evidenceArchiveNote = linkedFiles.length > 0
        ? "Evidencia visual disponible mediante descarga autenticada por comercio."
        : "No existen archivos de imagen archivados para esta corrección.";
    if (row.checkId) {
        const checkRow = await (deps.checks || WithdrawalIdentityCheck)
            .findOne({ clientId, websiteUsernameId: row.websiteUsernameId, checkId: row.checkId })
            .lean();
        if (checkRow) {
            const checkFiles = Array.isArray(checkRow.files) ? checkRow.files : [];
            if (checkFiles.length > 0 && linkedFiles.length === 0) {
                linkedFiles = checkFiles
                    .filter(file => typeof file?.storageId === "string" && file.storageId.trim())
                    .map(file => ({
                        storageId: file.storageId,
                        type: file.type || "IDENTITY_CHECK_IMAGE",
                        mimeType: file.mimeType || "application/octet-stream",
                        size: file.size || null,
                        authorizedProxyPath: `/api/pld/expedients/${encodeURIComponent(row.websiteUsernameId)}/files/${encodeURIComponent(file.storageId)}`
                    }));
            }
            originalImageArchived = linkedFiles.length > 0;
            evidenceArchiveNote = originalImageArchived
                ? "Evidencia visual disponible mediante descarga autenticada por comercio."
                : "La verificación OCR independiente conserva cifrado únicamente el resultado estructurado y descarta la imagen original tras procesarla; no existe archivo fotográfico disponible para descarga.";
            linkedCheck = {
                checkId: checkRow.checkId,
                sessionId: checkRow.sessionId,
                status: checkRow.status,
                services: Array.isArray(checkRow.services) ? checkRow.services : [],
                completed: Array.isArray(checkRow.completed) ? checkRow.completed : [],
                originalImageArchived,
                updatedAt: checkRow.updatedAt || null
            };
        }
    }

    return {
        correctionId: row.correctionId,
        source: row.source || "withdrawal_identity",
        status: row.status,
        websiteUsernameId: row.websiteUsernameId,
        evidenceRefs: row.evidenceRefs || {},
        officialCorroboratedFields: payload.officialCorroboratedFields || null,
        documentaryControls: {
            ocrFrontReceived: Boolean(row.evidenceRefs?.ine_ocr_front),
            ocrBackValid: row.evidenceRefs?.backEvidenceValid === true,
            frontBackConsistency: row.evidenceRefs?.backConsistency || "unconfirmed",
            officialIneValid: row.evidenceRefs?.officialIneValid ?? null,
            officialCurpValid: row.evidenceRefs?.officialCurpValid ?? null,
            officialCorroborationStatus: row.evidenceRefs?.officialCorroborationStatus || null
        },
        maskedComparison: {
            beforeCurpMasked: maskCurp(payload.before?.curp),
            proposedCurpMasked: maskCurp(payload.proposed?.curp),
            beforeRfc: payload.before?.rfc || null,
            proposedCalculatedRfc: payload.proposed?.calculatedRfc || null
        },
        linkedPldSession,
        linkedFiles,
        linkedCheck,
        originalImageArchived,
        evidenceArchiveNote,
        accessPolicy: "authenticated_tenant_scoped"
    };
}

/** Resuelve (aprobar o rechazar) una propuesta pendiente desde el Backoffice del comercio con rol autorizado. */
export async function resolveIdentityCorrection({
    clientId,
    correctionId,
    decision,
    operatorId,
    operatorRole,
    operatorAttributionMode = null,
    reason,
    expectedProfileVersion,
    expectedProfileFingerprint,
    requestId = null,
    env = process.env,
    deps = {}
}) {
    const cleanDecision = typeof decision === "string" ? decision.trim().toLowerCase() : "";
    const cleanOperator = typeof operatorId === "string" ? operatorId.trim() : "";
    const cleanRole = typeof operatorRole === "string" ? operatorRole.trim().toLowerCase() : "";
    const cleanReason = typeof reason === "string" ? reason.trim() : "";

    if (!["approve", "reject"].includes(cleanDecision)) {
        throw serviceError(400, "INVALID_CORRECTION_DECISION", "La decisión debe ser approve o reject.");
    }
    if (!cleanOperator || cleanOperator.length > 120 || /[\x00-\x1f\x7f]/.test(cleanOperator)) {
        throw serviceError(400, "INVALID_OPERATOR_ID", "operatorId es requerido.");
    }
    if (!AUTHORIZED_OPERATOR_ROLES.has(cleanRole)) {
        throw serviceError(403, "IDENTITY_CORRECTION_ROLE_FORBIDDEN", "El rol indicado no tiene permisos para resolver correcciones de identidad.");
    }
    if (cleanReason.length < 10 || cleanReason.length > 500) {
        throw serviceError(400, "INVALID_CORRECTION_REASON", "Indica un motivo documentado de 10 a 500 caracteres.");
    }
    if (!Number.isInteger(expectedProfileVersion) || expectedProfileVersion < 0 || !/^[a-f0-9]{64}$/i.test(String(expectedProfileFingerprint || ""))) {
        throw serviceError(400, "EXPECTED_PROFILE_LOCK_REQUIRED", "expectedProfileVersion y expectedProfileFingerprint son requeridos.");
    }

    const existing = await IdentityCorrection.findOne({ clientId, correctionId }).lean();
    if (!existing) {
        throw serviceError(404, "IDENTITY_CORRECTION_NOT_FOUND", "No se encontró la propuesta de corrección en este comercio.");
    }
    if (existing.status !== "pending_review") {
        throw serviceError(409, "IDENTITY_CORRECTION_ALREADY_RESOLVED", "La propuesta ya no se encuentra pendiente de revisión.");
    }

    if (cleanDecision === "reject") {
        const key = keyOf(env);
        const profile = await WithdrawalProfile.findOne({ clientId, websiteUsernameId: existing.websiteUsernameId }).select("+curpEncrypted +curpDigest").lean();
        if (!profile) throw serviceError(404, "IDENTITY_PROFILE_NOT_FOUND", "Perfil no encontrado.");
        const currentCurp = openProfileCurp(profile, key);
        const currentVersion = Number(profile.identityVersion || 0);
        const currentFingerprint = computeProfileIdentityFingerprint(profile, currentCurp);
        if (currentVersion !== expectedProfileVersion || currentFingerprint !== expectedProfileFingerprint ||
            currentVersion !== Number(existing.profileVersionBefore) || currentFingerprint !== existing.profileFingerprintBefore) {
            throw serviceError(409, "IDENTITY_PROFILE_CONCURRENT_CHANGE", "El perfil cambió antes de registrar la decisión.");
        }

        const now = new Date();
        const rejected = await IdentityCorrection.findOneAndUpdate(
            { clientId, correctionId, status: "pending_review" },
            {
                $set: {
                    status: "rejected",
                    authorizedBy: cleanOperator,
                    authorizedRole: cleanRole,
                    resolutionReason: cleanReason,
                    resolvedAt: now,
                    ...(requestId ? { requestId } : {})
                }
            },
            { new: true }
        ).lean();
        if (!rejected) {
            throw serviceError(409, "IDENTITY_CORRECTION_ALREADY_RESOLVED", "La propuesta fue resuelta de forma concurrente.");
        }

        if (existing.source === "pld_integral" && existing.pldIdentitySessionId) {
            await PldIdentitySession.updateOne(
                { clientId, websiteUsernameId: existing.websiteUsernameId, sessionId: existing.pldIdentitySessionId },
                { $set: { status: "review", correctionStatus: "rejected", reason: "IDENTITY_CORRECTION_REJECTED" }, $unset: { processingUntil: 1 } }
            );
        } else {
            await WithdrawalIdentityCheck.updateOne(
                { clientId, websiteUsernameId: existing.websiteUsernameId, checkId: existing.checkId },
                { $set: { status: "review", correctionStatus: "rejected", reason: "IDENTITY_CORRECTION_REJECTED" }, $unset: { processingSince: 1 } }
            );
        }
        await recordCorrectionAudit({
            clientId,
            websiteUsernameId: existing.websiteUsernameId,
            sessionId: existing.sessionId,
            correctionId,
            action: "identity_correction_rejected",
            operator: cleanOperator,
            requestId,
            key,
            summary: {
                operatorRole: cleanRole,
                profileVersion: currentVersion,
                ...(operatorAttributionMode ? { operatorAttributionMode } : {})
            }
        }, null, deps);

        return {
            correction: safeCorrectionSummary(rejected),
            accountEligible: false,
            rfcConfirmationRequired: false,
            checkStatus: "review"
        };
    }

    return applyProfileCorrectionAtomic({
        clientId,
        correctionId,
        authorizationType: "merchant_operator",
        operatorId: cleanOperator,
        operatorRole: cleanRole,
        operatorAttributionMode,
        resolutionReason: cleanReason,
        expectedProfileVersion,
        expectedProfileFingerprint,
        requestId,
        env,
        deps
    });
}

/**
 * Unifica el análisis y la resolución de discrepancias de identidad en sesiones PLD integrales
 * (AWS híbrido y Verificamex integral) con el mismo modelo cifrado y reglas atómicas que servicios independientes.
 */
export async function processPldIntegralCorrection({
    row,
    profile,
    identity,
    backEvidenceValid = true,
    backConsistencyResult = "match",
    officialIne = null,
    officialCurp = null,
    officialCitizen = null,
    env = process.env,
    deps = {}
}) {
    if (!row || !profile || profile.webSiteKycStatus !== "verified" || !getKycName(profile)) {
        return { handled: false };
    }
    const key = keyOf(env);
    const storedCurp = openProfileCurp(profile, key);
    const pldCurp = await loadVerifiedPldCurp(row.clientId, row.websiteUsernameId, env, null, deps);

    let bank = null;
    let account = null;
    const owner = { clientId: row.clientId, websiteUsernameId: row.websiteUsernameId };
    if (row.awsWithdrawalSessionId) {
        const wdSession = await WithdrawalSession.findOne({ ...owner, sessionId: row.awsWithdrawalSessionId })
            .select("pendingPldAccount selectedAccount").lean();
        const boundClabe = wdSession?.pendingPldAccount?.clabe || wdSession?.selectedAccount?.clabe || null;
        if (boundClabe) {
            account = (profile.accounts || []).find(item => item.clabe === boundClabe) || null;
            bank = await AccountVerification.findOne({
                ...owner, clabe: boundClabe, status: { $in: ["verified", "review"] }, source: { $ne: DEMO_VALIDATION_SOURCE }
            }).sort({ createdAt: -1, _id: -1 }).lean();
        }
    }
    if (!bank) {
        bank = await AccountVerification.findOne({
            ...owner, status: { $in: ["verified", "review"] }, source: { $ne: DEMO_VALIDATION_SOURCE }
        }).sort({ createdAt: -1, _id: -1 }).lean();
        if (bank && !account) {
            account = (profile.accounts || []).find(item => item.clabe === bank.clabe) || null;
        }
    }

    const inspection = inspectIneFrontObservation({
        nombres: identity.nombres,
        primer_apellido: identity.apellidoPaterno,
        segundo_apellido: identity.apellidoMaterno,
        fecha_nacimiento: identity.fechaNacimiento,
        curp: identity.curp,
        vigencia: identity.expiryYear,
        domicilio: identity.address
    });
    if (!inspection.ok) {
        return { handled: true, outcome: "review", reason: inspection.reason };
    }

    const classification = classifyDocumentDiscrepancy(inspection.observed, profile, bank, storedCurp, pldCurp);
    if (classification.status === "match") {
        return { handled: false };
    }
    if (classification.status === "grave_mismatch") {
        return { handled: true, outcome: "review", reason: "IDENTITY_DATA_MISMATCH" };
    }

    const ineNominalResult = officialIne
        ? { checked: officialIne.checked !== false, valid: officialIne.valid === true }
        : null;
    // Regla estricta: nunca rellenar campos oficiales faltantes con OCR.
    const rawOfficialSource = officialCitizen || officialCurp?.officialCitizen || (
        officialCurp && officialCurp.officialCorroborated !== false
            ? {
                curp: officialCurp.curp || null,
                nombres: officialCurp.nombres || null,
                primerApellido: officialCurp.primerApellido || null,
                segundoApellido: officialCurp.segundoApellido ?? null,
                fechaNacimiento: officialCurp.fechaNacimiento || null
            }
            : null
    );
    const hasCompleteOfficialCitizen = Boolean(
        rawOfficialSource &&
        text(rawOfficialSource.curp) &&
        text(rawOfficialSource.nombres) &&
        text(rawOfficialSource.primerApellido) &&
        text(rawOfficialSource.fechaNacimiento)
    );
    const officialCorroboratedFields = rawOfficialSource ? {
        curp: Boolean(text(rawOfficialSource.curp)),
        nombres: Boolean(text(rawOfficialSource.nombres)),
        primerApellido: Boolean(text(rawOfficialSource.primerApellido)),
        segundoApellido: Boolean(text(rawOfficialSource.segundoApellido)),
        fechaNacimiento: Boolean(text(rawOfficialSource.fechaNacimiento))
    } : { curp: false, nombres: false, primerApellido: false, segundoApellido: false, fechaNacimiento: false };

    const curpRenapoResult = officialCurp
        ? {
            checked: officialCurp.checked !== false,
            valid: officialCurp.valid === true && hasCompleteOfficialCitizen,
            officialCitizen: hasCompleteOfficialCitizen ? {
                curp: text(rawOfficialSource.curp),
                nombres: text(rawOfficialSource.nombres),
                primerApellido: text(rawOfficialSource.primerApellido),
                segundoApellido: text(rawOfficialSource.segundoApellido || ""),
                fechaNacimiento: text(rawOfficialSource.fechaNacimiento)
            } : null
        }
        : null;

    const eligibility = evaluateCorrectionEligibility({
        profile,
        bank,
        observed: inspection.observed,
        classification,
        backEvidenceValid,
        backConsistencyResult,
        ineNominalResult,
        curpRenapoResult,
        requiredServices: [],
        completedServices: []
    });

    const isAwsOnly = row.providerMode === "aws_only";
    const ineExplicitlyRejected = officialIne?.checked === true && officialIne?.valid === false;
    const curpExplicitlyRejected = officialCurp?.checked === true && officialCurp?.valid === false;
    const ineInconclusive = officialIne && officialIne.checked === false;
    const curpInconclusive = officialCurp && officialCurp.checked === false;
    const officialCorroborationStatus = isAwsOnly
        ? "not_executed_aws_only"
        : (ineExplicitlyRejected || curpExplicitlyRejected)
            ? "official_rejected"
            : (ineInconclusive || curpInconclusive)
                ? "inconclusive_official_check"
                : (ineNominalResult?.valid === true && curpRenapoResult?.valid === true && hasCompleteOfficialCitizen)
                    ? "corroborated"
                    : (ineNominalResult?.checked || curpRenapoResult?.checked)
                        ? "incomplete_official_evidence"
                        : "not_executed";
    const effectiveDecision = (eligibility.decision === "auto_apply" && !isAwsOnly && officialCorroborationStatus === "corroborated")
        ? "auto_apply"
        : "pending_review";
    const effectiveReason = (!isAwsOnly && officialCorroborationStatus === "incomplete_official_evidence")
        ? "OFFICIAL_CORROBORATION_INCOMPLETE"
        : (!isAwsOnly && officialCorroborationStatus === "inconclusive_official_check")
            ? "OFFICIAL_CORROBORATION_INCONCLUSIVE"
            : eligibility.reason;

    const evidenceRefs = {
        ine_ocr_front: row.sessionId,
        ine_ocr_back: row.sessionId,
        pld_identity_session: row.sessionId,
        backEvidenceValid: backEvidenceValid === true,
        backConsistency: backConsistencyResult,
        officialRequired: !isAwsOnly,
        officialCorroborationStatus,
        officialCorroboratedFields,
        ...(!isAwsOnly ? {
            officialIneValid: ineNominalResult?.valid === true,
            officialCurpValid: curpRenapoResult?.valid === true
        } : {})
    };

    const proposal = await upsertIdentityCorrectionProposal({
        session: {
            clientId: row.clientId,
            websiteUsernameId: row.websiteUsernameId,
            sessionId: row.awsWithdrawalSessionId || row.sessionId
        },
        profile,
        account,
        bank,
        checkId: "pld:" + row.sessionId,
        source: "pld_integral",
        pldIdentitySessionId: row.sessionId,
        pldIdentity: identity,
        observed: inspection.observed,
        classification,
        storedCurp,
        status: effectiveDecision === "auto_apply" ? "collecting" : "pending_review",
        reason: effectiveReason,
        evidenceRefs,
        officialCitizen: curpRenapoResult?.officialCitizen || null,
        key,
        deps
    });

    if (effectiveDecision === "auto_apply" && proposal?.correctionId) {
        return {
            handled: true,
            outcome: "auto_apply",
            correctionId: proposal.correctionId,
            apply: ({ expectedPldLeaseUntil = row.processingUntil || null } = {}) => applyProfileCorrectionAtomic({
                clientId: row.clientId,
                correctionId: proposal.correctionId,
                authorizationType: "official_corroborated",
                expectedPldLeaseUntil,
                env,
                deps
            })
        };
    }

    return {
        handled: true,
        outcome: "pending_review",
        correctionId: proposal?.correctionId || null,
        reason: officialCorroborationStatus === "incomplete_official_evidence"
            ? "OFFICIAL_CORROBORATION_INCOMPLETE"
            : officialCorroborationStatus === "inconclusive_official_check"
                ? "OFFICIAL_CORROBORATION_INCONCLUSIVE"
                : "IDENTITY_CORRECTION_PENDING_REVIEW",
        officialCorroborationStatus,
        eligibilityReason: effectiveReason
    };
}
