/** Determina la coincidencia del RFC y describe la evidencia disponible para decidir un retiro. */
import { generarRfc, validarFechaNacimiento } from "./rfc.service.js";
import { compareNames } from "../utils/nameComparison.js";

/**
 * Normaliza el valor de entrada antes de utilizarlo.
 */
const clean = value => {
    return String(value ?? "").trim().toUpperCase();
};

/**
 * Obtiene los datos fiscales de identidad conservados en el perfil.
 */
const identityFromProfile = profile => {
    if (profile?.webSiteKycStatus !== "verified" || !profile?.kycReferenceId) {
        return null;
    }
    const fiscal = profile.fiscalIdentity;
    if (!fiscal?.nombres || !fiscal?.apellidoPaterno || !fiscal?.fechaNacimiento) {
        return null;
    }
    return {
        nombres: fiscal.nombres,
        apellidoPaterno: fiscal.apellidoPaterno,
        apellidoMaterno: fiscal.apellidoMaterno || "",
        fechaNacimiento: fiscal.fechaNacimiento
    };
};

/**
 * Comprueba el formato de RFC utilizado por la comparación actual.
 */
const isRfc = value => {
    return /^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/.test(value);
};

/**
 * Comprueba el formato de CURP contemplado por el código existente.
 */
const isCurp = value => {
    return /^[A-ZÑ]{4}\d{6}[HM][A-Z]{5}[A-Z0-9]{2}$/.test(value);
};

// La homoclave calculada es orientativa: el SAT puede asignar una distinta.
// Se coteja la identidad del RFC (10 posiciones), la titularidad bancaria y el KYC.

/**
 * Compara el RFC bancario con la identidad del perfil sin asumir validación ante el SAT.
 */
export const compareBankRfc = (profile, account, verification, trustedProcessorTaxId = null) => {
    const identity = identityFromProfile(profile);
    // Usar únicamente RFC aportado por el proveedor bancario o procesador
    // y RFC explícito recibido del proveedor KYC. Nunca confundir el calculado
    // o confirmado por el cliente con evidencia externa.
    const rawBankTaxId = clean(verification?.taxId);
    const processorTaxId = clean(trustedProcessorTaxId);
    const bankTaxId = isRfc(rawBankTaxId) ? rawBankTaxId : "";
    const trustedProcessorRfc = isRfc(processorTaxId) ? processorTaxId : "";
    const kycProviderRfc = profile?.fiscalIdentity?.rfcSource === "kyc_provider" ? clean(profile.fiscalIdentity?.suppliedRfc) : "";
    const trustedKycRfc = isRfc(kycProviderRfc) ? kycProviderRfc : "";
    const satRfc = profile?.fiscalIdentity?.rfcSource === "sat_provider" && profile.fiscalIdentity.satValidationId && profile.fiscalIdentity.satVerifiedAt ? clean(profile.fiscalIdentity.suppliedRfc) : "";
    const trustedSatRfc = isRfc(satRfc) ? satRfc : "";
    const holder = verification?.verifiedBeneficiaryName;
    if (!identity || !holder) {
        return {
            matchRfc: false,
            reason: "KYC_OR_BANK_EVIDENCE_MISSING",
            identityRequired: false
        };
    }
    const fullName = [identity.nombres, identity.apellidoPaterno, identity.apellidoMaterno].filter(Boolean).join(" ");
    const comparison = compareNames(fullName, holder);
    // Una inicial o un nombre parcial necesita revisión nominal, pero no prueba
    // una contradicción fiscal. Los controladores mantienen ese estado y
    // assessAccount exige una resolución manual con operador y motivo.
    // Continuar aquí permite detectar también un RFC incompatible en REVIEW.
    if (comparison.decision === "no_match") {
        return {
            matchRfc: false,
            reason: "BANK_NAME_MISMATCH",
            identityRequired: false
        };
    }

    // Basta con que UNA fuente externa tenga RFC para evitar preguntar.
    // El RFC calculado jamás se presenta como verificado por el SAT.
    if (!bankTaxId && !trustedProcessorRfc && !trustedKycRfc) {
        if (trustedSatRfc) return { matchRfc: null, reason: "SAT_RFC_VERIFIED_NO_BANK_RFC", identityRequired: false, rfcSource: "sat_provider" };
        const fiscal = profile.fiscalIdentity;
        const previouslyConfirmed = fiscal?.status === "confirmed" && fiscal?.confirmationSource === "customer_self_attestation" && fiscal?.rfcSource === "calculated" && Boolean(fiscal?.confirmedDate);
        return {
            matchRfc: null,
            reason: previouslyConfirmed ? "CALCULATED_RFC_CUSTOMER_CONFIRMED" : "NO_TRUSTED_RFC",
            identityRequired: !previouslyConfirmed,
            rfcSource: previouslyConfirmed ? "customer_confirmed_unverified" : "calculated"
        };
    }
    if (rawBankTaxId && !isRfc(rawBankTaxId) && !isCurp(rawBankTaxId)) {
        return {
            matchRfc: false,
            reason: "BANK_TAX_ID_INVALID",
            identityRequired: false
        };
    }
    try {
        const generated = generarRfc(identity);
        const evidenceRfc = bankTaxId || trustedProcessorRfc || trustedKycRfc;
        const sameIdentity = trustedSatRfc ? evidenceRfc === trustedSatRfc : evidenceRfc.slice(0, 10) === generated.rfcBase;
        // Si KYC aportó un RFC de 13 caracteres como evidencia propia,
        // la coincidencia debe ser completa. El RFC generado localmente
        // no es prueba del sufijo oficial del SAT.
        const externalRfcs = [bankTaxId, trustedProcessorRfc, trustedKycRfc, trustedSatRfc].filter(Boolean);
        const sameProviderRfc = externalRfcs.every(rfc => rfc === externalRfcs[0]);
        const matched = sameIdentity && sameProviderRfc;
        return {
            matchRfc: matched,
            reason: !sameIdentity ? "BANK_RFC_KYC_MISMATCH" : !sameProviderRfc ? "BANK_RFC_KYC_PROVIDER_MISMATCH" : trustedKycRfc && bankTaxId ? "BANK_RFC_KYC_PROVIDER_MATCH" : trustedKycRfc ? "KYC_PROVIDER_RFC_MATCH" : "BANK_RFC_BASE_MATCH",
            identityRequired: false,
            calculatedRfc: generated.rfc,
            rfcSource: bankTaxId ? verification?.source === "payment_processor" ? "payment_processor" : "bank_provider" : trustedProcessorRfc ? "payment_processor" : "kyc_provider"
        };
    } catch {
        return {
            matchRfc: false,
            reason: "KYC_FISCAL_DATA_INVALID",
            identityRequired: false
        };
    }
};

