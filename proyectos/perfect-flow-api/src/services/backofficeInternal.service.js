/**
 * Convierte el valor a texto con la normalización utilizada por el módulo.
  */

/** Reglas y operaciones compartidas de backofficeInternal. Los controladores conservan el contrato HTTP. */

/**
 * Comprueba el formato del identificador de comercio.
  */
export const validClientId = value => {
    return /^[A-Za-z0-9._:-]{1,120}$/.test(String(value ?? "").trim());
};
/**
 * Comprueba el formato del identificador de procesador recibido.
  */
export const validProcessor = value => {
    return /^[a-z0-9_-]{2,64}$/.test(String(value ?? "").trim());
};
/**
 * Comprueba el formato del identificador del operador administrativo.
  */
export const validOperator = value => {
    return /^[A-Za-z0-9@._:-]{3,120}$/.test(String(value ?? "").trim());
};
