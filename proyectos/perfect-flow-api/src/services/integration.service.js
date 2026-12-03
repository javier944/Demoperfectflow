/** Prepara los datos de integración que consumen los controladores de identidad y retiros. */
/** Normaliza la configuración y los datos de integración utilizados por la API. */

/** Reglas y operaciones compartidas de integration. Los controladores conservan el contrato HTTP. */
export const SESSION_MINUTES = 20;

/**
 * Normaliza el valor recibido para mantener comparaciones consistentes.
 */

/**
 * Comprueba si la vigencia de la sesión ha terminado.
 */
export const isExpired = session => {
    return session.expiresAt.getTime() <= Date.now();
};

/**
 * Crea la sesión de retiro con el contexto del cliente y las comprobaciones existentes.
 */
