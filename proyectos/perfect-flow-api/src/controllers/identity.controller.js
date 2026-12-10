/** Recibe la identidad fiscal y el resultado KYC del comercio y determina el estado disponible para las consultas. */

import { randomUUID, createHash } from "node:crypto";
import { inTransaction } from "../utils/mongoTransaction.js";
import { prepareRiskLock, acquireRiskLock } from "../services/risk/withdrawalRisk.service.js";
import { compareNames } from "../utils/nameComparison.js";
import { buildSharedClabesReport } from "../services/sharedClabes.service.js";
import BillingEvent from "../models/BillingEvent.js";
import { recordBillingEvent } from "../services/billingEvents.service.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import { getDateTimeParts } from "../utils/dateTime.js";
import { generarRfc } from "../services/rfc.service.js";
import { normalizeTaxId, isValidPersonalTaxId } from "../utils/depositEvidence.js";
import { isNonProductionEvidenceSource, isNonProductionKycReference } from "../config/realEvidence.js";

// Campos normalizados de cualquier proveedor de identidad autorizado.

/**
 * Selecciona los datos de identidad del cuerpo de la solicitud.
    */
import { fields } from "../services/identity.service.js";
import { requireProfileContacts, optionalProfileDetails } from "../services/profileContact.service.js";
import { normalizeRegistrationEvidence } from "../utils/depositDeviceEvidence.js";
import { recordRegistrationEvidence } from "../services/risk/registrationRisk.service.js";
import { assertCommercialCapabilityEnabled } from "../services/merchantProductPolicy.service.js";
// Repetir una solicitud con la MISMA clave devuelve el resultado sin volver a cobrar.
// Sin clave continúa el comportamiento anterior por compatibilidad.

/**
 * Calcula el RFC con los datos recibidos y conserva la regla de idempotencia del endpoint.
    */
