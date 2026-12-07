import { NON_BILLABLE_BANK_ERRORS, bankTimeoutResponse } from "../config/bankValidationDeadline.js";
import { expireBankValidationIfOverdue } from "./bankValidationTimeout.service.js";
import { bankProviderAttribution } from "./clabeValidation.service.js";

import { isHistoricalNonProductionBank } from "../config/realEvidence.js";
import { DEMO_VALIDATION_SOURCE } from "../config/verificationPolicy.js";
import { presentDemoBankValidation } from "./demoBankValidation.service.js";
/** Normaliza datos del depósito, compara evidencias y coordina la aplicación de resultados bancarios. */
import { isProcessorAuthorized } from "../backoffice/processorPermission.service.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import AccountVerification from "../models/AccountVerification.js";
import ProviderBillingAttempt from "../models/ProviderBillingAttempt.js";
import { linkDepositToVerification } from "../services/depositVerificationLink.service.js";
import { compareNames } from "../utils/nameComparison.js";
import { getTrustedDepositEvidence, normalizeTaxId, isValidPersonalTaxId } from "../utils/depositEvidence.js";
import { areTaxIdsCompatible, getKycName, assessAccount } from "../services/accountEligibility.service.js";

/** Reglas y operaciones compartidas de depositVerification. Los controladores conservan el contrato HTTP. */

/**
 * Normaliza el valor recibido para mantener comparaciones consistentes.
    */

/**
 * Busca la cuenta correspondiente dentro del perfil recibido.
    */
export const findAccount = (profile, clabe) => {
    if (!profile || !profile.accounts) {
        return null;
    }
    for (const account of profile.accounts) {
        if (account.clabe === clabe) {
            return account;
        }
    }
    return null;
};

/** Datos del depósito normalizados por el backend del comercio. */
export const getRequestData = (body, customer) => {
    if (!body || !customer) {
        return null;
    }
    const transactionId = String(body.transactionId || "").trim();
    const beneficiaryName = String(body.beneficiaryName || "").trim();
    const clabe = String(body.clabe || "").trim();
    const paymentProcessor = String(body.paymentProcessor || "").trim().toLowerCase();
    const currency = String((body.currency === undefined ? "MXN" : body.currency) || "").trim().toUpperCase();
    const rfc = normalizeTaxId(body.rfc);
    const amount = body.amount;
    if (!transactionId || !beneficiaryName || !/^\d{18}$/.test(clabe) || !paymentProcessor || !/^[a-z0-9_-]{2,64}$/.test(paymentProcessor) || typeof amount !== "number" || !Number.isFinite(amount) || amount < 0.01 || !/^[A-Z]{3}$/.test(currency) || typeof body.confirmedData !== "boolean" || !isValidPersonalTaxId(rfc)) {
        return null;
    }
    return {
        websiteUsernameId: customer.websiteUsernameId,
        customerName: typeof body.customerName === "string" ? body.customerName.trim() : customer.customerName,
        transactionId,
        beneficiaryName,
        clabe,
        paymentProcessor,
        currency,
        amount,
        rfc,
        confirmedData: body.confirmedData,
        email: String(body.email || "").trim() || null
    };
};

/**
 * Nunca confiar en un body distinto al depósito ya persistido. Esta
 * comparación protege monto, procesador, cuenta, identidad y modo de certeza.
    */
export const verifyRegisteredDeposit = (deposit, input) => {
    if (!deposit) {
        return {
            status: 404,
            code: "DEPOSIT_NOT_FOUND",
            message: "Registra primero el depósito con el mismo transactionId."
        };
    }
    // El nombre declarado puede ser un alias. Repetirlo no constituye un match legal;
    // la titularidad se evalúa después contra la identidad KYC del perfil.
    const sameDeclaredName =
        (typeof deposit.customerName === "string" && deposit.customerName.trim() === input.customerName) ||
        compareNames(deposit.customerName, input.customerName).decision === "match";
    const matches = deposit.websiteUsernameId === input.websiteUsernameId &&
        deposit.transactionId === input.transactionId &&
        deposit.paymentProcessor === input.paymentProcessor &&
        deposit.amount === input.amount &&
        deposit.currency === input.currency &&
        deposit.clabe === input.clabe &&
        (deposit.confirmedData === input.confirmedData ||
            deposit.confirmedData == null && input.confirmedData === true && deposit.evidenceTrust === "provider_metadata") &&
        sameDeclaredName &&
        compareNames(deposit.beneficiaryName, input.beneficiaryName).decision === "match" &&
        input.rfc === normalizeTaxId(deposit.rfc) &&
        input.email === (String(deposit.email || "").trim() || null);
    if (!matches) {
        return {
            status: 409,
            code: "DEPOSIT_DATA_CONFLICT",
            message: "Los datos enviados no coinciden con el depósito registrado."
        };
    }
    return null;
};

