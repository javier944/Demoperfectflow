import { assertStpSubmissionEnvironment } from "../utils/bankProviderConfiguration.js";
import { construirOrdenPennyTest } from "./stp.service.js";
import { validarConfiguracionStp } from "./stpConfiguration.service.js";
import { iniciarPennyTestStp } from "./stpPennyTest.service.js";

/** Comprueba STP antes de reservar o enviar una orden bancaria nueva. */
export const assertStpProviderConfigured = async () => {
    assertStpSubmissionEnvironment();
    await validarConfiguracionStp();
};

/**
  * Obtiene datos operativos aprobados por el comercio, nunca valores de demostración.
  * El catálogo relaciona prefijos CLABE con claves de institución STP de cinco dígitos.
  * @param {string} clabe Cuenta solicitada.
  * @returns {Object} Institución y coordenadas configuradas del ordenante.
    */
export const getStpOperationData = clabe => {
    let institutions;
    try {
        institutions = JSON.parse(process.env.STP_INSTITUTIONS_JSON || "{}");
    } catch {
        const error = new Error("El catálogo de instituciones bancarias no es válido.");
        error.status = 503;
        error.code = "STP_INVALID_CONFIGURATION";
        throw error;
    }
    const institution = institutions?.[clabe.slice(0, 3)];
    const latitude = process.env.STP_LATITUDE || "";
    const longitude = process.env.STP_LONGITUDE || "";
    if (!/^\d{5}$/.test(institution || "") || !latitude || !longitude) {
        const error = new Error("Falta configurar la institución de destino o la ubicación real de la operación bancaria.");
        error.status = 503;
        error.code = "STP_OPERATION_NOT_CONFIGURED";
        throw error;
    }
    return {
        institution,
        latitude,
        longitude
    };
};

/** Valida todos los datos de la orden antes de consumir un intento; no firma ni envía dinero. */
export const validateStpSubmission = (clabe, context) => {
    const operation = getStpOperationData(clabe);
    construirOrdenPennyTest({
        claveRastreo: "PFPREFLIGHT",
        cuentaBeneficiario: clabe,
        nombreBeneficiario: context.expectedBeneficiaryName,
        rfcCurpBeneficiario: context.rfc || "ND",
        institucionContraparte: operation.institution,
        referenciaNumerica: "1",
        conceptoPago: "Validacion de cuenta",
        latitud: operation.latitude,
        longitud: operation.longitude
    });
};

/**
  * Envía un centavo mediante el servicio STP. El rastreo es persistido e idempotente.
  * La aceptación solo produce PENDING; nunca sustituye evidencia de titularidad.
  * @param {string} clabe CLABE del beneficiario.
  * @param {Object} context Comercio, usuario, nombre y referencia de operación autenticados.
    */
export const createStpClabeValidation = async (clabe, context) => {
    await assertStpProviderConfigured();
    if (!/^\d{18}$/.test(clabe || "")) {
        const error = new Error("La CLABE debe tener 18 dígitos.");
        error.status = 400;
        error.code = "INVALID_CLABE";
        throw error;
    }
    if (!context?.expectedBeneficiaryName) {
        const error = new Error("Falta el titular de la cuenta para iniciar la verificación bancaria.");
        error.status = 400;
        error.code = "BANK_HOLDER_REQUIRED";
        throw error;
    }
    const data = getStpOperationData(clabe);
    const attempt = await iniciarPennyTestStp({
        clientId: context.clientId,
        websiteUsernameId: context.websiteUsernameId,
        clabe,
        idempotencyKey: context.operationKey || context.operationReference,
        accountVerificationId: context.verificationId || null,
        nombreBeneficiario: context.expectedBeneficiaryName,
        rfcCurpBeneficiario: context.rfc || "ND",
        institucionContraparte: data.institution,
        referenciaNumerica: "1",
        conceptoPago: "Validacion de cuenta",
        latitud: data.latitude,
        longitud: data.longitude,
        validationPolicy: context.providerPolicy || null,
        validationParameters: context.providerParameters || null
    });
    if (!attempt?.stpOrderId) {
        const error = new Error("El servicio bancario aún no confirmó la aceptación de esta orden. No se enviará otra.");
        error.status = 409;
        error.code = "STP_RECONCILIATION_REQUIRED";
        throw error;
    }
    return {
        data: {
            uuid: attempt.claveRastreo,
            status: "PENDING",
            provider: "stp",
            stpOrderId: attempt.stpOrderId
        }
    };
};
