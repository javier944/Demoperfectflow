import { confirmedConnectionNotSent } from "../utils/bankProviderPolicy.js";
import { assertStpSubmissionEnvironment } from "../utils/bankProviderConfiguration.js";
import { getStpConfig } from "../config/stp.js";
import { normalizarCampo, crearCadenaOrdenStp, firmarCadenaOriginal, crearCadenaConsultaStp } from "./stpSignature.service.js";

/**
 * Normaliza un campo obligatorio y comprueba su longitud.
 *
 * @param {string|number} value Valor recibido.
 * @param {string} field Nombre del campo.
 * @param {number} maxLength Longitud máxima permitida.
 * @returns {string} Valor validado y normalizado.
  */

const validarTextoStp = (value, field, maxLength) => {
    const text = normalizarCampo(value, field);
    if (!text || text.length > maxLength) {
        const error = new Error(`${field} es requerido y admite hasta ${maxLength} caracteres.`);
        error.status = 400;
        error.code = "STP_INVALID_FIELD";
        throw error;
    }
    return text;
};

/**
 * Comprueba el formato y el rango de una coordenada.
 *
 * @param {string} value Coordenada expresada como texto.
 * @param {string} field Nombre del campo.
 * @param {number} limit Valor absoluto máximo permitido.
 * @returns {string} Coordenada validada.
  */

const validarCoordenadaStp = (value, field, limit) => {
    const text = validarTextoStp(value, field, 30);
    if (!/^-?\d{1,3}(\.\d+)?$/.test(text) || Math.abs(Number(text)) > limit) {
        const error = new Error(`${field} no tiene un valor válido.`);
        error.status = 400;
        error.code = "STP_INVALID_COORDINATE";
        throw error;
    }
    return text;
};

/**
 * Construye una orden de penny test con un importe fijo de un centavo.
 *
 * @param {Object} datos Beneficiario, institución, rastreo y ubicación.
 * @returns {Object} Body normalizado, todavía sin firma.
 *
 * Los datos del ordenante provienen de la configuración del backend.
 * La clave de rastreo se recibe para conservarla durante todo el intento.
  */

export const construirOrdenPennyTest = datos => {
    const config = getStpConfig();
    if (!config.empresa || !config.cuentaOrdenante || !config.nombreOrdenante || !config.rfcCurpOrdenante) {
        const error = new Error("Falta configurar la empresa o los datos del ordenante");
        error.status = 503;
        error.code = "STP_NOT_CONFIGURED";
        throw error;
    }
    if (datos?.monto !== undefined && datos.monto !== "0.01") {
        const error = new Error('El monto del penny test debe ser "0.01."');
        error.status = 400;
        error.code = "STP_INVALID_AMOUNT";
        throw error;
    }
    const orden = {
        empresa: validarTextoStp(config.empresa, "empresa", 15),
        cuentaOrdenante: validarTextoStp(config.cuentaOrdenante, "cuentaOrdenante", 18),
        nombreOrdenante: validarTextoStp(config.nombreOrdenante, "nombreOrdenante", 40),
        rfcCurpOrdenante: validarTextoStp(config.rfcCurpOrdenante, "rfcCurpOrdenante", 18),
        institucionOperante: "90646",
        tipoCuentaOrdenante: "40",
        tipoCuentaBeneficiario: "40",
        tipoPago: "1",
        monto: "0.01",
        claveRastreo: validarTextoStp(datos?.claveRastreo, "claveRastreo", 30),
        referenciaNumerica: validarTextoStp(datos?.referenciaNumerica, "referenciaNumerica", 7),
        conceptoPago: validarTextoStp(datos?.conceptoPago, "conceptoPago", 40),
        cuentaBeneficiario: validarTextoStp(datos?.cuentaBeneficiario, "cuentaBeneficiario", 18),
        nombreBeneficiario: validarTextoStp(datos?.nombreBeneficiario, "nombreBeneficiario", 40),
        rfcCurpBeneficiario: validarTextoStp(datos?.rfcCurpBeneficiario, "rfcCurpBeneficiario", 18),
        institucionContraparte: validarTextoStp(datos?.institucionContraparte, "institucionContraparte", 5),
        // Estas coordenadas deben provenir del contexto real de la operación.
        latitud: validarCoordenadaStp(datos?.latitud, "latitud", 90),
        longitud: validarCoordenadaStp(datos?.longitud, "longitud", 180)
    };

    // Comprueba el formato de ambas cuentas; no acredita su existencia bancaria.

    if (!/^\d{18}$/.test(orden.cuentaOrdenante) || !/^\d{18}$/.test(orden.cuentaBeneficiario)) {
        const error = new Error("Las cuentas CLABE deben contener exactamente 18 digitos");
        error.status = 400;
        error.code = "STP_INVALID_CLABE";
        throw error;
    }
    if (!/^[A-Za-z0-9]{8,30}$/.test(orden.claveRastreo)) {
        const error = new Error("La clave de rastreo debe tener de 8 a 30 letras o números.");
        error.status = 400;
        error.code = "STP_INVALID_TRACKING_KEY";
        throw error;
    }
    if (!/^\d{1,7}$/.test(orden.referenciaNumerica)) {
        const error = new Error("La referencia numérica debe contener de 1 a 7 dígitos.");
        error.status = 400;
        error.code = "STP_INVALID_REFERENCE";
        throw error;
    }
    if (!/^\d{5}$/.test(orden.institucionContraparte)) {
        const error = new Error("La institución contraparte debe tener cinco dígitos del catálogo bancario.");
        error.status = 400;
        error.code = "STP_INVALID_INSTITUTION";
        throw error;
    }
    return orden;
};

