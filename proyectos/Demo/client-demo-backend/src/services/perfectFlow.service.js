/** Envía solicitudes autenticadas a Perfect Flow y normaliza los errores del canal interno. */
import { randomUUID } from "node:crypto";
// PerfectFlow decide identidad, banca y retiros. Este adaptador conserva sus respuestas.
import { callPerfectFlow, demoCustomer, applyResponseHeaders } from "../services/perfectFlowClient.js";

/**
 * Conserva el estado y el cuerpo de la respuesta del servicio de origen.
  */

/** Reglas y operaciones compartidas de perfectFlow. Los controladores conservan el contrato HTTP. */

/**
 * Consulta el estado KYC persistido antes de continuar el flujo del Demo.
  */
export const savedKycStatus = async (websiteUsernameId, customerName) => {
    const query = new URLSearchParams({
        customerName
    });
    const result = await callPerfectFlow(`/api/v1/customers/${encodeURIComponent(websiteUsernameId)}/kyc-status?${query}`);
    return result;
};

/**
 * Crea la sesión de retiro con el contexto del cliente y las comprobaciones existentes.
  */

/**
 * La respuesta del procesador se simula ÚNICAMENTE en este backend.
 * En una integración real, estos campos llegan desde el proveedor de pagos.
 * El adaptador heredado toma sus datos del entorno del proceso. El laboratorio usa su propio escenario.
  */
function configuredBankAccount() {
    const clabe = String(process.env.DEMO_BANK_CLABE || "").trim();
    const beneficiaryName = String(process.env.DEMO_BANK_ACCOUNT_HOLDER || "").trim();
    const paymentProcessor = String(process.env.DEMO_PAYMENT_PROCESSOR || "").trim();
    if (!/^\d{18}$/.test(clabe) || !beneficiaryName || !paymentProcessor) {
        const error = new Error("Elige un escenario del laboratorio con una cuenta de prueba disponible.");
        error.code = "DEMO_PROCESSOR_NOT_CONFIGURED";
        throw error;
    }
    return {
        clabe,
        beneficiaryName,
        paymentProcessor
    };
}

/** Arma la declaración SPEI del comercio con la identidad del servidor y una referencia por operación. */
export function buildUnconfirmedDeposit(customer, amount, operationId) {
    const bank = configuredBankAccount();
    return {
        websiteUsernameId: customer.websiteUsernameId,
        customerName: customer.customerName,
        transactionId: "spei-demo-" + (operationId || randomUUID()),
        paymentProcessor: bank.paymentProcessor,
        amount,
        currency: "MXN",
        beneficiaryName: bank.beneficiaryName,
        clabe: bank.clabe,
        email: null,
        rfc: null,
        confirmedData: false
    };
}

/** Solo el procesador con certeza produce una respuesta simulada y puede aportar un RFC. */
export const simulateProcessorResponse = ({
    amount,
    email,
    confirmedData
}) => {
    const {
        clabe,
        beneficiaryName,
        paymentProcessor
    } = configuredBankAccount();
    return {
        reference: `deposito-demo-${randomUUID()}`,
        paymentProcessor,
        amount,
        currency: "MXN",
        beneficiaryName,
        clabe,
        email,
        rfc: process.env.DEMO_BANK_RFC?.trim() || null,
        confirmedData
    };
};

/** Respuesta simulada -> body completo que el comercio envía a Perfect Flow. */
export const normalizeProcessorDeposit = (customer, providerResponse) => {
    return {
        websiteUsernameId: customer.websiteUsernameId,
        customerName: customer.customerName,
        transactionId: providerResponse.reference,
        paymentProcessor: providerResponse.paymentProcessor,
        amount: providerResponse.amount,
        currency: providerResponse.currency,
        beneficiaryName: providerResponse.beneficiaryName,
        clabe: providerResponse.clabe,
        email: providerResponse.email,
        rfc: providerResponse.rfc,
        confirmedData: providerResponse.confirmedData
    };
};

/** Muestra la configuración efectiva del proceso, sin entregar las credenciales. */

/**
 * Acceso transparente para las simulaciones locales.
 *
 * En producción estos endpoints deben llamarse desde un servicio autenticado
 * que valida el evento del procesador; un navegador no puede certificarlo.
  */

/**
 * Procesa el depósito con evidencia declarada como confirmada por el flujo existente.
  */
