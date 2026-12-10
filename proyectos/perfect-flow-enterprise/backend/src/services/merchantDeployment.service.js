import { listDeploymentAddresses, assertDeploymentAddresses } from "./deploymentAddresses.service.js";
import { validateAwsLivenessInstallation, validateInternalServicesInstallation } from "./installationEnvironment.service.js";
import { createHash } from "node:crypto";
import { MongoClient } from "mongodb";
import mongoose from "mongoose";
import MerchantDeployment from "../models/MerchantDeployment.js";
import MerchantCompany from "../models/MerchantCompany.js";
import { encryptBackofficeSecret, decryptBackofficeSecret } from "./backofficeSecrets.service.js";
import { verifyReportAccess, requireReportSource, forgetReportAccess } from "./reportAccess.service.js";
import { readUpstreamResponse } from "../utils/upstreamResponse.js";
import { AsyncLocalStorage } from "node:async_hooks";

export const deploymentEnvironment = () => process.env.NODE_ENV === "production" ? "production" : "development";
const controlled = (message, code, status = 400) => Object.assign(new Error(message), { code, status });
const validClientId = value => typeof value === "string" && /^[A-Za-z0-9._:-]{1,120}$/.test(value);
let registryInitialized = false;
export const initializeDeploymentRegistry = () => { registryInitialized = true; };
const context = new AsyncLocalStorage();
const pools = new Map();
const poolLimit = 12;
const poolIdleMs = 120000;

