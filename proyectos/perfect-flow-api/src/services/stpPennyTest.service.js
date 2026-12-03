import { readBankProviderPolicy } from "./bankProviderPolicy.service.js";
import { assertStpSubmissionEnvironment } from "../utils/bankProviderConfiguration.js";
import { randomBytes } from "node:crypto";
import StpPennyTest from "../models/StpPennyTest.js";
import AccountVerification from "../models/AccountVerification.js";
import { requiredText, clabeNumber } from "../utils/validation.js";
import { getStpConfig } from "../config/stp.js";
import { validarConfiguracionStp } from "./stpConfiguration.service.js";
import { prepararOrdenPennyTest, enviarOrdenStp } from "./stp.service.js";
/**
 * Genera una clave alfanumérica de 30 caracteres.
 *
 * @returns {string} Clave que se guardará en el intento.
 *
 * Una vez guardada, se conserva para enviar y consultar la misma orden.
  */

/**
 * Obtiene la fecha y hora del intento en la zona horaria de México.
 *
 * @returns {Object} Fecha YYYY-MM-DD y hora HH:mm:ss del mismo instante.
  */
const obtenerFechaHoraIntento = () => {
    const formato = new Intl.DateTimeFormat("es-MX", {
        timeZone: "America/Mexico_City",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23"
    });
    const partes = formato.formatToParts(new Date());
    const valores = {};
    for (const parte of partes) {
        valores[parte.type] = parte.value;
    }
    return {
        date: `${valores.year}-${valores.month}-${valores.day}`,
        time: `${valores.hour}:${valores.minute}:${valores.second}`
    };
};
/** Genera la clave de rastreo que identifica la orden en STP. */
export const generarClaveRastreoStp = () => {
    const identificador = randomBytes(14).toString("hex").toUpperCase();
    return `PF${identificador}`;
};

/**
 * Crea un intento o recupera el asociado a la misma solicitud.
 *
 * @param {Object} datos Comercio, usuario, CLABE, idempotencia y verificación.
 * @returns {Promise<Object>} Documento persistido de StpPennyTest.
 *
 * clientId debe proceder del contexto autenticado del backend.
 * Esta función no envía dinero ni genera eventos facturables.
  */
export const crearORecuperarIntentoStp = async datos => {
    const clientId = requiredText(datos?.clientId, "clientId", 128);
    const websiteUsernameId = requiredText(datos?.websiteUsernameId, "websiteUsernameId", 128);
    const clabe = clabeNumber(datos?.clabe);
    const idempotencyKey = requiredText(datos?.idempotencyKey, "idempotencyKey", 128);
    const intento = new StpPennyTest({
        validationPolicy: datos.validationPolicy || null,
        validationParameters: datos.validationParameters || null,
        observationUntil: datos.validationParameters ? new Date(Date.now() + datos.validationParameters.observationMinutes * 60_000) : null,
        clientId: clientId,
        websiteUsernameId: websiteUsernameId,
        clabe: clabe,
        idempotencyKey: idempotencyKey,
        accountVerificationId: datos?.accountVerificationId ?? null,
        claveRastreo: generarClaveRastreoStp(),
        amountCents: 1,
        status: "created",
        activeAttempt: true
    });

    // Valida y convierte los campos del modelo antes de consultar relaciones.
    await intento.validate();

    // Si se proporciona una verificación, debe pertenecer al mismo contexto.
    if (intento.accountVerificationId) {
        const verificacion = await AccountVerification.exists({
            _id: intento.accountVerificationId,
            clientId: clientId,
            websiteUsernameId: websiteUsernameId,
            clabe: clabe
        });
        if (!verificacion) {
            const error = new Error("La verificación no corresponde al comercio, usuario y CLABE.");
            error.status = 404;
            error.code = "ACCOUNT_VERIFICATION_NOT_FOUND";
            throw error;
        }
    }
    try {
        await intento.save();
        return intento;
    } catch (error) {
        // Otros errores de MongoDB deben conservar su manejo habitual.
        if (error.code !== 11000) {
            throw error;
        }

        // Otra solicitud pudo guardar este mismo intento simultáneamente.
        const existente = await StpPennyTest.findOne({
            clientId: clientId,
            idempotencyKey: idempotencyKey
        });
        if (existente) {
            const mismaVerificacion = String(existente.accountVerificationId ?? "") === String(intento.accountVerificationId ?? "");

            // Una clave de idempotencia no puede reutilizarse para otra operación.
            if (existente.websiteUsernameId !== websiteUsernameId || existente.clabe !== clabe || !mismaVerificacion) {
                const stpIdempotencyConflictError = new Error("La clave de idempotencia ya pertenece a otra operación.");
                stpIdempotencyConflictError.status = 409;
                stpIdempotencyConflictError.code = "STP_IDEMPOTENCY_CONFLICT";
                throw stpIdempotencyConflictError;
            }
            return existente;
        }

        // Una clave distinta tampoco debe abrir otro intento activo de esa cuenta.
        const pendiente = await StpPennyTest.exists({
            clientId: clientId,
            websiteUsernameId: websiteUsernameId,
            clabe: clabe,
            activeAttempt: true
        });
        if (pendiente) {
            const stpAttemptInProgressError = new Error("Ya existe un intento pendiente para este usuario y CLABE.");
            stpAttemptInProgressError.status = 409;
            stpAttemptInProgressError.code = "STP_ATTEMPT_IN_PROGRESS";
            throw stpAttemptInProgressError;
        }

        // No ocultamos otras colisiones, como una clave de rastreo duplicada.
        throw error;
    }
};