/**
 * Construye y firma el body que posteriormente enviaremos a STP.
 *
 * @param {Object} datos Información requerida para construir la orden.
 * @returns {Promise<Object>} Body normalizado con su firma electrónica.
 *
 * No envía dinero ni modifica el estado de la verificación.
  */

export const prepararOrdenPennyTest = async datos => {
    const orden = construirOrdenPennyTest(datos);
    const cadenaOriginal = crearCadenaOrdenStp(orden);
    orden.firma = await firmarCadenaOriginal(cadenaOriginal);
    return orden;
};

/**
 * Crea un error cuando no podemos confirmar si STP registró la orden.
 * El intento deberá consultarse por su rastreo antes de considerar otro envío.
 *
 * @returns {Error} Error controlado para el servicio que administra el intento.
  */

const crearErrorResultadoInciertoStp = () => {
    const error = new Error("Estamos confirmando el resultado de la comprobación. Evita repetir la solicitud y contacta a Cuidado al Cliente.");
    error.status = 502;
    error.code = "STP_RESULT_UNCERTAIN";
    return error;
};

/**
 * Envía una orden previamente construida y firmada.
 *
 * @param {Object} orden Body normalizado que contiene el campo firma.
 * @returns {Promise<Object>} Identificador asignado por STP.
 *
 * Debe ejecutarse únicamente después de reservar el envío del intento.
 * Realiza una sola solicitud; no reintenta automáticamente.
 * El registro de la orden todavía no confirma la titularidad de la cuenta.
  */

export const enviarOrdenStp = async (orden, parameters = {}) => {
    assertStpSubmissionEnvironment();
    const config = getStpConfig();
    if (!config.enabled) {
        const error = new Error("El envío de órdenes bancarias está deshabilitado.");
        error.status = 503;
        error.code = "STP_DISABLED";
        throw error;
    }
    if (orden?.monto !== "0.01" || typeof orden?.firma !== "string" || !orden.firma.trim()) {
        const error = new Error("Se requiere una orden firmada por un importe de 0.01 MXN");
        error.status = 400;
        error.code = "STP_INVALID_SIGNED_ORDER";
        throw error;
    }
    const body = JSON.stringify(orden);
    let contenido;
    try {
        const respuesta = await fetch(config.registerOrderUrl, {
            method: "PUT",
            headers: {
                "Content-Type": "application/json"
            },
            body: body,
            signal: AbortSignal.timeout((parameters.timeoutSeconds || 15) * 1000),
            redirect: "error"
        });
        if (!respuesta.ok) {
            throw crearErrorResultadoInciertoStp();
        }
        contenido = await respuesta.json();
    } catch (error) {
        if (confirmedConnectionNotSent(error)) {
            const connectionError = new Error("No se estableció la conexión con el servicio bancario; la orden no fue enviada.", { cause: error });
            connectionError.status = 502; connectionError.code = "STP_CONNECTION_NOT_SENT";
            connectionError.requestNotSentConfirmed = true; connectionError.reconciliationRequired = false; connectionError.providerResponded = false;
            throw connectionError;
        }
        if (error instanceof Error && Number.isInteger(error.status) && typeof error.code === "string") throw error;
        throw crearErrorResultadoInciertoStp();
    }
    const resultado = contenido?.resultado;
    if (!resultado || typeof resultado !== "object") {
        throw crearErrorResultadoInciertoStp();
    }
    if (resultado.descripcionError !== undefined) {
        if (typeof resultado.descripcionError !== "string" || !resultado.descripcionError.trim()) {
            throw crearErrorResultadoInciertoStp();
        }
        const error = new Error("El servicio bancario devolvió un error al registrar la orden.");
        error.status = 502;
        error.code = "STP_REGISTRATION_ERROR";
        throw error;
    }
    // Aceptación comercial: un ID positivo no acredita titularidad ni liquidación.
    const id = resultado.id;
    if (!/^[1-9][0-9]*$/.test(String(id || ""))) {
        throw crearErrorResultadoInciertoStp();
    }
    return {
        stpOrderId: String(id)
    };
};