export function serviceOrigin(value) {
    if (typeof value !== "string" || value.length > 2048) throw controlled("URL de servicio inválida.", "INVALID_DEPLOYMENT_URL");
    let url;
    try { url = new URL(value); } catch { throw controlled("URL de servicio inválida.", "INVALID_DEPLOYMENT_URL"); }
    const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if (!(url.protocol === "https:" || url.protocol === "http:" && local) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw controlled("Usa HTTPS o HTTP loopback, sin rutas ni credenciales.", "INVALID_DEPLOYMENT_URL");
    return url.origin;
}

export function reportIdentity(uri, requireCredentials = true) {
    if (typeof uri !== "string" || uri.length > 4096 || !/^mongodb(?:\+srv)?:\/\/[^/]+\/[^/?]+/.test(uri)) throw controlled("La URI requiere una base explícita.", "INVALID_REPORT_URI");
    try {
        const client = new MongoClient(uri);
        const { dbName, srvHost, hosts, credentials } = client.options;
        if (!dbName || requireCredentials && !credentials?.username) throw new Error();
        const server = srvHost || hosts.map(host => String(host).toLowerCase()).sort().join(",");
        const identity = createHash("sha256").update(server.toLowerCase() + "/" + dbName).digest("hex");
        return { database: dbName, identity };
    } catch { throw controlled("La URI de reportes no es válida o no tiene credencial.", "INVALID_REPORT_URI"); }
}

const allowedLegacyClients = () => {
    try { return Object.keys(JSON.parse(process.env.BACKOFFICE_PROVISIONING_TARGETS_JSON || "{}")); }
    catch { return []; }
};

export const getDeploymentStatus = (clientId, record) => ({
    clientId, environment: deploymentEnvironment(), configured: Boolean(record),
    apiUrl: record?.apiUrl || null, apiPublicUrl: record?.apiPublicUrl || null, backofficeUrl: record?.backofficeUrl || null, backofficeOrigin: record?.backofficeOrigin || null,
    reportDatabase: record?.reportDatabase || null, backofficeDatabase: record?.backofficeDatabase || null, reportConfigured: Boolean(record?.reportingUri),
    infrastructureConfigured: Boolean(record?.infrastructureSecret), updatedAt: record?.updatedAt || null,
    awsLiveness: validateAwsLivenessInstallation({}, deploymentEnvironment(), record || {}),
    internalServices: validateInternalServicesInstallation({}, deploymentEnvironment(), record || {})
});

export const findDeployment = clientId => MerchantDeployment.findOne({ clientId, environment: deploymentEnvironment() }).lean();

/** Los destinos anteriores son explícitos; un nuevo comercio nunca hereda la URL de otro. */
export async function resolveDeployment(clientId) {
    if (!registryInitialized) return null;
    if (!clientId) {
        if (await MerchantDeployment.exists({ environment: deploymentEnvironment() }) || !process.env.PERFECT_FLOW_INTERNAL_URL && !process.env.PERFECT_FLOW_GLOBAL_READONLY_MONGO_URI) throw controlled("Selecciona un comercio para consultar su despliegue.", "DEPLOYMENT_CLIENT_REQUIRED");
        return null;
    }
    if (!validClientId(clientId)) throw controlled("Comercio inválido.", "INVALID_CLIENT_ID");
    const record = await findDeployment(clientId);
    if (record) return record;
    if (allowedLegacyClients().includes(clientId)) return null;
    throw controlled("Registra primero el despliegue independiente de este comercio.", "DEPLOYMENT_NOT_CONFIGURED", 503);
}

/** Enumera todos los comercios antes de consolidar; no omite silenciosamente una fuente faltante. */
export async function listReportClients() {
    if (!registryInitialized || !await MerchantDeployment.exists({ environment: deploymentEnvironment() })) return null;
    const companies = await MerchantCompany.find({}).select("clientId").lean();
    const ids = [...new Set(companies.map(company => company.clientId))];
    for (const id of ids) await resolveDeployment(id);
    return ids;
}
async function openReadPool(uri) {
    const connection = mongoose.createConnection();
    try {
        await connection.openUri(uri, { serverSelectionTimeoutMS: 5000, maxPoolSize: 4, minPoolSize: 0, autoIndex: false, autoCreate: false, maxIdleTimeMS: 60000 });
        await verifyReportAccess(connection, "URI individual de reportes");
        return connection;
    } catch {
        await connection.close().catch(() => {});
        throw controlled("No se pudo verificar la cuenta de solo lectura del despliegue.", "DEPLOYMENT_REPORT_CONNECTION_FAILED", 503);
    }
}

/** Comprueba el destino y la cuenta antes de guardar; no crea datos en bases operativas. */
export async function configureDeployment(clientId, input, operator) {
    if (!validClientId(clientId)) throw controlled("Comercio inválido.", "INVALID_CLIENT_ID");
    if (input.environment !== deploymentEnvironment()) throw controlled("El despliegue pertenece al entorno actual de Enterprise.", "DEPLOYMENT_ENVIRONMENT_MISMATCH");
    if (!await MerchantCompany.exists({ clientId, active: true })) throw controlled("Comercio no encontrado o inactivo.", "COMPANY_NOT_FOUND", 404);
    const previous = await findDeployment(clientId);
    const awsLiveness = validateAwsLivenessInstallation(input, input.environment, previous || {});
    const internalServices = validateInternalServicesInstallation(input, input.environment, previous || {});
    const apiUrl = serviceOrigin(input.apiUrl || previous?.apiUrl);
    if (previous && previous.apiUrl !== apiUrl && !input.infrastructureSecret) throw controlled("Una API nueva requiere su propia clave de infraestructura.", "DEPLOYMENT_SECRET_REQUIRED");
    const backofficeUrl = input.backofficeUrl ? serviceOrigin(input.backofficeUrl) : previous?.backofficeUrl;
    const apiPublicUrl = input.apiPublicUrl ? serviceOrigin(input.apiPublicUrl) : previous?.apiPublicUrl || apiUrl;
    const backofficeOrigin = input.backofficeOrigin ? serviceOrigin(input.backofficeOrigin) : previous?.backofficeOrigin;
    const addressKeys = assertDeploymentAddresses(clientId, input.environment, { apiUrl, apiPublicUrl, backofficeUrl, backofficeOrigin }, await listDeploymentAddresses(input.environment));
    const uri = input.reportingUri || (previous && decryptBackofficeSecret(previous.reportingUri));
    const secret = input.infrastructureSecret || (previous && decryptBackofficeSecret(previous.infrastructureSecret));
    if (typeof secret !== "string" || !/^[a-f0-9]{64}$/i.test(secret)) throw controlled("Configura la clave de infraestructura individual de 64 caracteres hexadecimales.", "INVALID_DEPLOYMENT_SECRET");
    const report = reportIdentity(uri);
    const backoffice = input.backofficeMongoUri ? reportIdentity(input.backofficeMongoUri) : previous?.backofficeIdentity ? { identity: previous.backofficeIdentity, database: previous.backofficeDatabase } : null;
    if (backoffice?.identity === report.identity) throw controlled("Backoffice requiere una base distinta de la API.", "DEPLOYMENT_DATABASE_CONFLICT");
    const legacyUri = process.env.PERFECT_FLOW_GLOBAL_READONLY_MONGO_URI;
    const legacyApi = process.env.PERFECT_FLOW_INTERNAL_URL;
    if (!allowedLegacyClients().includes(clientId) && (legacyApi && apiUrl === serviceOrigin(legacyApi) || legacyUri && reportIdentity(legacyUri, false).identity === report.identity)) throw controlled("El despliegue anterior no puede asignarse a un cliente nuevo.", "DEPLOYMENT_CONFLICT", 409);
    if (process.env.ENTERPRISE_MONGO_URI && reportIdentity(process.env.ENTERPRISE_MONGO_URI, false).identity === report.identity) throw controlled("La base operativa debe ser independiente de Enterprise.", "DEPLOYMENT_DATABASE_CONFLICT");
    if (process.env.LANDING_READONLY_MONGO_URI && reportIdentity(process.env.LANDING_READONLY_MONGO_URI, false).identity === report.identity) throw controlled("La base operativa debe ser independiente de Landing.", "DEPLOYMENT_DATABASE_CONFLICT");
    // Comprueba duplicados antes de abrir conexiones; los índices también protegen concurrencia.
    const alternatives = [{ apiUrl }, { reportIdentity: report.identity }, { backofficeIdentity: report.identity }];
    if (backoffice) {
        for (const corporate of [process.env.ENTERPRISE_MONGO_URI, process.env.LANDING_READONLY_MONGO_URI].filter(Boolean)) {
            if (reportIdentity(corporate, false).identity === backoffice.identity) throw controlled("La base de Backoffice debe ser independiente de la empresa.", "DEPLOYMENT_DATABASE_CONFLICT");
        }
        alternatives.push({ backofficeIdentity: backoffice.identity }, { reportIdentity: backoffice.identity });
    }
    if (backofficeUrl) alternatives.push({ backofficeUrl });
    if (await MerchantDeployment.exists({ environment: input.environment, clientId: { $ne: clientId }, $or: alternatives })) throw controlled("El destino ya pertenece a otro comercio.", "DEPLOYMENT_CONFLICT", 409);
    const connection = await openReadPool(uri);
    forgetReportAccess(connection);
    await connection.close();
    let bridge;
    try {
        const response = await fetch(apiUrl + "/internal/backoffice/connection", { headers: { "X-Backoffice-Secret": secret }, redirect: "error", signal: AbortSignal.timeout(8000) });
        bridge = await readUpstreamResponse(response, "API del comercio");
    } catch { throw controlled("No se pudo comprobar la API y su clave de infraestructura.", "DEPLOYMENT_API_CONNECTION_FAILED", 503); }
    if (bridge.code !== "BRIDGE_CONNECTED" || bridge.data?.scope !== "infrastructure") throw controlled("La clave no corresponde al canal de infraestructura.", "DEPLOYMENT_API_CONNECTION_FAILED", 503);
    if (bridge.data.databaseIdentity !== report.identity) throw controlled("La API y la URI de reportes no corresponden a la misma base operativa.", "DEPLOYMENT_DATABASE_MISMATCH", 409);
    if (bridge.data.deploymentClientId !== clientId && !(allowedLegacyClients().includes(clientId) && !bridge.data.deploymentClientId && legacyApi && apiUrl === serviceOrigin(legacyApi))) throw controlled("Configura PERFECT_FLOW_DEPLOYMENT_CLIENT_ID con este comercio en su API.", "DEPLOYMENT_CLIENT_MISMATCH", 409);
    const now = new Date();
    const values = { apiUrl, apiPublicUrl, addressKeys, ...(backofficeUrl ? { backofficeUrl } : {}), ...(backofficeOrigin ? { backofficeOrigin } : {}), reportDatabase: report.database, reportIdentity: report.identity, ...(backoffice ? { backofficeIdentity: backoffice.identity, backofficeDatabase: backoffice.database } : {}), reportingUri: encryptBackofficeSecret(uri), infrastructureSecret: encryptBackofficeSecret(secret), ...awsLiveness, ...internalServices, updatedAt: now, updatedBy: operator };
    const record = await MerchantDeployment.findOneAndUpdate({ clientId, environment: input.environment }, { $set: values, $setOnInsert: { createdAt: now, clientId, environment: input.environment } }, { upsert: true, new: true, runValidators: true }).lean();
    await closeIdlePools(true);
    return getDeploymentStatus(clientId, record);
}

/** El pool se presta por solicitud y se cierra solo cuando deja de utilizarse. */
async function closeIdlePools(force = false) {
    const now = Date.now();
    const candidates = [...pools.entries()].filter(([, value]) => value.users === 0).sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    for (const [key, entry] of candidates) {
        if (!force && now - entry.lastUsed < poolIdleMs && pools.size < poolLimit) continue;
        pools.delete(key);
        const connection = await entry.connection.catch(() => null);
        if (connection) { forgetReportAccess(connection); await connection.close().catch(() => {}); }
    }
}

async function acquire(record) {
    const key = record.clientId + ":" + record.environment + ":" + String(record.updatedAt);
    let entry = pools.get(key);
    if (!entry) {
        await closeIdlePools();
        entry = pools.get(key);
        if (!entry) {
            if (pools.size >= poolLimit) throw controlled("Hay muchas fuentes de reportes ocupadas; vuelve a consultar.", "REPORT_POOL_BUSY", 503);
            entry = { users: 0, lastUsed: Date.now(), connection: openReadPool(decryptBackofficeSecret(record.reportingUri)) };
            pools.set(key, entry);
        }
    }
    entry.users++;
    try {
        const connection = await entry.connection;
        requireReportSource(connection);
        return { connection, release: () => { entry.users--; entry.lastUsed = Date.now(); } };
    } catch (error) {
        entry.users--;
        if (!entry.users) { pools.delete(key); const c = await entry.connection.catch(() => null); if (c) await c.close().catch(() => {}); }
        throw error;
    }
}

export async function withClientReportSource(clientId, operation) {
    if (context.getStore() && context.getStore().clientId === clientId) return operation();
    const record = await resolveDeployment(clientId);
    if (!record) return context.run({ clientId, connection: null }, operation);
    const lease = await acquire(record);
    try { return await context.run({ clientId, connection: lease.connection }, operation); }
    finally { lease.release(); }
}

export function reportModel(model) {
    const connection = context.getStore()?.connection;
    return connection ? connection.models[model.modelName] || connection.model(model.modelName, model.schema, model.collection.name) : model;
}

export async function closeDeploymentPools() {
    await closeIdlePools(true);
    registryInitialized = false;
}