/**
 * Reserva el envío mediante un cambio de estado condicionado.
 *
 * @param {string} intentoId Identificador del intento guardado.
 * @param {string} clientId Comercio obtenido del contexto autenticado.
 * @returns {Promise<Object|null>} Intento reservado o null si no pudo reservarse.
 *
 * Solo quien obtiene el documento puede continuar con el envío.
  */
export const reservarEnvioStp = async (intentoId, clientId, empresa) => {
    const id = requiredText(intentoId, "intentoId", 24);
    const comercio = requiredText(clientId, "clientId", 128);
    const empresaStp = requiredText(empresa, "empresa", 15);
    if (!/^[a-f0-9]{24}$/i.test(id)) {
        const error = new Error("El identificador del intento no es válido.");
        error.status = 400;
        error.code = "STP_INVALID_ATTEMPT_ID";
        throw error;
    }
    const momento = obtenerFechaHoraIntento();
    return StpPennyTest.findOneAndUpdate({
        _id: id,
        clientId: comercio,
        status: "created",
        activeAttempt: true
    }, {
        $set: {
            status: "sending",
            empresa: empresaStp,
            dateAttemptPenny: momento.date,
            timeAttemptPenny: momento.time
        }
    }, {
        new: true,
        runValidators: true,
        writeConcern: {
            w: "majority"
        }
    });
};

/**
 * Coordina un penny test desde su registro hasta la respuesta inicial de STP.
 *
 * @param {Object} datos Contexto autorizado e información del beneficiario.
 * @returns {Promise<Object>} Estado actual del intento guardado.
 *
 * clientId debe provenir de la autenticación del backend.
 * Los datos del beneficiario deben pasar las validaciones del flujo de cuenta.
 * La misma solicitud debe conservar su idempotencyKey.
  */
