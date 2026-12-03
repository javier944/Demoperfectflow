import { BANK_PROVIDERS } from "./bankProviderPolicy.js";

const value = input => typeof input === "string" ? input.trim() : "";

// El código STP instalado sólo contiene direcciones sandbox para registrar nuevas órdenes.
export const stpEnvironmentSupported = (env = process.env) => env.NODE_ENV !== "production";

/** Bloquea únicamente una orden nueva, no la conciliación del historial. */
export const assertStpSubmissionEnvironment = (env = process.env) => {
    if (stpEnvironmentSupported(env)) return;
    const error = new Error("STP no está disponible para nuevas órdenes en producción mientras use direcciones de pruebas.");
    error.status = 503;
    error.code = "STP_PRODUCTION_UNSUPPORTED";
    error.providerResponded = false;
    error.reconciliationRequired = false;
    throw error;
};

/** Indicadores locales; nunca abre archivos de llaves ni contacta al proveedor. */
export const getBankProviderConfiguration = (env = process.env) => {
    let institutions = false;
    try {
        const map = JSON.parse(value(env.STP_INSTITUTIONS_JSON) || "{}");
        institutions = map && !Array.isArray(map) && Object.entries(map).some(([prefix, institution]) =>
            /^\d{3}$/.test(prefix) && /^\d{5}$/.test(institution));
    } catch {}
    const latitude = value(env.STP_LATITUDE);
    const longitude = value(env.STP_LONGITUDE);
    const coordinates = Boolean(latitude && longitude && Number.isFinite(Number(latitude)) &&
        Number.isFinite(Number(longitude)) && Math.abs(Number(latitude)) <= 90 && Math.abs(Number(longitude)) <= 180);
    const company = value(env.STP_EMPRESA);
    const account = value(env.STP_CUENTA_ORDENANTE);
    const name = value(env.STP_NOMBRE_ORDENANTE);
    const fiscal = value(env.STP_RFC_CURP_ORDENANTE);
    return {
        stp: Boolean(company && company.length <= 15 && /^\d{18}$/.test(account) &&
            name && name.length <= 40 && fiscal && fiscal.length <= 18 && value(env.STP_PRIVATE_KEY_PATH) &&
            institutions && coordinates),
        stpEnvironmentEnabled: env.STP_ENABLED === "true",
        // Las direcciones STP del código actual son exclusivamente de pruebas.
        stpEnvironmentSupported: stpEnvironmentSupported(env),
        verificamex: Boolean(value(env.VERIFICAMEX_API_KEY)),
    };
};

/** Disponibilidad local para seleccionar, no una prueba de conectividad ni de saldo. */
export const bankProviderConfigured = (provider, config) => provider === "stp"
    ? config.stp && config.stpEnvironmentEnabled && config.stpEnvironmentSupported
    : provider === "verificamex" && config.verificamex;

/** Toda activación guardada debe tener los indicadores locales de los conectores activos. */
export const validateBankProviderActivation = (policy, config = getBankProviderConfiguration()) =>
    BANK_PROVIDERS.filter(provider => policy.providers?.[provider]?.enabled === true &&
        !bankProviderConfigured(provider, config)).map(provider =>
        provider === "stp"
            ? config.stpEnvironmentSupported === false
                ? "STP no puede habilitarse en producción mientras el conector use direcciones de pruebas."
                : "STP requiere configuración local completa y su interruptor de entorno activo."
            : "Verificamex requiere su credencial configurada en el entorno de esta API.");
