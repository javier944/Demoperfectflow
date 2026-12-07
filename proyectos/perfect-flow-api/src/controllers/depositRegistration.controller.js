import { normalizeRegistrationEvidence } from "../utils/depositDeviceEvidence.js";
import { recordRegistrationEvidence } from "../services/risk/registrationRisk.service.js";
/** Crea o recupera perfiles y registra cuentas con evidencia bancaria declarada por el comercio. */

import { compareBankRfc, describeRfcEvidence } from "../services/rfcWithdrawalMatch.service.js";
import { isProcessorAuthorized } from "../backoffice/processorPermission.service.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import AccountVerification from "../models/AccountVerification.js";
import { linkDepositToVerification } from "../services/depositVerificationLink.service.js";
import { getDateTimeParts } from "../utils/dateTime.js";
import { compareNames } from "../utils/nameComparison.js";
import { nameDecisionToStatus, statusMessage, DEMO_VALIDATION_SOURCE } from "../config/verificationPolicy.js";
import { areTaxIdsCompatible, getKycName, assessAccount, isAccountReadyForWithdrawal } from "../services/accountEligibility.service.js";
import DepositTransaction from "../models/DepositTransaction.js";
import { ensureWithdrawalProfile } from "../services/withdrawalProfile.service.js";
import { requireProfileContacts, optionalProfileDetails } from "../services/profileContact.service.js";
import { findAccount, getRequestData, verifyRegisteredDeposit, getProcessorEvidence, writeNameDecision, saveVerifiedAccount } from "../services/depositVerification.service.js";
/**
 * Guarda el perfil necesario para continuar con la verificación bancaria.
    */

/**
 * Guarda el perfil necesario para continuar con la verificación bancaria.
    */
