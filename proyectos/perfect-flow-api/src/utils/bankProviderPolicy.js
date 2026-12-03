/** Reglas de la configuración bancaria. No lee secretos ni envía solicitudes. */
export const BANK_PROVIDERS = ["stp", "verificamex"];

/** Sin configuración guardada se conserva STP: 15 s, consulta cada 5 min y 29 días de conciliación. */
export const defaultBankProviderPolicy = () => ({
    version: 0,
    primaryProvider: "stp",
    fallbackEnabled: false,
    providers: {
        stp: {
            enabled: true,
            timeoutSeconds: 15,
            intervalSeconds: 300,
            observationMinutes: 41760
        },
        verificamex: {
            enabled: false,
            timeoutSeconds: 15,
            intervalSeconds: 5,
            observationMinutes: 30
        }
    }
});

/** Valida tipos, límites, principal activo y al menos un proveedor activo; también se ejecuta en el servidor. */
export const validateBankProviderPolicy = input => {
    const errors = [];
    if (!input || typeof input !== "object" || Array.isArray(input)) return ["La configuración debe ser un objeto."];
    if (!BANK_PROVIDERS.includes(input.primaryProvider)) errors.push("Selecciona un proveedor principal válido.");
    if (typeof input.fallbackEnabled !== "boolean") errors.push("El respaldo debe ser un valor booleano.");
    for (const provider of BANK_PROVIDERS) {
        const values = input.providers?.[provider];
        if (!values || typeof values.enabled !== "boolean") {
            errors.push(`Indica si ${provider} está activo.`);
            continue;
        }
        if (!Number.isInteger(values.timeoutSeconds) || values.timeoutSeconds < 1 || values.timeoutSeconds > 45) errors.push(`La espera de ${provider} debe estar entre 1 y 45 segundos.`);
        const minimumInterval = provider === "stp" ? 37 : 5;
        if (!Number.isInteger(values.intervalSeconds) || values.intervalSeconds < minimumInterval || values.intervalSeconds > 3600) errors.push(`El intervalo de ${provider} debe estar entre ${minimumInterval} y 3600 segundos.`);
        if (!Number.isInteger(values.observationMinutes) || values.observationMinutes < 1 || values.observationMinutes > 41760) errors.push(`La ventana de ${provider} debe estar entre 1 y 41760 minutos.`);
        if (values.intervalSeconds > values.observationMinutes * 60) errors.push(`El intervalo de ${provider} no puede superar su ventana.`);
    }
    const active = BANK_PROVIDERS.filter(provider => input.providers?.[provider]?.enabled === true);
    if (!active.length) errors.push("Debe quedar al menos un proveedor activo.");
    if (!active.includes(input.primaryProvider)) errors.push("El proveedor principal debe permanecer activo.");
    if (input.fallbackEnabled === true && active.length < 2) errors.push("Activa dos proveedores para habilitar el respaldo automático.");
    return errors;
};

/** Construye solo campos permitidos. No permite introducir costos, URLs o credenciales desde el navegador. */
export const pickBankProviderPolicy = input => {
    const providers = {};
    for (const provider of BANK_PROVIDERS) {
        const values = input.providers[provider];
        providers[provider] = {
            enabled: values.enabled,
            timeoutSeconds: values.timeoutSeconds,
            intervalSeconds: values.intervalSeconds,
            observationMinutes: values.observationMinutes
        };
    }
    return {
        primaryProvider: input.primaryProvider,
        fallbackEnabled: input.fallbackEnabled,
        providers
    };
};

/** Conserva el orden de la operación: un proveedor apagado nunca recibe una solicitud nueva. */
export const bankProviderOrder = policy => {
    const errors = validateBankProviderPolicy(policy);
    if (errors.length) {
        const error = new Error(errors[0]);
        error.status = 503;
        error.code = "BANK_PROVIDER_POLICY_INVALID";
        throw error;
    }
    const result = [policy.primaryProvider];
    if (policy.fallbackEnabled) result.push(...BANK_PROVIDERS.filter(provider => provider !== policy.primaryProvider && policy.providers[provider].enabled));
    return result;
};

/** El fallo debe acreditar que no se estableció la conexión. Timeout, HTTP 5xx y ECONNRESET siguen inciertos. */
export const confirmedConnectionNotSent = error => {
    const code = error?.cause?.code;
    return ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED"].includes(code);
};

/** Enumera cambios de forma estable y conserva false, cero y null sin ocultarlos. */
export const describeBankPolicyChanges = (before, after) => {
    const changes = [];
    for (const field of ["primaryProvider", "fallbackEnabled"]) {
        if (before[field] !== after[field]) changes.push({
            field,
            previous: before[field],
            current: after[field]
        });
    }
    for (const provider of BANK_PROVIDERS) {
        for (const field of ["enabled", "timeoutSeconds", "intervalSeconds", "observationMinutes"]) {
            const previous = before.providers[provider][field];
            const current = after.providers[provider][field];
            if (previous !== current) changes.push({
                field: `providers.${provider}.${field}`,
                previous,
                current
            });
        }
    }
    return changes;
};
