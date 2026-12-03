import { readFile } from "node:fs/promises";
import { createPrivateKey, sign, constants } from "node:crypto";
import { getStpConfig } from "../config/stp.js";

/**
 * Prepara un campo para incluirlo en la cadena original.
 * Conserva los espacios internos y las posiciones de campos vacíos.
 *
 * @param {string|number|null|undefined} value Valor del campo.
 * @param {string} field Nombre del campo para identificar errores.
 * @returns {string} Texto sin espacios al principio ni al final.
  */

export const normalizarCampo = (value, field) => {
    if (value === undefined || value === null) {
        return "";
    }
    const esTexto = typeof value === "string";
    const esEnteroSeguro = typeof value === "number" && Number.isSafeInteger(value);
    if (!esTexto && !esEnteroSeguro) {
        const error = new Error(`El campo ${field} debe ser texto o un entero seguro.`);
        error.status = 400;
        error.code = "STP_INVALID_FIELD";
        throw error;
    }
    const text = String(value);
    if (/[|\u0000-\u001f\u007f]/.test(text)) {
        const error = new Error(`El campo ${field} contiene caracteres no permitidos`);
        error.status = 400;
        error.code = "STP_INVALID_FIELD";
        throw error;
    }
    return text.trim();
};

/**
 * Construye la cadena original de RegistraOrden para nuestro penny test.
 *
 * @param {Object} orden Datos de la orden que después enviaremos a STP.
 * @returns {string} Cadena con las 34 posiciones documentadas.
 *
 * Esta función solamente prepara el texto; todavía no firma ni envía.
  */

export const crearCadenaOrdenStp = orden => {
    if (!orden || typeof orden !== "object" || orden instanceof Array) {
        const error = new Error("La orden debe ser un objeto");
        error.status = 400;
        error.code = "STP_INVALID_ORDER";
        throw error;
    }
    if (orden.monto !== "0.01") {
        const error = new Error('El monto del penny test deber ser "0.01".');
        error.status = 400;
        error.code = "STP_INVALID_AMOUNT";
        throw error;
    }
    if (orden.iva !== undefined && orden.iva !== null && orden.iva !== "" && (typeof orden.iva !== "string" || !/^\d{1,12}\.\d{2}$/.test(orden.iva))) {
        const error = new Error('El IVA debe ser text con dos decimales, por ejemplo "0.00"');
        error.status = 400;
        error.code = "STP_INVALID_AMOUNT";
        throw error;
    }
    const campos = ["institucionContraparte", "empresa", "fechaOperacion", "folioOrigen", "claveRastreo", "institucionOperante", "monto", "tipoPago", "tipoCuentaOrdenante", "nombreOrdenante", "cuentaOrdenante", "rfcCurpOrdenante", "tipoCuentaBeneficiario", "nombreBeneficiario", "cuentaBeneficiario", "rfcCurpBeneficiario", "emailBeneficiario", "tipoCuentaBeneficiario2", "nombreBeneficiario2", "cuentaBeneficiario2", "rfcCurpBeneficiario2", "conceptoPago", "conceptoPago2", "claveCatUsuario1", "claveCatUsuario2", "clavePago", "referenciaCobranza", "referenciaNumerica", "tipoOperacion", "topologia", "usuario", "medioEntrega", "prioridad", "iva"];
    const valores = campos.map(campo => {
        return normalizarCampo(orden[campo], campo);
    });
    return `||${valores.join("|")}||`;
};

/**
 * Firma la cadena original utilizando la llave privada del ordenante.
 *
 * @param {string} cadenaOriginal Texto construido para la operación.
 * @returns {Promise<string>} Firma RSA-SHA256 codificada en Base64.
 *
 * Lee una llave PEM, que puede estar protegida con contraseña.
 * La llave privada permanece en el backend.
 * Esta función no envía la orden a STP.
  */

