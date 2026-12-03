/**
 * Obtiene la configuración de STP cuando el servicio la necesita.
 * Leer esta configuración no envía solicitudes ni abre conexiones.
 *
 * @returns {Object} Configuración privada del backend.
 */
export const getStpConfig = () => {
    return {
        // Interruptor interno; permanecerá apagado mientras no esté configurado.
        enabled: process.env.STP_ENABLED === "true",
        // Direcciones del ambiente de pruebas documentado por STP.
        registerOrderUrl: "https://demo.stpmex.com/speiws/rest/ordenPago/registra",
        queryOrderUrl: "https://efws-dev.stpmex.com/consultasws/API/orden/clave-rastreo",
        // Alias de la empresa registrado en STP.
        empresa: process.env.STP_EMPRESA?.trim() || "",
        // Datos de la cuenta desde la que enviaremos el centavo.
        cuentaOrdenante: process.env.STP_CUENTA_ORDENANTE?.trim() || "",
        nombreOrdenante: process.env.STP_NOMBRE_ORDENANTE?.trim() || "",
        rfcCurpOrdenante: process.env.STP_RFC_CURP_ORDENANTE?.trim() || "",
        // Ubicación del archivo privado utilizado para firmar.
        privateKeyPath: process.env.STP_PRIVATE_KEY_PATH || "",
        // Contraseña del archivo, cuando la llave esté cifrada.
        // No usamos trim: los espacios pueden formar parte de la contraseña.
        privateKeyPassphrase: process.env.STP_PRIVATE_KEY_PASSPHRASE || ""
    };
};