/**
 * Obtiene la evidencia del procesador disponible para la validación.
    */

export const getProcessorEvidence = async deposit => {
    const allowed = deposit?.confirmedData === true ? await isProcessorAuthorized({
        clientId: deposit.clientId,
        paymentProcessor: deposit.paymentProcessor
    }) : null;
    const evidence = getTrustedDepositEvidence(deposit, allowed);
    if (!evidence) {
        return null;
    }
    return {
        clabe: evidence.clabe,
        beneficiaryName: evidence.holder,
        taxId: evidence.taxId,
        processor: String(deposit.paymentProcessor || "").trim().toLowerCase()
    };
};

/**
 * Incorpora al registro el resultado de la comparación del titular.
    */
export const writeNameDecision = (verification, comparison) => {
    verification.nameMatch = comparison.match;
    verification.nameMatchScore = comparison.score;
    verification.nameMatchReason = comparison.reason;
    verification.nameMatchStatus = comparison.decision;
    verification.nameMatchDetails = {
        matchedTokens: comparison.matchedTokens,
        missingTokens: comparison.missingTokens,
        unexpectedTokens: comparison.unexpectedTokens
    };
    verification.matchAlgorithmVersion = comparison.algorithmVersion;
};

/**
 * Actualiza la cuenta del cliente con la evidencia y el resultado de la verificación.
    */
export const saveVerifiedAccount = (profile, values) => {
    let account = findAccount(profile, values.clabe);
    if (!account) {
        profile.accounts.push({
            beneficiaryName: values.beneficiaryName || null,
            taxId: values.taxId || null,
            matchRfc: values.matchRfc ?? null,
            bankName: values.bankName || null,
            clabe: values.clabe,
            verificationStatus: "verified",
            transactionId: values.transactionId || null,
            paymentProcessor: values.paymentProcessor || null,
            paymentReferenceId: values.paymentReferenceId || null,
            trackingCode: values.trackingCode || null,
            source: values.source || null,
            verificationMethod: values.verificationMethod || null,
            accountVerificationId: values.accountVerificationId || null,
            authorizationReason: values.authorizationReason || null,
            authorizedBy: values.authorizedBy || null,
            authorizedDate: values.authorizedDate || null,
            authorizedTime: values.authorizedTime || null,
            canWithdraw: true,
            verifiedDate: values.verifiedDate,
            verifiedTime: values.verifiedTime
        });
        return;
    }
    if (values.beneficiaryName) {
        account.beneficiaryName = values.beneficiaryName;
    }
    if (values.taxId) {
        account.taxId = values.taxId;
    }
    account.matchRfc = values.matchRfc ?? null;
    if (values.bankName) {
        account.bankName = values.bankName;
    }
    account.verificationStatus = "verified";
    if (values.transactionId) {
        account.transactionId = values.transactionId;
    }
    if (values.paymentProcessor) {
        account.paymentProcessor = values.paymentProcessor;
    }
    if (values.paymentReferenceId) {
        account.paymentReferenceId = values.paymentReferenceId;
    }
    if (values.trackingCode) {
        account.trackingCode = values.trackingCode;
    }
    if (values.source) {
        account.source = values.source;
    }
    account.verificationMethod = values.verificationMethod || account.verificationMethod;
    account.accountVerificationId = values.accountVerificationId || account.accountVerificationId;
    account.authorizationReason = values.authorizationReason || account.authorizationReason;
    account.authorizedBy = values.authorizedBy || account.authorizedBy;
    account.authorizedDate = values.authorizedDate || account.authorizedDate;
    account.authorizedTime = values.authorizedTime || account.authorizedTime;
    account.canWithdraw = true;
    account.verifiedDate = values.verifiedDate;
    account.verifiedTime = values.verifiedTime;
};

/**
 * Lee el identificador del proveedor sin crear otra consulta bancaria.
    */
export const getProviderTrackingCode = payload => {
    return String(payload?.data?.uuid || payload?.data?.trackingCode || payload?.data?.id || payload?.uuid || payload?.trackingCode || payload?.id || "").trim();
};