// Compatibilidad heredada de solicitudes de nombre y fecha.
// La confirmación de RFC del retiro utiliza una declaración expresa separada.
// Nunca autoriza una cuenta sin evidencia bancaria independiente.

/**
 * Verifica la confirmación de los datos de identidad usados durante el retiro.
 */
export const confirmKycIdentity = (profile, nameParts, fechaNacimiento, bankHolder) => {
    const identity = identityFromProfile(profile);
    if (!identity || !bankHolder) {
        return false;
    }
    try {
        validarFechaNacimiento(fechaNacimiento);
    } catch {
        return false;
    }
    if (fechaNacimiento !== identity.fechaNacimiento) {
        return false;
    }
    const candidate = [nameParts?.nombres, nameParts?.apellidoPaterno, nameParts?.apellidoMaterno].filter(Boolean).join(" ");
    const expected = [identity.nombres, identity.apellidoPaterno, identity.apellidoMaterno].filter(Boolean).join(" ");
    // Exigir coincidencia exacta normalizada, no un score flexible para segundo factor.
    const compareToKyc = compareNames(candidate, expected);
    const compareToBank = compareNames(candidate, bankHolder);
    return compareToKyc.decision === "match" && compareToKyc.score === 100 && compareToBank.decision === "match" && compareToBank.score === 100;
};

/**
 * Explica el origen del resultado fiscal ya calculado por compareBankRfc.
 * No compara un taxId nulo, no calcula cargos y no declara validación ante el SAT.
 * La evidencia se guarda con la verificación para distinguir una declaración del cliente
 * de una coincidencia con RFC externo. Los registros anteriores no se reescriben.
 */
export const describeRfcEvidence = (profile, comparison, verification = null, trustedProcessorTaxId = null) => {
    const confirmed = comparison.reason === "CALCULATED_RFC_CUSTOMER_CONFIRMED";
    const fiscal = profile?.fiscalIdentity || {};
    const satVerified = fiscal.rfcSource === "sat_provider" && Boolean(fiscal.satValidationId && fiscal.satVerifiedAt);
    return {
        source: comparison.rfcSource || null,
        externalRfcAvailable: satVerified || isRfc(clean(verification?.taxId)) || isRfc(clean(trustedProcessorTaxId)) || fiscal.rfcSource === "kyc_provider" && isRfc(clean(fiscal.suppliedRfc)) || comparison.matchRfc === true || ["BANK_RFC_KYC_MISMATCH", "BANK_RFC_KYC_PROVIDER_MISMATCH"].includes(comparison.reason),
        customerConfirmed: confirmed,
        ...(satVerified ? { satVerified: true, satValidationId: fiscal.satValidationId } : {}),
        confirmationReferenceId: confirmed ? fiscal.confirmationReferenceId || null : null,
        confirmationDate: confirmed ? fiscal.confirmedDate || null : null,
        confirmationTime: confirmed ? fiscal.confirmedTime || null : null
    };
};