export const registerProfile = async (req, res) => {
    try {
        const clientId = req.perfectFlowClientId;
        const {
            websiteUsernameId,
            customerName
        } = req.perfectFlowCustomer;
        const contact = { ...requireProfileContacts(req.body), ...optionalProfileDetails(req.body) };
        const registrationEvidence = normalizeRegistrationEvidence(req.body);
        const existingProfile = await WithdrawalProfile.findOne({
            clientId,
            websiteUsernameId
        });
        const profile = await ensureWithdrawalProfile(clientId, websiteUsernameId, customerName);
        await WithdrawalProfile.updateOne({ clientId, websiteUsernameId }, { $set: contact });
        Object.assign(profile, contact);
        await recordRegistrationEvidence(profile, registrationEvidence);
        // Registrar un perfil no equivale a aprobar el KYC del proveedor.
        if (req.customerProfileCreated === false || req.customerProfileCreated === undefined && existingProfile) {
            const response = {
                message: "El perfil ya se encuentra registrado.",
                profile,
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(200).json(response);
        }
        const response = {
            message: "El perfil fue registrado correctamente.",
            profile,
            success: true,
            code: "OK",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(201).json(response);
    } catch (error) {
        console.error("REGISTER_PROFILE_ERROR", {
            requestId: req.requestId,
            type: error.name
        });
        const response = {
            code: error.code || "PROFILE_REGISTRATION_ERROR",
            message: error.status ? error.message : "No fue posible registrar el perfil.",
            success: false,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(error.status || 500).json(response);
    }
};

/**
 * Reutiliza información bancaria certificada por el comercio.
 * No hace una consulta bancaria externa ni crea un billingEvent.
    */

/**
 * Reutiliza información bancaria certificada por el comercio.
 * No hace una consulta bancaria externa ni crea un billingEvent.
    */

/**
 * Reutiliza información bancaria certificada por el comercio.
 * No hace una consulta bancaria externa ni crea un billingEvent.
    */

/**
 * Reutiliza información bancaria certificada por el comercio.
 * No hace una consulta bancaria externa ni crea un billingEvent.
    */
export const registerVerifiedAccount = async (req, res) => {
    try {
        const clientId = req.perfectFlowClientId;
        const customer = req.perfectFlowCustomer;
        const registered = await DepositTransaction.findOne({
            clientId,
            websiteUsernameId: customer.websiteUsernameId,
            transactionId: String(req.body?.transactionId || "").trim()
        });
        // Compatibilidad con integraciones antiguas que enviaban metadatos
        // originales completos del proveedor en vez de un body plano.
        const legacy = registered?.confirmedData == null && registered?.evidenceTrust === "provider_metadata";
        const requestBody = legacy ? {
            amount: registered.amount,
            currency: registered.currency,
            email: registered.email,
            rfc: registered.rfc,
            ...req.body,
            confirmedData: true
        } : req.body;
        const input = getRequestData(requestBody, customer);
        if (!input) {
            const response = {
                code: "INVALID_ACCOUNT_DATA",
                message: "Envía el body completo del depósito, con confirmedData true.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        if (input.confirmedData !== true) {
            const response = {
                code: "CONFIRMED_DATA_REQUIRED",
                message: "La cuenta verificada requiere confirmedData: true. Para datos inciertos usa /accounts/validation.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(422).json(response);
        }
        if (!legacy && !(await isProcessorAuthorized({
            clientId,
            paymentProcessor: input.paymentProcessor
        }))) {
            const response = {
                code: "CONFIRMED_DATA_NOT_AUTHORIZED",
                message: "El comercio no está habilitado para declarar datos bancarios certeros.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(403).json(response);
        }
        const deposit = registered;
        const conflict = verifyRegisteredDeposit(deposit, input);
        if (conflict) {
            const response = {
                ...conflict,
                success: false,
                code: conflict.code,
                message: conflict.message,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(conflict.status).json(response);
        }
        const evidence = await getProcessorEvidence(deposit);
        if (!evidence || deposit.evidenceTrust === "unverified") {
            const response = {
                code: "PROVIDER_EVIDENCE_MISSING",
                message: "El depósito no dispone de información bancaria declarada y autorizada como certera.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(422).json(response);
        }
        if (evidence.clabe !== input.clabe || evidence.processor !== input.paymentProcessor || compareNames(evidence.beneficiaryName, input.beneficiaryName).decision !== "match") {
            const response = {
                code: "PROVIDER_EVIDENCE_CONFLICT",
                message: "La evidencia guardada no coincide con la solicitud.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(409).json(response);
        }
        const profile = await ensureWithdrawalProfile(clientId, input.websiteUsernameId, input.customerName);
        const kycName = getKycName(profile);

        // Un depósito puede preceder al KYC. Se conserva para que la sesión de
        // retiro lo reevalúe después, sin repetir la operación bancaria.
        if (!kycName) {
            const response = {
                status: "pending_kyc",
                transactionId: input.transactionId,
                websiteUsernameId: input.websiteUsernameId,
                accountVerificationId: null,
                requiredAction: "submit_identity_profile",
                canWithdraw: false,
                billable: false,
                message: "Depósito certificado almacenado. La cuenta se evaluará cuando el KYC esté aprobado.",
                success: true,
                code: "OK",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(202).json(response);
        }
        const existing = await AccountVerification.findOne({
            clientId,
            transactionId: input.transactionId
        });
        if (existing) {
            const same = existing.source !== DEMO_VALIDATION_SOURCE && existing.websiteUsernameId === input.websiteUsernameId && existing.clabe === input.clabe && existing.paymentProcessor === evidence.processor && compareNames(existing.verifiedBeneficiaryName, evidence.beneficiaryName).decision === "match";
            if (!same) {
                const response = {
                    code: "VERIFICATION_IDEMPOTENCY_CONFLICT",
                    message: "La transacción ya tiene otra verificación bancaria.",
                    success: false,
                    requestId: req.requestId,
                    source: "perfect-flow"
                };
                if (res.locals) {
                    res.locals.processResult = response;
                }
                return res.status(409).json(response);
            }
            if (!(await linkDepositToVerification(deposit, existing, false))) {
                const response = {
                    code: "VALIDATION_LINK_CONFLICT",
                    message: "El depósito conserva otra asociación bancaria. Requiere revisión.",
                    success: false,
                    requestId: req.requestId,
                    source: "perfect-flow"
                };
                if (res.locals) {
                    res.locals.processResult = response;
                }
                return res.status(409).json(response);
            }
            // Si falló guardar el perfil después de guardar la evaluación, reparar
            // solamente la cuenta ausente. No reemplazar cuentas ni bloqueos posteriores.
            if (existing.status === "verified" && !findAccount(profile, input.clabe)) {
                const latest = await AccountVerification.find({
                    clientId,
                    websiteUsernameId: input.websiteUsernameId,
                    clabe: input.clabe,
                    source: { $ne: DEMO_VALIDATION_SOURCE }
                }).sort({
                    createdAt: -1,
                    _id: -1
                }).limit(1);
                const fiscal = compareBankRfc(profile, {}, existing);
                if (String(latest[0]?._id) === String(existing._id) && compareNames(kycName, existing.verifiedBeneficiaryName).decision === "match" && fiscal.matchRfc !== false) {
                    saveVerifiedAccount(profile, {
                        ...existing.toObject(),
                        accountVerificationId: String(existing._id),
                        beneficiaryName: existing.verifiedBeneficiaryName,
                        verificationMethod: "payment_processor",
                        verifiedDate: existing.completedDate,
                        verifiedTime: existing.completedTime
                    });
                    await profile.save();
                }
            }
            const account = findAccount(profile, input.clabe);
            const eligible = existing.status === "verified" && account ? await assessAccount(profile, account) : {
                eligible: false
            };
            const response = {
                status: existing.status,
                alreadyVerified: existing.status === "verified",
                alreadyEvaluated: true,
                nameMatch: existing.nameMatch,
                nameMatchStatus: existing.nameMatchStatus,
                nameMatchReason: existing.nameMatchReason,
                nameMatchScore: existing.nameMatchScore,
                canWithdraw: isAccountReadyForWithdrawal(eligible),
                requiresIdentityConfirmation: eligible.evidence?.requiresIdentityConfirmation === true,
                billable: false,
                accountVerificationId: String(existing._id),
                clabe: existing.clabe,
                message: existing.status === "review" ? statusMessage("review") : "La cuenta ya tiene una evaluación registrada.",
                success: true,
                code: existing.status === "review" ? "ACCOUNT_IDENTITY_REVIEW" : "OK",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(200).json(response);
        }
        const comparison = compareNames(kycName, evidence.beneficiaryName);
        let status = nameDecisionToStatus(comparison);
        if (!areTaxIdsCompatible(profile.fiscalIdentity?.rfc, evidence.taxId)) {
            status = "rejected";
        }
        const now = getDateTimeParts();
        const verification = new AccountVerification({
            clientId,
            websiteUsernameId: input.websiteUsernameId,
            transactionId: input.transactionId,
            paymentProcessor: evidence.processor,
            paymentReferenceId: deposit.paymentReferenceId,
            source: "payment_processor",
            clabe: input.clabe,
            expectedBeneficiaryName: kycName,
            reportedBeneficiaryName: evidence.beneficiaryName,
            verifiedBeneficiaryName: evidence.beneficiaryName,
            taxId: evidence.taxId,
            status,
            decisionSource: "automatic",
            errorMessage: status === "verified" ? null : statusMessage(status),
            createdDate: now.date,
            createdTime: now.time,
            completedDate: now.date,
            completedTime: now.time
        });
        writeNameDecision(verification, comparison);
        const fiscalMatch = compareBankRfc(profile, {
            taxId: evidence.taxId
        }, verification);
        verification.matchRfc = fiscalMatch.matchRfc;
        verification.matchRfcReason = fiscalMatch.reason;
        verification.rfcEvidence = describeRfcEvidence(profile, fiscalMatch, verification);
        if (fiscalMatch.matchRfc === false && verification.status !== "rejected") {
            status = "rejected";
            verification.status = "rejected";
            verification.errorMessage = "El RFC bancario no coincide con el KYC.";
        }
        await verification.save();
        if (!(await linkDepositToVerification(deposit, verification, false))) {
            const response = {
                code: "VALIDATION_LINK_CONFLICT",
                accountVerificationId: String(verification._id),
                message: "La evaluación quedó guardada, pero el depósito tiene otro vínculo. No repitas la consulta bancaria.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(409).json(response);
        }
        if (status === "verified") {
            saveVerifiedAccount(profile, {
                transactionId: input.transactionId,
                paymentProcessor: evidence.processor,
                paymentReferenceId: deposit.paymentReferenceId,
                accountVerificationId: String(verification._id),
                source: "payment_processor",
                beneficiaryName: evidence.beneficiaryName,
                taxId: evidence.taxId,
                matchRfc: verification.matchRfc,
                bankName: null,
                clabe: input.clabe,
                verificationMethod: "payment_processor",
                verifiedDate: now.date,
                verifiedTime: now.time
            });
            await profile.save();
        }
        const account = findAccount(profile, input.clabe);
        const eligibility = status === "verified" && account ? await assessAccount(profile, account) : {
            eligible: false
        };
        const response = {
            status,
            nameMatch: comparison.match,
            nameMatchStatus: comparison.decision,
            nameMatchScore: comparison.score,
            nameMatchReason: comparison.reason,
            canWithdraw: isAccountReadyForWithdrawal(eligibility),
            requiresIdentityConfirmation: eligibility.evidence?.requiresIdentityConfirmation === true,
            billable: false,
            accountVerificationId: String(verification._id),
            clabe: verification.clabe,
            message: statusMessage(status),
            success: status === "verified" || status === "review",
            code: status === "review" ? "ACCOUNT_IDENTITY_REVIEW" : status === "verified" ? "OK" : "REQUEST_ERROR",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(status === "verified" ? 201 : status === "review" ? 202 : 422).json(response);
    } catch (error) {
        if (error.status) {
            const response = {
                code: error.code,
                message: error.message,
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(error.status).json(response);
        }
        if (error.code === 11000) {
            const response = {
                code: "VERIFICATION_ALREADY_EXISTS",
                message: "La transacción ya tiene una verificación registrada.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(409).json(response);
        }
        console.error("REGISTER_VERIFIED_ACCOUNT_ERROR", {
            requestId: req.requestId,
            type: error.name
        });
        const response = {
            code: "VERIFIED_ACCOUNT_ERROR",
            message: "No fue posible registrar la cuenta verificada.",
            success: false,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(500).json(response);
    }
};

/**
 * Lee el identificador del proveedor sin crear otra consulta bancaria.
    */

/**
 * Inicia la validación de la cuenta o reutiliza la operación que corresponde a su referencia.
    */