/** Recupera un intento guardado. Nunca vuelve a enviar la solicitud al proveedor. */
export async function recoverDepositAttempt(verification, transactionId = verification.transactionId) {
    const attempt = await ProviderBillingAttempt.findOne({
        clientId: verification.clientId,
        websiteUsernameId: verification.websiteUsernameId,
        clabe: verification.clabe,
        source: verification.source,
        operationReference: verification.transactionId
    }).sort({
        createdAt: -1
    });
    const evidence = {
        ...bankProviderAttribution(verification),
        accountVerificationId: String(verification._id),
        transactionId,
        verificationTransactionId: verification.transactionId,
        providerBillingAttemptId: attempt?.id || verification.providerBillingAttemptId || null,
        trackingCode: attempt?.trackingCode || verification.trackingCode || null,
        canWithdraw: false,
        reused: true,
        billable: false,
        // El 409 describe la conciliación; este objeto conserva el fallo original sin reenviar.
        providerError: attempt?.errorCode ? {
            provider: attempt.bankProvider || verification.bankProvider || null,
            code: attempt.errorCode,
            message: attempt.errorMessage || null,
            date: attempt.errorDate || null,
            time: attempt.errorTime || null,
            providerHttpStatus: attempt.providerHttpStatus ?? null,
            notSentConfirmed: attempt.providerAttempts?.at(-1)?.notSentConfirmed === true,
            requestId: attempt.requestId || null
        } : null
    };
    // El timeout es terminal para el cliente aunque la conciliación bancaria siga abierta.
    if (NON_BILLABLE_BANK_ERRORS.includes(verification.errorCode)) {
        return { ...evidence, status: "error", errorCode: verification.errorCode, ...bankTimeoutResponse(verification.errorCode),
            retryAllowed: true, reconciliationRequired: verification.reconciliationRequired === true,
            message: verification.errorMessage || "La solicitud bancaria terminó con error técnico. Puedes iniciar otro intento." };
    }
    if (attempt?.trackingCode && !verification.trackingCode) {
        const recovered = await AccountVerification.findOneAndUpdate({
            _id: verification._id,
            status: {
                $in: ["initiating", "error"]
            },
            trackingCode: null
        }, {
            $set: {
                providerBillingAttemptId: attempt.id,
                trackingCode: attempt.trackingCode,
                status: "pending",
                errorCode: null,
                errorMessage: null,
                errorDate: null,
                errorTime: null,
                reconciliationRequired: false
            }
        }, {
            new: true
        });
        if (recovered) {
            return {
                ...evidence,
                status: "pending",
                recovered: true,
                message: "Se recuperó el seguimiento del intento existente. No se envió otra consulta bancaria."
            };
        }
    }
    // Un resultado terminal sigue siendo una lectura del intento original, sin otro cobro.
    if (verification.status === "error" && verification.trackingCode && verification.errorDate && !verification.reconciliationRequired) {
        return {
            ...evidence,
            status: "error",
            errorCode: verification.errorCode || null,
            errorDate: verification.errorDate,
            errorTime: verification.errorTime,
            reconciliationRequired: false,
            message: verification.errorMessage || "La consulta bancaria anterior terminó con error."
        };
    }
    if (attempt?.status === "failed" && !attempt.trackingCode) {
        const error = new Error(attempt.errorMessage || "El proveedor rechazó el inicio. Se conserva el intento anterior.");
        error.status = attempt.errorHttpStatus || 502;
        error.code = attempt.errorCode || "STP_PROVIDER_REJECTED";
        error.verification = {
            ...evidence,
            status: "error",
            providerHttpStatus: attempt.providerHttpStatus || null,
            reconciliationRequired: false,
            errorDate: attempt.errorDate || null,
            errorTime: attempt.errorTime || null
        };
        throw error;
    }
    const error = new Error("La operación existente necesita seguimiento o conciliación. No se envió otra consulta bancaria.");
    error.status = 409;
    error.code = "VALIDATION_RECONCILIATION_REQUIRED";
    error.verification = {
        ...evidence,
        status: verification.status,
        reconciliationRequired: true
    };
    throw error;
}

/**
 * Busca la verificación más reciente de la CLABE dentro del contexto recibido.
    */
export const latestClabeVerification = (clientId, websiteUsernameId, clabe) => {
    return AccountVerification.findOne({
        clientId,
        websiteUsernameId,
        clabe,
        source: { $ne: DEMO_VALIDATION_SOURCE },
    }).sort({
        createdAt: -1,
        _id: -1
    });
};

