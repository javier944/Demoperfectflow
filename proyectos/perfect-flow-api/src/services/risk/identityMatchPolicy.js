/** Modo nominal por comercio. No sustituye controles de identidad ni autoriza retiros por similitud. */
export const IDENTITY_MATCH_MODES = Object.freeze(["strict", "balanced", "flexible"]);
export const DEFAULT_IDENTITY_MATCH_MODE = "balanced";

/** Valida un cambio administrativo; sólo omitir el campo es compatible con clientes antiguos. */
export const normalizeIdentityMatchMode = value => {
    if (value === undefined) return DEFAULT_IDENTITY_MATCH_MODE;
    if (!IDENTITY_MATCH_MODES.includes(value)) {
        throw Object.assign(new Error("Selecciona un modo de coincidencia de identidad válido."), {
            status: 400,
            code: "INVALID_IDENTITY_MATCH_MODE"
        });
    }
    return value;
};

/** Ante una configuración almacenada inválida no se habilita una resolución automática. */
export const resolveIdentityMatchMode = value =>
    value === undefined ? DEFAULT_IDENTITY_MATCH_MODE :
        IDENTITY_MATCH_MODES.includes(value) ? value : "strict";
