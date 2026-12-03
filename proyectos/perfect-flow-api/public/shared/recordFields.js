/** Combina registros en orden, conservando incluso claves propias como "__proto__".
 * @param {object[]} records Objetos de origen. El último valor de una clave tiene prioridad.
 * @returns {object} Registro independiente con las propiedades enumerables de los orígenes.
 */
export function mergeFields(records) {
    const fields = [];
    for (const record of records) {
        if (record == null) continue;
        for (const key of Reflect.ownKeys(Object(record))) {
            if (Object.prototype.propertyIsEnumerable.call(record, key)) {
                fields.push([key, record[key]]);
            }
        }
    }
    return Object.fromEntries(fields);
}
