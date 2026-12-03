import MerchantDeployment from "../models/MerchantDeployment.js";

const fields = ["apiUrl", "apiPublicUrl", "backofficeUrl", "backofficeOrigin"];
const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const corporatePorts = [3000, 3001, 4010, 5501, 8080, 8090];
const conflict = message => Object.assign(new Error(message), { status: 409, code: "DEPLOYMENT_CONFLICT" });

/** En local localhost, 127.0.0.1 y ::1 representan el mismo puerto; en hosting importa el origen. */
export function addressKey(value) {
    if (!value) return null;
    try {
        const url = new URL(value);
        if (localHosts.has(url.hostname)) return "local:" + (url.port || (url.protocol === "https:" ? "443" : "80"));
        return "origin:" + url.origin;
    } catch { return null; }
}

const localPort = value => {
    const key = addressKey(value);
    return key?.startsWith("local:") ? Number(key.slice(6)) : null;
};

const localOrigins = (api, backoffice, frontend) => ({
    apiUrl: "http://127.0.0.1:" + api,
    apiPublicUrl: "http://127.0.0.1:" + api,
    backofficeUrl: "http://127.0.0.1:" + backoffice,
    backofficeOrigin: "http://localhost:" + frontend
});

/** Los registros antiguos no guardaban la URL del frontend; reconocemos las dos instalaciones iniciales. */
const legacyFrontend = record => {
    const port = localPort(record.backofficeUrl);
    if (port === 4001) return "http://localhost:8081";
    if (port === 4101) return "http://localhost:8083";
    return null;
};

export const deploymentAddressKeys = addresses => [...new Set(fields.map(field => addressKey(addresses[field])).filter(Boolean))];

const recordKeys = record => [...new Set([
    ...deploymentAddressKeys({ ...record, backofficeOrigin: record.backofficeOrigin || legacyFrontend(record) }),
    ...(record.addressKeys || [])
])];

const corporateKeys = (environment, env) => {
    const keys = [env.FRONTEND_ORIGIN, env.LANDING_ORIGIN, env.LANDING_PORTAL_API_URL].map(addressKey).filter(Boolean);
    if (environment === "development") keys.push(...[...corporatePorts, Number(env.PORT || 4010)].map(port => "local:" + port));
    return new Set(keys);
};

export async function listDeploymentAddresses(environment, model = MerchantDeployment) {
    return model.find({ environment }).select("clientId apiUrl apiPublicUrl backofficeUrl backofficeOrigin addressKeys reportIdentity backofficeIdentity").lean();
}

function firstFree(used, from, to, pair = false) {
    for (let port = from; port <= to; port += pair ? 2 : 1) {
        if (!used.has("local:" + port) && (!pair || !used.has("local:" + (port + 1)))) return port;
    }
    throw conflict("No quedan direcciones locales disponibles en el rango de aprovisionamiento.");
}

export function suggestDeploymentAddresses(clientId, environment, records = [], env = process.env) {
    const own = records.find(row => row.clientId === clientId);
    const registered = own && {
        apiUrl: own.apiUrl || "",
        apiPublicUrl: own.apiPublicUrl || own.apiUrl || "",
        backofficeUrl: own.backofficeUrl || "",
        backofficeOrigin: own.backofficeOrigin || legacyFrontend(own) || ""
    };
    if (environment !== "development") return {
        clientId, environment, source: own ? "registered" : "manual",
        addresses: { ...(registered || { apiUrl: "", apiPublicUrl: "", backofficeUrl: "", backofficeOrigin: "" }), enterpriseUrl: "" }
    };

    const enterpriseUrl = "http://127.0.0.1:" + (Number(env.PORT) || 4010);
    if (registered && fields.every(field => registered[field])) return { clientId, environment, source: "registered", addresses: { ...registered, enterpriseUrl } };
    const used = corporateKeys(environment, env);
    for (const record of records) if (record.clientId !== clientId) for (const key of recordKeys(record)) used.add(key);
    if (own) for (const key of recordKeys(own)) used.add(key);
    // Los puertos iniciales permanecen reservados para sus propietarios, aunque aún no estén activos.
    if (clientId !== "1") for (const port of [4100, 4101, 8083]) used.add("local:" + port);
    if (clientId !== "2") for (const port of [4000, 4001, 8081]) used.add("local:" + port);
    const preferredApi = clientId === "1" ? 4100 : clientId === "2" ? 4000 : null;
    const preferredFrontend = clientId === "1" ? 8083 : clientId === "2" ? 8081 : null;
    const free = port => !used.has("local:" + port);
    const api = preferredApi && free(preferredApi) && free(preferredApi + 1) ? preferredApi : firstFree(used, 4200, 7998, true);
    const frontend = preferredFrontend && free(preferredFrontend) ? preferredFrontend : firstFree(used, 8084, 9999);
    const generated = localOrigins(api, api + 1, frontend);
    const addresses = Object.fromEntries(fields.map(field => [field, registered?.[field] || generated[field]]));
    // Un registro legado puede carecer de Backoffice o de su frontend: sólo completamos los campos vacíos.
    return { clientId, environment, source: own ? "registered" : "suggested",
        addresses: { ...addresses, enterpriseUrl } };
}

export function assertDeploymentAddresses(clientId, environment, addresses, records, env = process.env) {
    const api = new Set([addressKey(addresses.apiUrl), addressKey(addresses.apiPublicUrl)].filter(Boolean));
    const backoffice = new Set([addressKey(addresses.backofficeUrl), addressKey(addresses.backofficeOrigin)].filter(Boolean));
    if ([...api].some(key => backoffice.has(key))) throw conflict("La API y Backoffice requieren direcciones independientes.");
    const corporate = corporateKeys(environment, env);
    const requested = deploymentAddressKeys(addresses);
    if (requested.some(key => corporate.has(key))) throw conflict("Una de las direcciones está reservada para un servicio corporativo.");
    for (const record of records) {
        if (record.clientId === clientId) continue;
        const keys = new Set(recordKeys(record));
        for (const field of fields) if (addressKey(addresses[field]) && keys.has(addressKey(addresses[field])))
            throw conflict("La dirección " + addresses[field] + " ya pertenece al comercio " + record.clientId + ". Selecciona las direcciones sugeridas.");
    }
    return requested;
}