/** Reutiliza la evidencia del mismo comercio, jugador y CLABE; no realiza consultas bancarias nuevas. */
export async function reuseDepositVerification(clientId, input, deposit, verification, reused) {
    if (!verification || verification.clientId !== clientId || verification.websiteUsernameId !== input.websiteUsernameId || verification.clabe !== input.clabe) {
        const error = new Error("El depósito está asociado a una verificación bancaria diferente.");
        error.status = 409;
        error.code = "VALIDATION_LINK_CONFLICT";
        throw error;
    }
    verification = await expireBankValidationIfOverdue(verification);
    // En un intento manual pendiente el nombre esperado permite enlazar, pero no habilita retiros.
    const awaitingBank = ["pending", "initiating", "error"].includes(verification.status);
    const fromPortal = ["manual", "withdrawal"].includes(verification.source);
    const linkageName = verification.reportedBeneficiaryName || verification.verifiedBeneficiaryName || (awaitingBank && fromPortal ? verification.expectedBeneficiaryName : null);
    if (compareNames(linkageName, input.beneficiaryName).decision !== "match") {
        const error = new Error("La CLABE ya tiene una verificación de otro titular o con identidad no concluyente.");
        error.status = 409;
        error.code = "BANK_HOLDER_CONFLICT";
        throw error;
    }
    if (verification.status === "verified" && (!verification.verifiedBeneficiaryName || compareNames(verification.verifiedBeneficiaryName, input.beneficiaryName).decision !== "match")) {
        const error = new Error("El titular informado no coincide con el titular validado por el banco.");
        error.status = 409;
        error.code = "BANK_HOLDER_CONFLICT";
        throw error;
    }
    if (verification.status === "verified" && verification.source !== "payment_processor" && (!["stp", "verificamex"].includes(verification.bankProvider) || verification.bankEvidenceConfirmed !== true)) {
        const error = new Error("La verificación anterior no tiene evidencia bancaria corroborada. Requiere revisión antes de reutilizarse.");
        error.status = 409;
        error.code = "BANK_EVIDENCE_REQUIRED";
        error.verification = {
            status: "review",
            canWithdraw: false,
            billable: false,
            accountVerificationId: String(verification._id)
        };
        throw error;
    }
    const linked = await linkDepositToVerification(deposit, verification, reused);
    if (!linked) {
        const error = new Error("La transacción ya está vinculada a otra verificación.");
        error.status = 409;
        error.code = "VALIDATION_LINK_CONFLICT";
        throw error;
    }
    if (isHistoricalNonProductionBank(verification)) {
        return { ...presentDemoBankValidation(verification), reused: Boolean(reused) };
    }
    const evidence = {
        ...bankProviderAttribution(verification),
        transactionId: input.transactionId,
        accountVerificationId: String(verification._id),
        verificationTransactionId: verification.transactionId,
        trackingCode: verification.trackingCode || null,
        reused: Boolean(reused),
        billable: false,
        canWithdraw: false
    };
    if (verification.status === "initiating" || verification.status === "error") {
        return recoverDepositAttempt(verification, input.transactionId);
    }
    if (verification.status === "rejected" || verification.status === "review") {
        return {
            ...evidence,
            status: verification.status,
            message: "La cuenta tiene una decisión bancaria previa que requiere revisión."
        };
    }
    if (verification.status === "pending") {
        return {
            ...evidence,
            status: "pending",
            validationStartedAt: verification.createdAt,
            message: "La consulta bancaria anterior sigue en curso. Se conserva su identificador."
        };
    }
    if (verification.status !== "verified") {
        const error = new Error("El estado bancario necesita revisión antes de continuar.");
        error.status = 409;
        error.code = "VALIDATION_RECONCILIATION_REQUIRED";
        error.verification = {
            ...evidence,
            status: verification.status
        };
        throw error;
    }
    const profile = await WithdrawalProfile.findOne({
        clientId,
        websiteUsernameId: input.websiteUsernameId
    });
    const account = findAccount(profile, input.clabe);
    const eligibility = await assessAccount(profile, account);
    const kycName = getKycName(profile);
    const nameMatches = kycName && compareNames(kycName, verification.verifiedBeneficiaryName).decision === "match";
    const rfcCompatible = areTaxIdsCompatible(profile?.fiscalIdentity?.rfc, verification.taxId) && areTaxIdsCompatible(input.rfc, verification.taxId);
    const sameEvidence = String(account?.accountVerificationId || "") === String(verification._id);
    const approved = eligibility.eligible && sameEvidence && nameMatches && rfcCompatible && eligibility.evidence?.requiresIdentityConfirmation !== true;
    return {
        ...evidence,
        status: approved ? "verified" : "review",
        canWithdraw: Boolean(approved),
        eligibilityCode: eligibility.code,
        message: approved ? "La cuenta ya estaba verificada. Se reutilizó su evidencia sin consulta bancaria ni cobro." : "Se encontró evidencia bancaria previa, pero la identidad o elegibilidad requiere revisión."
    };
}
