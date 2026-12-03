/** Transformación pura para la migración offline; conserva BSON, fechas, IDs y valores originales. */
export const renameIdentityFields = (value) => {
    if (value instanceof Array) return value.map(renameIdentityFields);
    if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype)
        return value;
    const result = {};
    for (const [key, item] of Object.entries(value)) {
        const renamed = key
            .split(".")
            .map((part) => (part === "webSiteId" ? "websiteUsernameId" : part))
            .join(".");
        if (
            key === "webSiteId" &&
            value.websiteUsernameId !== undefined &&
            String(value.websiteUsernameId) !== String(item)
        ) {
            throw new Error(
                "CUSTOMER_ID_CONFLICT: existen identificadores diferentes; resuelve el conflicto antes de migrar.",
            );
        }
        result[renamed] = renameIdentityFields(item);
    }
    return result;
};
/** Identifica documentos o definiciones de índice con la clave anterior, sin examinar valores sensibles. */
export const hasLegacyIdentity = (value) => {
    if (value instanceof Array) return value.some(hasLegacyIdentity);
    if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype)
        return false;
    return Object.entries(value).some(
        ([key, item]) => key.split(".").includes("webSiteId") || hasLegacyIdentity(item),
    );
};

/** Primera fase: añade el identificador nuevo y conserva el anterior mientras sus índices siguen activos. */
export const copyIdentityFields = (value) => {
    if (value instanceof Array) return value.map(copyIdentityFields);
    if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype)
        return value;
    const result = {};
    for (const [key, item] of Object.entries(value)) {
        result[key] = copyIdentityFields(item);
        if (key === "webSiteId") {
            if (
                value.websiteUsernameId !== undefined &&
                String(value.websiteUsernameId) !== String(item)
            )
                throw new Error("CUSTOMER_ID_CONFLICT");
            result.websiteUsernameId = copyIdentityFields(item);
        }
    }
    return result;
};
