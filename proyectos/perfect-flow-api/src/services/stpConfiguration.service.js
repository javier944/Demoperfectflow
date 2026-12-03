import { getStpConfig } from "../config/stp.js";
import { cargarLlavePrivadaStp } from "./stpSignature.service.js";

/**
 * Comprueba la configuración local necesaria para iniciar un penny test.
 *
 * Debe ejecutarse antes de crear reservas o enviar la orden.
 * No comprueba que STP haya registrado nuestra llave pública.
 *
 * @returns {Promise<void>} Finaliza si la configuración es válida.
  */
export const validarConfiguracionStp = async () => {
    const config = getStpConfig();
    if (!config.enabled) {
        const error = new Error("La verificación bancaria no está disponible por el momento.");
        error.status = 503;
        error.code = "STP_DISABLED";
        throw error;
    }
    if (!config.empresa || !config.cuentaOrdenante || !config.nombreOrdenante || !config.rfcCurpOrdenante) {
        const error = new Error("La configuración del ordenante para la verificación bancaria está incompleta.");
        error.status = 503;
        error.code = "STP_NOT_CONFIGURED";
        throw error;
    }
    if (config.empresa.length > 15 || !/^\d{18}$/.test(config.cuentaOrdenante) || config.nombreOrdenante.length > 40 || config.rfcCurpOrdenante.length > 18) {
        const error = new Error("Los datos configurados del ordenante para la verificación bancaria no tienen un formato válido.");
        error.status = 503;
        error.code = "STP_INVALID_CONFIGURATION";
        throw error;
    }

    // Detecta archivo ausente, contraseña incorrecta o llave incompatible.
    await cargarLlavePrivadaStp();
};