export const calculateRfc = async (req, res) => {
    try {
        await assertCommercialCapabilityEnabled(req.perfectFlowClientId, { serviceId: "rfc_calculation" });
        const fiscal = fields(req.body);
        const result = generarRfc(fiscal);
        const clientId = req.perfectFlowClientId;
        const websiteUsernameId = req.perfectFlowCustomer?.websiteUsernameId;
        if (!clientId || !websiteUsernameId) {
            const response = {
                code: "RFC_CUSTOMER_CONTEXT_MISSING",
                message: "No se pudo identificar al cliente o jugador.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        const key = String(req.get("Idempotency-Key") || "").trim();
        if (key && !/^[A-Za-z0-9:_-]{8,128}$/.test(key)) {
            const response = {
                code: "INVALID_IDEMPOTENCY_KEY",
                message: "Idempotency-Key debe tener de 8 a 128 caracteres seguros.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        const hash = createHash("sha256").update(JSON.stringify({
            clientId,
            websiteUsernameId,
            nombres: String(fiscal.nombres || "").trim().toUpperCase(),
            apellidoPaterno: String(fiscal.apellidoPaterno || "").trim().toUpperCase(),
            apellidoMaterno: String(fiscal.apellidoMaterno || "").trim().toUpperCase(),
            fechaNacimiento: fiscal.fechaNacimiento
        })).digest("hex");
        const referenceId = key ? `rfc:${websiteUsernameId}:${key}` : `rfc:${websiteUsernameId}:${randomUUID()}`;
        const now = getDateTimeParts();
        const filter = {
            clientId,
            eventType: "rfc_calculation",
            referenceId
        };
        const billingEvent = await BillingEvent.findOneAndUpdate(filter, {
            $setOnInsert: {
                ...filter,
                websiteUsernameId,
                referenceType: "rfc_calculation",
                quantity: 1,
                requestHash: hash,
                status: "billable",
                date: now.date,
                time: now.time,
                createdDate: now.date,
                createdTime: now.time
            }
        }, {
            new: true,
            upsert: true,
            includeResultMetadata: true
        });
        const registered = Boolean(billingEvent.lastErrorObject?.updatedExisting);
        if (registered && billingEvent.value.requestHash !== hash) {
            const response = {
                code: "RFC_IDEMPOTENCY_CONFLICT",
                message: "La misma Idempotency-Key se utilizó con datos distintos.",
                billing: {
                    billable: false
                },
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(409).json(response);
        }
        const response = {
            data: result,
            simulated: false,
            satVerified: false,
            billing: {
                billable: !registered,
                billableAgain: false,
                alreadyRegistered: registered,
                eventType: "rfc_calculation",
                referenceId,
                quantity: 1
            },
            message: registered ? "Cálculo RFC previamente registrado." : "RFC calculado correctamente.",
            success: true,
            code: "OK",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
    } catch (error) {
        if (error.status === 403 && ["SERVICE_NOT_CONTRACTED", "SERVICE_DISABLED"].includes(error.code)) {
            const response = {
                code: error.code,
                message: error.message,
                billing: { billable: false },
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = response;
            return res.status(403).json(response);
        }
        if (error.status === 400 && error.code === "RFC_INVALID_DATA") {
            const response = {
                code: "RFC_INVALID_DATA",
                message: error.message,
                billing: {
                    billable: false
                },
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        if (error.code === 11000) {
            const response = {
                code: "RFC_ALREADY_REGISTERED",
                message: "La operación se está procesando. Reintenta con la misma clave.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(409).json(response);
        }
        console.error("RFC_CALCULATION_ERROR", {
            requestId: req.requestId,
            type: error.name
        });
        const response = {
            code: "RFC_BILLING_REGISTRATION_ERROR",
            message: "No fue posible confirmar el evento de cálculo RFC.",
            billing: {
                billable: false
            },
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
 * Guarda la identidad fiscal recibida y registra los eventos que exige el flujo actual.
    */

/**
 * Guarda la identidad fiscal recibida y registra los eventos que exige el flujo actual.
    */
export const saveFiscalIdentity = async (req, res) => {
    try {
        const receivedProvider = req.body?.kycProvider;
        const { websiteUsernameId, customerName } = req.perfectFlowCustomer;
        if (isNonProductionEvidenceSource(receivedProvider) || isNonProductionKycReference(req.body?.kycReferenceId)) {
            const response = {
                success: false,
                code: "DEMO_KYC_DISABLED",
                message: "Perfect Flow sólo acepta evidencia real de identidad; los registros de prueba no se admiten.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = response;
            return res.status(403).json(response);
        }
        const fiscal = fields(req.body);
        const result = generarRfc(fiscal);
        const legalName = [fiscal.nombres, fiscal.apellidoPaterno, fiscal.apellidoMaterno].filter(Boolean).join(" ");
        const nameComparison = compareNames(customerName, legalName);
        const identityCalculation = {
            calculatedRfc: result.rfc,
            satVerified: false,
            nameComparison
        };
        const suppliedRfc = normalizeTaxId(req.body?.rfc);
        if (!isValidPersonalTaxId(suppliedRfc)) {
            const response = {
                code: "INVALID_RFC",
                message: "rfc debe tener 13 caracteres válidos o ser null.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        // La homoclave calculada no reemplaza a la oficial. Comparar solo
        // nombre/fecha (primeros 10 caracteres) permite aceptar RFC oficiales.
        if (suppliedRfc && suppliedRfc.slice(0, 10) !== result.rfc.slice(0, 10)) {
            const response = {
                code: "KYC_RFC_CONFLICT",
                ...identityCalculation,
                message: "El RFC informado no corresponde con el nombre y fecha de nacimiento del KYC.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(422).json(response);
        }
        const {
            webSiteKycStatus,
            kycProvider,
            kycReferenceId
        } = req.body;

        // La aprobación procede exclusivamente del backend del website autenticado.
        // Esta ruta no consulta Sumsub ni valida el RFC ante el SAT.
        if (webSiteKycStatus !== "verified") {
            const response = {
                message: "Se requiere webSiteKycStatus: verified.",
                success: false,
                code: "REQUEST_ERROR",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        if (typeof kycProvider !== "string" || !kycProvider.trim()) {
            const response = {
                message: "kycProvider es requerido.",
                success: false,
                code: "REQUEST_ERROR",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        if (typeof kycReferenceId !== "string" || !kycReferenceId.trim()) {
            const response = {
                message: "kycReferenceId es requerido.",
                success: false,
                code: "REQUEST_ERROR",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        // El nombre inicial es declarado; el KYC verificado establece el nombre legal.
        // La comparación se publica como diagnóstico y no bloquea este reemplazo.
        const clientId = req.perfectFlowClientId;
        const provider = kycProvider.trim();
        const providerReference = kycReferenceId.trim();
        const contact = { ...requireProfileContacts(req.body), ...optionalProfileDetails(req.body) };
        const registrationEvidence = normalizeRegistrationEvidence(req.body, { required: false });
        const now = getDateTimeParts();
        await prepareRiskLock(clientId, websiteUsernameId);
        const persisted = await inTransaction(async session => {
            // Serializar con los demás cambios de este usuario antes de leer su identidad.
            await acquireRiskLock(clientId, websiteUsernameId, session);
            const existing = await WithdrawalProfile.findOne({ clientId, websiteUsernameId }).select("+registrationIp").session(session);
            if (!existing?.registrationIp && !registrationEvidence.registrationIp) {
                const missingIpError = new Error("Debes enviar registrationIp con una dirección IPv4 o IPv6 válida.");
                missingIpError.status = 400;
                missingIpError.code = "REGISTRATION_IP_REQUIRED";
                throw missingIpError;
            }
            const alreadyVerified = existing?.webSiteKycStatus === "verified";
            const previous = existing?.fiscalIdentity;
            if (alreadyVerified) {
                const oldName = [previous?.nombres, previous?.apellidoPaterno, previous?.apellidoMaterno].filter(Boolean).join(" ");
                const referenceChanged = existing.kycReferenceId !== providerReference || existing.kycProvider !== provider;
                const identityChanged = compareNames(oldName, legalName).decision !== "match" ||
                    previous?.fechaNacimiento !== fiscal.fechaNacimiento ||
                    Boolean(suppliedRfc && previous?.suppliedRfc && previous.suppliedRfc !== suppliedRfc);
                if (referenceChanged || identityChanged) return { conflict: true };
            }
            const changes = alreadyVerified ? { customerName: legalName, ...contact } : {
                customerName: legalName,
                ...contact,
                webSiteKycStatus: "verified",
                kycProvider: provider,
                kycReferenceId: providerReference,
                kycVerifiedDate: now.date,
                kycVerifiedTime: now.time,
                fiscalIdentity: {
                    ...fiscal,
                    rfc: suppliedRfc || result.rfc,
                    suppliedRfc: suppliedRfc || null,
                    rfcSource: suppliedRfc ? "kyc_provider" : "calculated",
                    status: "generated",
                    createdDate: previous?.createdDate || now.date,
                    createdTime: previous?.createdTime || now.time,
                    updatedDate: now.date,
                    updatedTime: now.time,
                    confirmedDate: previous?.confirmedDate || null,
                    confirmedTime: previous?.confirmedTime || null
                }
            };
            const profile = await WithdrawalProfile.findOneAndUpdate(
                { clientId, websiteUsernameId }, { $set: changes },
                { new: true, upsert: !alreadyVerified, runValidators: true, session }
            );
            return { profile, alreadyVerified };
        });
        if (persisted.conflict) {
            const response = {
                code: "KYC_IMMUTABLE_IDENTITY",
                message: "El KYC ya aprobado tiene otra referencia o identidad. Requiere un proceso interno de correcci?n.",
                ...identityCalculation,
                success: false, requestId: req.requestId, source: "perfect-flow"
            };
            if (res.locals) res.locals.processResult = response;
            return res.status(409).json(response);
        }
        const { profile, alreadyVerified } = persisted;
        await recordRegistrationEvidence(profile, registrationEvidence);
        // Perfect Flow recibe KYC externo. El servicio propio cobrado es el cálculo RFC.
        // La clave permanece estable: volver a recibir el mismo perfil no duplica el cargo.
        const referenceId = `rfc-profile:${websiteUsernameId}`;
        const billingEvent = await recordBillingEvent({
            clientId,
            websiteUsernameId,
            eventType: "rfc_calculation",
            referenceType: "fiscal_profile",
            referenceId,
            billingKey: referenceId,
            createdDate: now.date,
            createdTime: now.time
        });
        if (alreadyVerified) {
            const response = {
                status: "verified",
                alreadyVerified: true,
                customerName: profile.customerName,
                ...identityCalculation,
                message: "La cuenta KYC ya está verificada.",
                websiteUsernameId,
                fiscalIdentity: profile.fiscalIdentity,
                satVerified: false,
                billing: {
                    eventType: billingEvent.eventType,
                    referenceId,
                    alreadyRegistered: true,
                    billableAgain: false
                },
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
            success: true,
            status: "verified",
            alreadyVerified: false,
            customerName: profile.customerName,
            ...identityCalculation,
            message: "Identidad del proveedor recibida y RFC procesado correctamente.",
            websiteUsernameId,
            fiscalIdentity: profile.fiscalIdentity,
            satVerified: false,
            billing: {
                eventType: billingEvent.eventType,
                referenceId: billingEvent.referenceId,
                billableAgain: false
            },
            code: "OK",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
    } catch (error) {
        if (error.status === 400 && ["RFC_INVALID_DATA", "PROFILE_CONTACT_REQUIRED", "PROFILE_DATA_INVALID", "INVALID_CLIENT_IP", "REGISTRATION_IP_REQUIRED"].includes(error.code)) {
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
            return res.status(400).json(response);
        }
        console.error("SAVE_KYC_IDENTITY_ERROR", {
            requestId: req.requestId,
            type: error.name
        });
        const response = {
            code: error.code === "TRANSACTIONS_REQUIRED" ? error.code : "KYC_SAVE_ERROR",
            message: error.code === "TRANSACTIONS_REQUIRED" ? "No podemos guardar tu identidad en este momento. Inténtalo de nuevo más tarde." : "No fue posible confirmar los datos KYC.",
            success: false,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(error.code === "TRANSACTIONS_REQUIRED" ? 503 : 500).json(response);
    }
};

// Reporte de riesgo del tenant: paginado y reservado a backoffice.
// Una CLABE compartida NO significa que esté habilitada para retiros.

/**
 * Consulta las CLABEs compartidas sin autorizar cuentas ni transferencias.
    */

// Reporte de riesgo del tenant: paginado y reservado a backoffice.
// Una CLABE compartida NO significa que esté habilitada para retiros.

/**
 * Consulta las CLABEs compartidas sin autorizar cuentas ni transferencias.
    */
export const getSharedDepositClabes = async (req, res) => {
    try {
        const page = Number(req.query.page ?? 1);
        const limit = Number(req.query.limit ?? 50);
        if (!Number.isInteger(page) || page < 1 || page > 10000 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
            const response = {
                code: "INVALID_PAGINATION",
                message: "page debe ser 1..10000 y limit 1..100.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        const report = await buildSharedClabesReport(req.perfectFlowClientId, {
            page,
            limit
        });
        const response = {
            ...report,
            success: true,
            code: "OK",
            message: "Solicitud procesada correctamente.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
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
        console.error("SHARED_CLABES_REPORT_ERROR", {
            requestId: req.requestId,
            type: error.name
        });
        const response = {
            message: "No fue posible crear el reporte.",
            success: false,
            code: "REQUEST_ERROR",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(500).json(response);
    }
};
