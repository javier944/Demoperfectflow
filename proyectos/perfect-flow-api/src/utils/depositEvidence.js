/**
 * Evidencia bancaria asociada con depósitos.
 *
 * Un nombre y una CLABE enviados por el comercio son información útil, pero
 * no son por sí mismos una verificación bancaria. Perfect Flow distingue:
 *
 * 1. provider_metadata: evidencia histórica extraída del evento del procesador.
 * 2. merchant_attested: datos declarados por una integración habilitada.
 * 3. unverified: depósito registrado sin certeza de titularidad.
 *
 * La aprobación final de una cuenta sigue dependiendo del KYC, del titular,
 * del RFC cuando existe y de las demás reglas de retiro.
 */

import { compareNames } from "./nameComparison.js";
import { extractDepositAccount } from "./paymentData.js";

/**
 * Normaliza el texto recibido con las reglas del módulo.
 */
const cleanText = value => {
    return typeof value === "string" ? value.trim() : "";
};

/**
 * Comprueba el formato de la CLABE recibida.
 */
const isClabe = value => {
    return /^\d{18}$/.test(cleanText(value));
};

/** Devolver null cuando el identificador fiscal no fue proporcionado. */
export const normalizeTaxId = value => {
    if (value === null || value === undefined || value === "") {
        return null;
    }
    return cleanText(value).toUpperCase().replace(/\s+/g, "");
};

/** Forma básica de un RFC de persona física, sin afirmar validación oficial. */
export const isValidPersonalTaxId = value => {
    return value === null || /^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/.test(value);
};

/**
 * Comprueba la autorización configurada por Perfect Flow para que un comercio
 * certifique que el titular fue confirmado por su procesador.
 *
 * El propio request nunca puede autorizar al comercio. El sandbox solo puede
 * habilitarse fuera de producción y está desactivado por defecto.
 */
// La autorización se resuelve por la API de Enterprise en ProcessorAuthorization.
// Este helper heredado no puede conceder permisos por configuración del proceso.
export const mayAttestMerchantDeposit = () => {
    return false;
};

/**
 * Compatibilidad con depósitos guardados antes de introducir confirmedData.
 * Solo interpretamos campos originales conocidos del procesador.
 */
const readHistoricalProviderEvidence = deposit => {
    const processor = cleanText(deposit?.paymentProcessor).toLowerCase();
    if (processor === "conekta") {
        const method = deposit?.paymentData?.data?.object?.payment_method;
        if (method?.type === "spei") {
            return {
                clabe: cleanText(method.issuing_account_number),
                holder: cleanText(method.issuing_account_holder_name),
                taxId: normalizeTaxId(method.issuing_account_tax_id),
                provenance: "provider_metadata"
            };
        }
    }
    if (processor === "belvo") {
        const method = deposit?.paymentData?.paymentMethod;
        if (method?.type === "bank_account") {
            return {
                clabe: cleanText(method.details?.accountNumber),
                holder: cleanText(method.details?.accountHolderName),
                taxId: null,
                provenance: "provider_metadata"
            };
        }
    }
    return null;
};

/**
 * Devuelve evidencia reutilizable solo si se verificó su procedencia y no
 * contradice los datos persistidos del mismo depósito.
 */
export const getTrustedDepositEvidence = (deposit, authorizedOverride = null) => {
    if (!deposit || deposit.confirmedData === false) {
        return null;
    }
    const authorizedMerchant = deposit.confirmedData === true && deposit.evidenceTrust === "merchant_attested" && (authorizedOverride === null ? mayAttestMerchantDeposit(deposit.paymentProcessor, process.env, deposit.clientId) : authorizedOverride);
    let evidence = null;
    if (authorizedMerchant) {
        evidence = {
            clabe: cleanText(deposit.clabe),
            holder: cleanText(deposit.beneficiaryName),
            taxId: normalizeTaxId(deposit.rfc),
            provenance: "merchant_attested"
        };
    } else if (deposit.confirmedData == null) {
        evidence = readHistoricalProviderEvidence(deposit);
    }
    if (!evidence || !isClabe(evidence.clabe) || !evidence.holder) {
        return null;
    }
    const account = extractDepositAccount(deposit);
    if (account.conflict || account.clabe !== evidence.clabe) {
        return null;
    }
    const savedHolder = cleanText(deposit.beneficiaryName);
    if (savedHolder && compareNames(savedHolder, evidence.holder).decision !== "match") {
        return null;
    }
    return evidence;
};

/**
 * Clasificación del depósito al registrarlo.
 *
 * Un depósito no confirmado puede guardarse y conciliarse, pero jamás debe
 * habilitar por sí mismo una cuenta bancaria para retiros.
 */
export const classifyDepositEvidence = ({
    processor,
    paymentData,
    clabe,
    beneficiaryName,
    confirmedData,
    clientId
}, environment = process.env, authorizedOverride = null) => {
    if (confirmedData === false) {
        return "unverified";
    }
    if (confirmedData === true) {
        const permitted = authorizedOverride === null ? mayAttestMerchantDeposit(processor, environment, clientId) : authorizedOverride;
        return permitted && isClabe(clabe) && Boolean(cleanText(beneficiaryName)) ? "merchant_attested" : "unverified";
    }
    const historical = readHistoricalProviderEvidence({
        paymentProcessor: processor,
        paymentData
    });
    const consistentHistoricalEvidence = historical && isClabe(historical.clabe) && historical.holder && historical.clabe === clabe && compareNames(historical.holder, beneficiaryName).decision === "match";
    return consistentHistoricalEvidence ? "provider_metadata" : "unverified";
};
