/** Carga sesiones vigentes dentro del comercio y distingue sesiones inexistentes de vencidas. */

import WithdrawalSession from "../models/WithdrawalSession.js";
import AccountVerificationSession from "../models/AccountVerificationSession.js";

/**
 * Busca una sesión válida y aplica sus comprobaciones de estado y vencimiento.
  */
export const loadSession = async (Model, sessionId, clientId = null, websiteUsernameId = null) => {
    if (typeof sessionId !== "string" || !/^[0-9a-f-]{36}$/i.test(sessionId)) {
        const error = new Error("Sesión no encontrada.");
        error.status = 404;
        error.code = "SESSION_NOT_FOUND";
        throw error;
    }
    const filter = {
        sessionId
    };
    if (clientId) {
        filter.clientId = clientId;
    }
    if (websiteUsernameId) {
        filter.websiteUsernameId = websiteUsernameId;
    }

    // El portal puede recibir una nueva dirección después de una revisión administrativa.
    if (Model === WithdrawalSession && !clientId) {
        delete filter.sessionId;
        filter.$or = [{
            portalKey: sessionId
        }, {
            sessionId,
            portalKey: null
        }];
    }
    const session = await Model.findOne(filter);
    if (!session) {
        const error = new Error("Sesión no encontrada.");
        error.status = 404;
        error.code = "SESSION_NOT_FOUND";
        throw error;
    }
    if (session.portalClosedAt) {
        const error = new Error("La sesión está cerrada. Abre una nueva desde el comercio.");
        error.status = 410;
        error.code = "SESSION_CLOSED";
        throw error;
    }
    if (session.expiresAt.getTime() <= Date.now()) {
        const error = new Error("La sesión expiró. Inicia una nueva sesión.");
        error.status = 410;
        error.code = "SESSION_EXPIRED";
        error.details = {
            status: "expired"
        };
        throw error;
    }
    return session;
};

/**
 * Consulta una sesión de retiro mediante el cargador compartido.
  */
export const withdrawalSession = (sessionId, clientId, websiteUsernameId) => {
    return loadSession(WithdrawalSession, sessionId, clientId, websiteUsernameId);
};

/**
 * Consulta una sesión bancaria mediante el cargador compartido.
  */
export const verificationSession = (sessionId, clientId, websiteUsernameId) => {
    return loadSession(AccountVerificationSession, sessionId, clientId, websiteUsernameId);
};
