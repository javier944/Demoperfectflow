import { compareNames } from "../utils/nameComparison.js";
import { generarRfc } from "./rfc.service.js";
import FiscalRfcValidation from "../models/FiscalRfcValidation.js";
import { assertVerificamexConfigured } from "./verificamex.service.js";
import { recordBillingEvent } from "./billingEvents.service.js";
import { inTransaction } from "../utils/mongoTransaction.js";

const failure = (status, code, message) => Object.assign(new Error(message), { status, code });

const providerFailure = (reason, startedAt, httpStatus = null) => Object.assign(
    failure(503, "RFC_PROVIDER_UNAVAILABLE", "No fue posible comprobar tu RFC en este momento. Intenta más tarde."),
    { fiscalDiagnostic: { reason, httpStatus, elapsedMs: Date.now() - startedAt } }
);

const httpFailureReason = status => ({
    401: "provider_authentication", 403: "provider_balance", 417: "provider_balance", 422: "provider_input", 429: "provider_rate_limit"
})[status] || (status >= 500 ? "provider_server_error" : "provider_http_error");

export const normalizeCapturedRfc = value => {
    const rfc = typeof value === "string" ? value.trim().toUpperCase() : "";
    if (!/^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/.test(rfc) || ["XAXX010101000", "XEXX010101000"].includes(rfc)) {
        throw failure(400, "INVALID_RFC", "Captura tu RFC personal completo de 13 caracteres.");
    }
    return rfc;
};

/** Consulta fiscal real al SAT por Verificamex. No reutiliza ni crea un Penny Test. */
export async function querySatRfc(rfc, send = fetch) {
    assertVerificamexConfigured();
    const startedAt = Date.now();
    let response;
    try {
        response = await send("https://api.verificamex.com/identity/v1/miscellaneous/sat/rfc-data/" + encodeURIComponent(rfc), {
            method: "GET", headers: { Accept: "application/json", Authorization: "Bearer " + process.env.VERIFICAMEX_API_KEY.trim() },
            signal: AbortSignal.timeout(30000), redirect: "error", cache: "no-store"
        });
    } catch (error) {
        throw providerFailure(["TimeoutError", "AbortError"].includes(error?.name) ? "request_timeout" : "request_network_error", startedAt);
    }
    if (!response?.ok) throw providerFailure(httpFailureReason(response?.status), startedAt, response?.status ?? null);
    let data;
    try { data = await response.json(); }
    catch (error) { throw providerFailure(["TimeoutError", "AbortError"].includes(error?.name) ? "request_timeout" : "response_not_json", startedAt, response.status); }
    const row = data?.rfc;
    if (!row || typeof row.valor !== "string" || typeof row.es_valido !== "boolean" ||
        row.es_valido && (typeof row.razon_social !== "string" || !row.razon_social.trim()))
        throw providerFailure("response_invalid_format", startedAt, response.status);
    if (row.valor.trim().toUpperCase() !== rfc)
        throw providerFailure("response_rfc_mismatch", startedAt, response.status);
    return { satValid: row.es_valido, registeredName: typeof row.razon_social === "string" ? row.razon_social.trim() : "" };
}

export const evaluateSatRfc = (rfc, identity, provider) => {
    const legalName = [identity.nombres, identity.apellidoPaterno, identity.apellidoMaterno].filter(Boolean).join(" ");
    const nameMatch = provider.satValid === true && compareNames(legalName, provider.registeredName).decision === "match";
    const birthDateMatch = rfc.slice(4, 10) === generarRfc(identity).rfcBase.slice(4, 10);
    return { ...provider, nameMatch, birthDateMatch,
        status: provider.satValid && nameMatch && birthDateMatch ? "verified" : "review" };
};

/** Un error del servicio no equivale a un RFC rechazado por el SAT. */
export const isDeferredFiscalFailure = row => row?.status === "unavailable" && [
    "provider_authentication", "provider_balance", "provider_rate_limit", "provider_server_error",
    "request_timeout", "request_network_error", "response_not_json", "response_invalid_format",
    "response_rfc_mismatch", "local_missing_configuration"
].includes(row.diagnostic?.reason);

const deferredFiscalError = () => failure(503, "RFC_PROVIDER_DEFERRED", "La consulta SAT quedó pendiente para tu próximo retiro.");

/** El resultado más reciente pertenece al mismo comercio, titular, referencia KYC e identidad vigente. */
export async function latestFiscalAttempt(owner, profile, mongoSession, model = FiscalRfcValidation, before = null) {
    if (!profile?.kycReferenceId || profile.webSiteKycStatus !== "verified") return null;
    const currentIdentityVersion = Number(profile.identityVersion || 0);
    const afterCorrection = profile.lastIdentityCorrectedAt ? new Date(profile.lastIdentityCorrectedAt) : null;
    const createdFilter = {};
    if (before) createdFilter.$lte = before;
    if (afterCorrection && Number.isFinite(afterCorrection.getTime())) createdFilter.$gte = afterCorrection;
    const query = model.find({
        ...owner,
        kycReferenceId: profile.kycReferenceId,
        ...(currentIdentityVersion > 0 ? { identityVersion: currentIdentityVersion } : {}),
        ...(Object.keys(createdFilter).length ? { createdAt: createdFilter } : {})
    })
        .select("sessionId rfc status diagnostic identityVersion createdAt checkedAt").sort({ createdAt: -1, _id: -1 }).limit(1);
    const rows = await (mongoSession ? query.session(mongoSession) : query).lean();
    return rows[0] || null;
}