export const firmarCadenaOriginal = async cadenaOriginal => {
    if (typeof cadenaOriginal !== "string" || cadenaOriginal.length <= 4 || !cadenaOriginal.startsWith("||") || !cadenaOriginal.endsWith("||")) {
        const error = new Error("La cadena origina no tiene el formato esperado");
        error.status = 400;
        error.code = "STP_INVALID_CHAIN";
        throw error;
    }
    const config = getStpConfig();
    if (!config.privateKeyPath) {
        const error = new Error("Falta configurar la ubicacion de la llave privada del servicio bancario.");
        error.status = 503;
        error.code = "STP_NOT_CONFIGURED";
        throw error;
    }
    try {
        const archivo = await readFile(config.privateKeyPath);
        const llavePrivada = createPrivateKey({
            key: archivo,
            format: "pem",
            passphrase: config.privateKeyPassphrase || undefined
        });
        if (llavePrivada.asymmetricKeyType !== "rsa" || llavePrivada.asymmetricKeyDetails?.modulusLength !== 2048) {
            const error = new Error("Se requiere una llave privada RSA de 2048 bits");
            error.status = 503;
            error.code = "STP_INVALID_PRIVATE_KEY";
            throw error;
        }
        const firma = sign("RSA-SHA256", Buffer.from(cadenaOriginal, "utf8"), {
            key: llavePrivada,
            padding: constants.RSA_PKCS1_PADDING
        });
        return firma.toString("base64");
    } catch (error) {
        if (error instanceof Error && Number.isInteger(error.status) && typeof error.code === "string") {
            throw error;
        }
        const stpSigningErrorError = new Error("No fue posible leer la llave privada o genera la firma.");
        stpSigningErrorError.status = 503;
        stpSigningErrorError.code = "STP_SIGNING_ERROR";
        throw stpSigningErrorError;
    }
};

/**
 * Construye la cadena original de consulta por fecha natural.
 *
 * @param {Object} consulta Empresa, rastreo, tipo de orden y fecha.
 * @returns {string} Cadena original con las cuatro posiciones documentadas.
  */
export const crearCadenaConsultaStp = consulta => {
    const campos = ["empresa", "claveRastreo", "tipoOrden", "fechaNatural"];
    const valores = [];
    for (const campo of campos) {
        const valor = normalizarCampo(consulta?.[campo], campo);
        if (!valor) {
            const error = new Error(`El campo ${campo} es requerido para consultar la orden.`);
            error.status = 400;
            error.code = "STP_QUERY_FIELD_REQUIRED";
            throw error;
        }
        valores.push(valor);
    }
    return `||${valores.join("|")}||`;
};

/**
 * Lee y abre la llave privada configurada para STP.
 *
 * No envía solicitudes al proveedor ni escribe en MongoDB.
 *
 * @returns {Promise<import("node:crypto").KeyObject>}
 * Llave privada disponible para firmar.
  */
export const cargarLlavePrivadaStp = async () => {
    const config = getStpConfig();
    if (!config.privateKeyPath) {
        const error = new Error("Falta configurar la llave privada del servicio bancario.");
        error.status = 503;
        error.code = "STP_NOT_CONFIGURED";
        throw error;
    }
    let archivo;
    try {
        archivo = await readFile(config.privateKeyPath);
    } catch {
        const error = new Error("No se pudo acceder a la llave privada del servicio bancario.");
        error.status = 503;
        error.code = "STP_PRIVATE_KEY_UNAVAILABLE";
        throw error;
    }
    let llavePrivada;
    try {
        llavePrivada = createPrivateKey({
            key: archivo,
            format: "pem",
            passphrase: config.privateKeyPassphrase || undefined
        });
    } catch {
        const error = new Error("No se pudo abrir la llave privada. Revisa su formato y contraseña.");
        error.status = 503;
        error.code = "STP_INVALID_PRIVATE_KEY";
        throw error;
    }
    if (llavePrivada.asymmetricKeyType !== "rsa" || llavePrivada.asymmetricKeyDetails?.modulusLength !== 2048) {
        const error = new Error("La integración requiere una llave privada RSA de 2048 bits.");
        error.status = 503;
        error.code = "STP_INVALID_PRIVATE_KEY";
        throw error;
    }
    return llavePrivada;
};