export const iniciarPennyTestStp = async datos => {
    assertStpSubmissionEnvironment();
    const policy = datos.validationPolicy || await readBankProviderPolicy();
    if (policy.providers?.stp?.enabled !== true) {
        const error = new Error("La verificación bancaria no está disponible por el momento.");
        error.status = 503; error.code = "BANK_PROVIDER_DISABLED"; error.reconciliationRequired = false;
        throw error;
    }
    datos = { ...datos, validationPolicy: policy, validationParameters: datos.validationParameters || policy.providers.stp };
    await validarConfiguracionStp();
    const config = getStpConfig();

    // Comprueba el interruptor antes de crear documentos.
    if (!config.enabled) {
        const error = new Error("El envío de órdenes bancarias está deshabilitado.");
        error.status = 503;
        error.code = "STP_DISABLED";
        throw error;
    }
    const intento = await crearORecuperarIntentoStp(datos);

    // Un intento enviado o resuelto se devuelve sin volver a enviarlo.
    if (intento.status !== "created" || !intento.activeAttempt) {
        return intento;
    }

    // La cuenta y el rastreo proceden del intento persistido.
    const datosOrden = {
        claveRastreo: intento.claveRastreo,
        cuentaBeneficiario: intento.clabe,
        nombreBeneficiario: datos.nombreBeneficiario,
        rfcCurpBeneficiario: datos.rfcCurpBeneficiario,
        institucionContraparte: datos.institucionContraparte,
        referenciaNumerica: datos.referenciaNumerica,
        conceptoPago: datos.conceptoPago,
        latitud: datos.latitud,
        longitud: datos.longitud,
        monto: datos.monto
    };

    // Valida y firma antes de reservar el envío.
    // Si falla aquí, permanece created y se puede corregir usando la misma clave.
    let orden;
    try {
        orden = await prepararOrdenPennyTest(datosOrden);
    } catch (error) {
        // La firma o la validación fallaron antes del envío: no existe consumo bancario.
        error.reconciliationRequired = false;
        error.providerResponded = false;
        throw error;
    }
    const reservado = await reservarEnvioStp(String(intento._id), intento.clientId, orden.empresa);

    // Otra solicitud pudo reservarlo mientras preparábamos la firma.
    if (!reservado) {
        return StpPennyTest.findOne({
            _id: intento._id,
            clientId: intento.clientId
        });
    }
    try {
        // Este punto solo lo alcanza la solicitud que consiguió la reserva.
        const resultado = await enviarOrdenStp(orden, reservado.validationParameters || {});

        // Guarda el identificador sin reemplazar uno diferente.
        // Una notificación podría haberlo guardado antes de esta respuesta HTTP.
        const identificado = await StpPennyTest.findOneAndUpdate({
            _id: intento._id,
            clientId: intento.clientId,
            $or: [{
                stpOrderId: null
            }, {
                stpOrderId: resultado.stpOrderId
            }]
        }, {
            $set: {
                stpOrderId: resultado.stpOrderId
            }
        }, {
            new: true,
            runValidators: true,
            writeConcern: {
                w: "majority"
            }
        });
        if (!identificado) {
            const error = new Error("No fue posible asociar el identificador recibido al intento.");
            error.status = 409;
            error.code = "STP_ORDER_ID_CONFLICT";
            throw error;
        }

        // Solo avanza sending a registered.
        // Conserva estados posteriores que pudiera haber recibido por notificación.
        await StpPennyTest.updateOne({
            _id: intento._id,
            clientId: intento.clientId,
            status: "sending",
            stpOrderId: resultado.stpOrderId
        }, {
            $set: {
                status: "registered"
            }
        }, {
            runValidators: true,
            writeConcern: {
                w: "majority"
            }
        });
        return await StpPennyTest.findOne({
            _id: intento._id,
            clientId: intento.clientId
        });
    } catch (error) {
        // No se llegó a conectar: liberar solo esta orden, conservando evidencia técnica antes del respaldo.
        if (error.requestNotSentConfirmed === true) {
            await StpPennyTest.updateOne({ _id: intento._id, status: "sending" }, { $set: { status: "rejected", activeAttempt: false, lastErrorCode: error.code } });
            throw error;
        }
        // Un rechazo explícito de registro no equivale a un envío incierto ni se factura.
        if (error.code === "STP_REGISTRATION_ERROR") {
            await StpPennyTest.updateOne({
                _id: intento._id,
                status: "sending"
            }, {
                $set: {
                    status: "rejected",
                    activeAttempt: false,
                    lastErrorCode: error.code
                }
            });
            error.providerResponded = true;
            error.reconciliationRequired = false;
            throw error;
        }
        try {
            // Conserva el bloqueo del intento.
            // Tampoco reemplaza un estado posterior recibido por notificación.
            await StpPennyTest.updateOne({
                _id: intento._id,
                clientId: intento.clientId,
                status: "sending"
            }, {
                $set: {
                    status: "uncertain"
                }
            }, {
                runValidators: true,
                writeConcern: {
                    w: "majority"
                }
            });
        } catch {
            const stpPersistenceUnavailableError = new Error("No fue posible guardar el resultado. El intento requiere conciliación.");
            stpPersistenceUnavailableError.status = 503;
            stpPersistenceUnavailableError.code = "STP_PERSISTENCE_UNAVAILABLE";
            stpPersistenceUnavailableError.details = {
                intentoId: String(intento._id)
            };
            // Si MongoDB falla, la reserva previa permanece sin liberarse.
            throw stpPersistenceUnavailableError;
        }
        const reason = error instanceof Error && Number.isInteger(error.status) && typeof error.code === "string" ? error.code : "STP_PERSISTENCE_ERROR";
        const stpReconciliationRequiredError = new Error("El resultado del intento requiere consulta antes de permitir otro envío.");
        stpReconciliationRequiredError.status = 502;
        stpReconciliationRequiredError.code = "STP_RECONCILIATION_REQUIRED";
        stpReconciliationRequiredError.details = {
            intentoId: String(intento._id),
            reason: reason
        };
        throw stpReconciliationRequiredError;
    }
};