/** Una consulta por RFC y retiro; no reintentar fallos ni reutilizar evidencias previas a una corrección de identidad. */
export async function validateCapturedRfc({ session, profile, verificationId, rfc, requestId }, { model = FiscalRfcValidation, query = querySatRfc } = {}) {
    const currentIdentityVersion = Number(profile.identityVersion || 0);
    const afterCorrection = profile.lastIdentityCorrectedAt ? new Date(profile.lastIdentityCorrectedAt) : null;
    const validAfterCorrection = Boolean(afterCorrection && Number.isFinite(afterCorrection.getTime()));
    const scope = { clientId: session.clientId, sessionId: session.sessionId, rfc };
    const existing = await model.findOne(scope).sort({ createdAt: -1, _id: -1 }).lean();
    if (existing) {
        const existingVersion = Number(existing.identityVersion || 0);
        const versionChanged = existingVersion !== currentIdentityVersion;
        const beforeCorrection = validAfterCorrection && existing.createdAt &&
            new Date(existing.createdAt).getTime() < afterCorrection.getTime();
        if (versionChanged || beforeCorrection) {
            // Jamás reaplicar una validación SAT anterior a una corrección de identidad.
            throw failure(409, "RFC_IDENTITY_CHANGED", "La identidad cambió tras una validación previa de este RFC. Inicia una nueva sesión.");
        }
        if (existing.kycReferenceId !== profile.kycReferenceId || existing.websiteUsernameId !== session.websiteUsernameId)
            throw failure(409, "RFC_IDENTITY_CHANGED", "La identidad cambió. Inicia una nueva sesión.");
        if (existing.status === "pending") throw failure(409, "RFC_VALIDATION_PENDING", "La validación ya se encuentra en proceso.");
        if (isDeferredFiscalFailure(existing)) throw deferredFiscalError();
        if (existing.status === "unavailable") throw failure(503, "RFC_PROVIDER_UNAVAILABLE", "No se pudo comprobar el RFC. Contacta a soporte.");
        return existing;
    }
    // Un fallo técnico de cualquier RFC en este retiro impide abrir nuevas consultas para la misma identidad.
    const failed = await model.find({ clientId: session.clientId, websiteUsernameId: session.websiteUsernameId,
        sessionId: session.sessionId, kycReferenceId: profile.kycReferenceId, status: "unavailable",
        ...(currentIdentityVersion > 0 ? { identityVersion: currentIdentityVersion } : {}),
        ...(validAfterCorrection ? { createdAt: { $gte: afterCorrection } } : {}) }).lean();
    if (failed.some(isDeferredFiscalFailure)) throw deferredFiscalError();
    if (rfc.slice(4, 10) !== generarRfc(profile.fiscalIdentity).rfcBase.slice(4, 10))
        throw failure(422, "RFC_DATE_MISMATCH", "El RFC no corresponde a los datos de identidad registrados.");
    if (await model.countDocuments({
        clientId: session.clientId, sessionId: session.sessionId,
        ...(currentIdentityVersion > 0 ? { identityVersion: currentIdentityVersion } : {}),
        ...(validAfterCorrection ? { createdAt: { $gte: afterCorrection } } : {})
    }) >= 3)
        throw failure(429, "RFC_ATTEMPTS_EXHAUSTED", "Se alcanzó el límite de consultas fiscales de esta sesión.");
    let record;
    try {
        record = await model.create({ ...scope, websiteUsernameId: session.websiteUsernameId, kycReferenceId: profile.kycReferenceId,
            identityVersion: currentIdentityVersion, verificationId, requestId, attempts: 1, status: "pending" });
    } catch (error) {
        if (error.code === 11000) throw failure(409, "RFC_VALIDATION_PENDING", "La validación ya se encuentra en proceso.");
        throw error;
    }
    let result;
    try {
        result = evaluateSatRfc(rfc, profile.fiscalIdentity, await query(rfc));
    } catch (error) {
        const diagnostic = error.fiscalDiagnostic || { reason: error.code === "VERIFICAMEX_NOT_CONFIGURED" ? "local_missing_configuration" : "local_evaluation_error", httpStatus: null };
        await model.updateOne({ _id: record._id, status: "pending" }, { $set: { status: "unavailable", checkedAt: new Date(), diagnostic } });
        console.warn("RFC_PROVIDER_DIAGNOSTIC", { requestId, ...diagnostic });
        if (isDeferredFiscalFailure({ status: "unavailable", diagnostic })) throw deferredFiscalError();
        throw error;
    }
    const checkedAt = new Date();
    // El proveedor cobra los datos entregados, incluso si el RFC no es válido.
    // Persiste la evidencia y el consumo juntos; una repetición no consulta ni factura de nuevo.
    await inTransaction(async mongoSession => {
        const saved = await model.updateOne(
            { _id: record._id, status: "pending" },
            { $set: { ...result, checkedAt } },
            { session: mongoSession }
        );
        if (saved.matchedCount !== 1) {
            throw failure(409, "RFC_VALIDATION_PENDING", "La validación cambió; consulta su estado.");
        }
        await recordBillingEvent({
            clientId: session.clientId,
            websiteUsernameId: session.websiteUsernameId,
            eventType: "fiscal_rfc_validation",
            referenceType: "fiscal_rfc_validation",
            referenceId: String(record._id),
            billingKey: "fiscal_rfc_validation:" + String(record._id),
            verificationSource: "verificamex_sat",
            providerStatus: result.satValid ? "VALID" : "INVALID",
            providerHttpStatus: 200
        }, mongoSession);
    });
    return { ...result, _id: record._id, rfc };
}