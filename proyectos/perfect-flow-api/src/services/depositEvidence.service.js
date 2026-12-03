import { normalizeDepositDeviceEvidence } from "../utils/depositDeviceEvidence.js";
import { compareNames } from "../utils/nameComparison.js";
import { isProcessorAuthorized } from "../backoffice/processorPermission.service.js";
import { redactPaymentData } from "../utils/paymentData.js";
import { classifyDepositEvidence, normalizeTaxId, isValidPersonalTaxId } from "../utils/depositEvidence.js";

/**
 * Convierte el valor a texto con la normalización utilizada por el módulo.
  */

/**
 * Extrae los datos bancarios disponibles del depósito.
  */
const getBankData = (processor, paymentData) => {
    if (processor === "conekta" && paymentData?.data?.object?.payment_method?.type === "spei") {
        const method = paymentData.data.object.payment_method;
        return {
            clabe: String(method.issuing_account_number ?? "").trim(),
            beneficiaryName: String(method.issuing_account_holder_name ?? "").trim(),
            taxId: String(method.issuing_account_tax_id ?? "").trim() || null
        };
    }
    if (processor === "belvo" && paymentData?.paymentMethod?.type === "bank_account") {
        return {
            clabe: String(paymentData.paymentMethod.details?.accountNumber ?? "").trim(),
            beneficiaryName: String(paymentData.paymentMethod.details?.accountHolderName ?? "").trim(),
            taxId: null
        };
    }
    return null;
};

/** Normaliza la entrada del comercio y comprueba permisos, formato y coincidencia con los datos del procesador.
 * @param {string} clientId Comercio autenticado.
 * @param {object} customer Perfil identificado por el middleware.
 * @param {object} body Datos del depósito. El resultado incluye la evidencia aceptada y su nivel de confianza.
  */
export async function prepareDepositEvidence(clientId, customer, body) {
    const { websiteUsernameId } = customer;
    // La evidencia original conserva el nombre declarado, aunque el KYC se actualice después.
    const customerName = typeof body?.customerName === "string" ? body.customerName.trim() : customer.customerName;
    const transactionId = String(body?.transactionId ?? "").trim();
    const paymentProcessor = String(body?.paymentProcessor ?? "").trim().toLowerCase();
    const paymentReferenceId = String(body?.paymentReferenceId ?? "").trim() || null;
    const amount = body?.amount;
    const currency = String((body?.currency === undefined ? "MXN" : body.currency) ?? "").trim().toUpperCase();
    const paymentData = redactPaymentData(body?.paymentData ?? null);
    const confirmedData = body?.confirmedData;
    // Los datos históricos con metadatos pueden seguir entrando sin el nuevo
    // campo; en el contrato plano, true o false es obligatorio.
    if (typeof confirmedData !== "boolean" && !(confirmedData === undefined && paymentData !== null)) {
        const error = new Error("confirmedData debe ser un booleano true o false.");
        error.status = 400;
        error.code = "CONFIRMED_DATA_REQUIRED";
        throw error;
    }
    const authorized = confirmedData === true && (await isProcessorAuthorized({
        clientId,
        paymentProcessor
    }));
    if (confirmedData === true && !authorized) {
        const error = new Error("Este comercio o procesador no está habilitado para declarar datos bancarios certeros.");
        error.status = 403;
        error.code = "CONFIRMED_DATA_NOT_AUTHORIZED";
        throw error;
    }
    const bank = getBankData(paymentProcessor, paymentData);
    const clabe = String(body?.clabe ?? "").trim() || bank?.clabe || null;
    const beneficiaryName = String(body?.beneficiaryName ?? "").trim() || bank?.beneficiaryName || null;
    const email = String(body?.email ?? "").trim() || null;
    const rfc = normalizeTaxId(body?.rfc);
    const evidenceTrust = classifyDepositEvidence({
        processor: paymentProcessor,
        paymentData,
        clabe,
        beneficiaryName,
        confirmedData,
        clientId
    }, process.env, authorized);
    if (!transactionId || !paymentProcessor || typeof amount !== "number" || !Number.isFinite(amount) || amount < 0.01 || !/^[A-Z]{3}$/.test(currency)) {
        const error = new Error("Se requiere transactionId, procesador y monto numérico de al menos 0.01.");
        error.status = 400;
        error.code = "INVALID_DEPOSIT";
        throw error;
    }
    if (email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)) {
        const error = new Error("email debe ser válido o null.");
        error.status = 400;
        error.code = "INVALID_EMAIL";
        throw error;
    }
    if (!isValidPersonalTaxId(rfc)) {
        const error = new Error("rfc debe ser válido (13 caracteres) o null.");
        error.status = 400;
        error.code = "INVALID_RFC";
        throw error;
    }
    if (paymentProcessor && !/^[a-z0-9_-]{2,64}$/.test(paymentProcessor)) {
        const error = new Error("paymentProcessor contiene caracteres no permitidos.");
        error.status = 400;
        error.code = "INVALID_PAYMENT_PROCESSOR";
        throw error;
    }
    if (clabe && !/^\d{18}$/.test(clabe)) {
        const error = new Error("La CLABE debe contener exactamente 18 números.");
        error.status = 400;
        error.code = "INVALID_CLABE";
        throw error;
    }
    if (JSON.stringify(paymentData ?? {}).length > 30000) {
        const error = new Error("paymentData excede el tamaño permitido.");
        error.status = 413;
        error.code = "PAYMENT_DATA_TOO_LARGE";
        throw error;
    }

    // Detectar contradicciones del body respecto a los datos del proveedor.
    if (bank && (bank.clabe && clabe !== bank.clabe || bank.beneficiaryName && compareNames(beneficiaryName, bank.beneficiaryName).decision !== "match")) {
        const error = new Error("La CLABE o el nombre del body no coincide con paymentData.");
        error.status = 422;
        error.code = "PROVIDER_EVIDENCE_CONFLICT";
        throw error;
    }

    // RFC informado por la empresa contra el RFC/CURP recibido en los
    // metadatos bancarios originales, cuando ambos están disponibles.
    const bankTaxId = normalizeTaxId(bank?.taxId);
    if (rfc && bankTaxId && rfc.slice(0, 10) !== bankTaxId.slice(0, 10)) {
        const error = new Error("El RFC del body contradice la identidad fiscal informada por el proveedor.");
        error.status = 422;
        error.code = "PROVIDER_TAX_ID_CONFLICT";
        throw error;
    }
    const evidence = {
        clientId,
        websiteUsernameId,
        transactionId,
        paymentProcessor,
        paymentReferenceId,
        amount,
        currency,
        customerName,
        beneficiaryName,
        clabe,
        email,
        paymentData,
        ...normalizeDepositDeviceEvidence(body)
    };
    if (typeof confirmedData === "boolean") evidence.confirmedData = confirmedData;
    if (rfc) evidence.rfc = rfc;
    return {
        evidence,
        evidenceTrust
    };
}