/**
 * Consulta un intento de penny test dentro del cliente y sitio indicados.
 *
 * @param {Object} datos Datos necesarios para localizar el intento.
 * @param {string} datos.intentoId Identificador del documento en MongoDB.
 * @param {string} datos.clientId Cliente obtenido de la autenticación.
 * @param {string} datos.websiteUsernameId Sitio autorizado para la solicitud.
 * @returns {Promise<Object>} Estado y referencias del intento.
  */
export const consultarEstadoPennyTestStp = async datos => {
    const intentoId = requiredText(datos?.intentoId, "intentoId", 24);
    const clientId = requiredText(datos?.clientId, "clientId", 128);
    const websiteUsernameId = requiredText(datos?.websiteUsernameId, "websiteUsernameId", 128);
    if (!/^[a-f0-9]{24}$/i.test(intentoId)) {
        const error = new Error("El identificador del intento no es válido.");
        error.status = 400;
        error.code = "STP_INVALID_ATTEMPT_ID";
        throw error;
    }

    // Los tres filtros impiden consultar un intento de otro cliente o sitio.
    const intento = await StpPennyTest.findOne({
        _id: intentoId,
        clientId: clientId,
        websiteUsernameId: websiteUsernameId
    }).lean();
    if (!intento) {
        const error = new Error("No se encontró el intento solicitado.");
        error.status = 404;
        error.code = "STP_ATTEMPT_NOT_FOUND";
        throw error;
    }

    // Devuelve únicamente los campos necesarios para mostrar el seguimiento.
    return {
        intentoId: String(intento._id),
        accountVerificationId: intento.accountVerificationId ? String(intento.accountVerificationId) : null,
        clabe: intento.clabe,
        claveRastreo: intento.claveRastreo,
        stpOrderId: intento.stpOrderId,
        amountCents: intento.amountCents,
        status: intento.status,
        activeAttempt: intento.activeAttempt,
        dateAttemptPenny: intento.dateAttemptPenny,
        timeAttemptPenny: intento.timeAttemptPenny,
        createdAt: intento.createdAt,
        updatedAt: intento.updatedAt
    };
};