/**
 * Consulta una orden enviada utilizando el intento guardado.
 *
 * @param {Object} intento Documento obtenido por el backend con alcance del comercio.
 * @returns {Promise<Object>} Respuesta de consulta para procesamiento interno.
 *
 * No modifica estados, no aprueba cuentas y no vuelve a enviar el centavo.
 * La interpretación del resultado se realizará en el servicio de conciliación.
  */
export const consultarOrdenStp = async intento => {
    const config = getStpConfig();
    if (!config.empresa) {
        const error = new Error("Falta configurar la empresa para el servicio bancario.");
        error.status = 503;
        error.code = "STP_NOT_CONFIGURED";
        throw error;
    }
    const empresa = validarTextoStp(intento?.empresa, "empresa", 15);

    // La llave configurada debe corresponder a la empresa de este intento.
    if (empresa !== config.empresa) {
        const error = new Error("La configuración actual no corresponde a la empresa del intento.");
        error.status = 503;
        error.code = "STP_COMPANY_CONFIG_MISMATCH";
        throw error;
    }
    const claveRastreo = validarTextoStp(intento?.claveRastreo, "claveRastreo", 30);
    if (!/^[A-Za-z0-9]{8,30}$/.test(claveRastreo)) {
        const error = new Error("La clave de rastreo guardada no tiene un formato válido.");
        error.status = 400;
        error.code = "STP_INVALID_TRACKING_KEY";
        throw error;
    }

    // Utilizamos la fecha del intento de envío, no la fecha de creación del documento.
    const fechaIntento = intento?.dateAttemptPenny;
    if (typeof fechaIntento !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(fechaIntento)) {
        const error = new Error("El intento no tiene una fecha de envío válida para consultar.");
        error.status = 409;
        error.code = "STP_QUERY_DATE_REQUIRED";
        throw error;
    }

    // Comprueba que sea una fecha real, por ejemplo, rechaza un 31 de febrero.
    const fecha = new Date(`${fechaIntento}T00:00:00.000Z`);
    if (Number.isNaN(fecha.getTime()) || fecha.toISOString().slice(0, 10) !== fechaIntento) {
        const error = new Error("La fecha guardada del intento no es válida.");
        error.status = 409;
        error.code = "STP_INVALID_QUERY_DATE";
        throw error;
    }
    const consulta = {
        empresa: empresa,
        claveRastreo: claveRastreo,
        // E identifica las órdenes enviadas.
        tipoOrden: "E",
        // Convierte YYYY-MM-DD a AAAAMMDD.
        fechaNatural: fechaIntento.replaceAll("-", "")
    };
    const cadenaOriginal = crearCadenaConsultaStp(consulta);
    consulta.firma = await firmarCadenaOriginal(cadenaOriginal);
    try {
        const respuesta = await fetch(config.queryOrderUrl, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Accept: "application/json"
            },
            body: JSON.stringify(consulta),
            signal: AbortSignal.timeout((intento.validationParameters?.timeoutSeconds || 15) * 1000),
            redirect: "error"
        });
        if (respuesta.status === 429) {
            const error = new Error("El servicio bancario limitó temporalmente las consultas.");
            error.status = 503;
            error.code = "STP_QUERY_LIMIT_REACHED";
            throw error;
        }
        if (!respuesta.ok) {
            const error = new Error("El servicio bancario no pudo completar la consulta.");
            error.status = 502;
            error.code = "STP_QUERY_HTTP_ERROR";
            throw error;
        }
        const contenido = await respuesta.json();

        // Este estado describe la consulta; todavía no interpretamos el pago.
        if (typeof contenido?.estado !== "number" || !Number.isInteger(contenido.estado)) {
            const error = new Error("El servicio bancario devolvió una respuesta de consulta inesperada.");
            error.status = 502;
            error.code = "STP_INVALID_QUERY_RESPONSE";
            throw error;
        }
        return contenido;
    } catch (error) {
        if (error instanceof Error && Number.isInteger(error.status) && typeof error.code === "string") {
            throw error;
        }
        const stpQueryFailedError = new Error("No fue posible obtener una respuesta válida de la consulta.");
        stpQueryFailedError.status = 502;
        stpQueryFailedError.code = "STP_QUERY_FAILED";
        throw stpQueryFailedError;
    }
};
