import { ineCitizenIdFromOptional } from "./awsIdentity.service.js";

/** Adaptador REST de API Market. Solo servicios con contrato público comprobado. */
const origin = "https://apimarket.mx";
const clean = value => typeof value === "string" ? value.trim().toLocaleUpperCase("es-MX").slice(0, 500) : "";
const failure = (code, message, extra = {}) => Object.assign(new Error(message), { status: 503, code, ...extra });
const invalid = () => failure("IDENTITY_PROVIDER_RESPONSE_INVALID", "API Market no devolvió un resultado comprobable.");

export const isApiMarketConfigured = (env = process.env) =>
    env.APIMARKET_ENABLED === "true" && typeof env.APIMARKET_API_KEY === "string" && Boolean(env.APIMARKET_API_KEY.trim());

const isoDate = value => {
    const text = clean(value);
    const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text);
    const iso = match ? match[3] + "-" + match[2] + "-" + match[1] : text;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
    const date = new Date(iso + "T00:00:00Z");
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : "";
};

const request = async (pathname, query, body, timeoutSeconds, env, send) => {
    if (!isApiMarketConfigured(env)) throw failure("IDENTITY_PROVIDER_NOT_CONFIGURED", "API Market no configurado.", { requestNotSentConfirmed: true });
    const url = new URL(pathname, origin);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    let response;
    try {
        response = await send(url.toString(), {
            method: "POST",
            headers: { Authorization: "Bearer " + env.APIMARKET_API_KEY.trim(), Accept: "application/json",
                ...(body ? { "Content-Type": "application/json" } : {}) },
            ...(body ? { body: JSON.stringify(body) } : {}),
            signal: AbortSignal.timeout(timeoutSeconds * 1000), redirect: "error", cache: "no-store"
        });
    } catch (error) {
        // No repetir un POST ambiguo: puede haber consumido saldo.
        throw failure("IDENTITY_PROVIDER_UNAVAILABLE", "No se pudo confirmar la respuesta de API Market.", {
            requestNotSentConfirmed: ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED"].includes(error?.cause?.code || error?.code)
        });
    }
    if (!response?.ok) throw failure("IDENTITY_PROVIDER_UNAVAILABLE", "API Market no confirmó el servicio.");
    try { return await response.json(); }
    catch { throw invalid(); }
};

const reference = payload => typeof payload?.codigoValidacion === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(payload.codigoValidacion)
    ? payload.codigoValidacion : undefined;

const successfulEnvelope = payload => {
    if (payload?.success !== true || payload.status !== 200 || !payload.data || typeof payload.data !== "object" || Array.isArray(payload.data)) throw invalid();
    return payload.data;
};

/** Consulta datos fiscales SAT, no calcula un RFC local ni infiere la validez de un error HTTP. */
export const querySatRfcApiMarket = async (rfc, { env = process.env, send = fetch, timeoutSeconds = 20 } = {}) => {
    const payload = await request("/api/sat/grupo/obtener-datos", { rfc }, null, timeoutSeconds, env, send);
    // El SDK oficial documenta un objeto fiscal directo; se admite también su envoltura de éxito.
    const row = Object.hasOwn(payload || {}, "success") ? successfulEnvelope(payload) : payload;
    if (clean(row?.rfc) !== rfc || !clean(row?.nombreCompleto) || typeof row.puedeFacturar !== "boolean") throw invalid();
    // Una condición fiscal negativa no prueba que la identidad sea inexistente.
    if (row.puedeFacturar !== true) throw invalid();
    return { satValid: true, registeredName: clean(row.nombreCompleto), providerReference: reference(payload) };
};

export const readApiMarket = async (serviceId, input, timeoutSeconds, env, deps = {}) => {
    const send = deps.send || fetch;
    if (serviceId === "fiscal_rfc_validation") {
        const result = await querySatRfcApiMarket(input.rfc, { env, send, timeoutSeconds });
        return { checked: true, valid: result.satValid, registeredName: result.registeredName, providerReference: result.providerReference };
    }
    if (serviceId === "curp_renapo") {
        const payload = await request("/api/renapo/grupo/valida-curp", { curp: input.curp }, null, timeoutSeconds, env, send);
        const row = successfulEnvelope(payload);
        const birth = isoDate(row.fechaNacimiento);
        if (clean(row.curp) !== input.curp || !clean(row.nombres) || !clean(row.apellidoPaterno) || !birth) throw invalid();
        return { checked: true, valid: true, status: "CONFIRMADA", providerReference: reference(payload),
            officialCitizen: { curp: input.curp, nombres: clean(row.nombres), primerApellido: clean(row.apellidoPaterno),
                segundoApellido: clean(row.apellidoMaterno), fechaNacimiento: birth } };
    }
    if (!["ine_ocr_front", "ine_ocr_back"].includes(serviceId)) throw failure("IDENTITY_SERVICE_UNKNOWN", "Servicio no soportado por API Market.", { requestNotSentConfirmed: true });
    const payload = await request("/api/ai/v2/ocr-id", {}, {
        files: ["data:" + input.image.mimeType + ";base64," + input.image.bytes.toString("base64")]
    }, timeoutSeconds, env, send);
    const row = successfulEnvelope(payload);
    const ocr = row.ocr;
    const validations = Object.values(row.validations || {}).flat();
    // El OCR no acredita vigencia en Lista Nominal. Las discrepancias requieren revisión.
    if (row.document_type !== "ID" || clean(row.document_country) !== "MEXICO" ||
        !/VOTER CARD/i.test(row.document_name || row.document_description || "") || row.valid !== true ||
        !ocr || typeof ocr !== "object" || Array.isArray(ocr) ||
        validations.some(code => typeof code === "string" && /_mismatch$/.test(code))) throw invalid();
    if (serviceId === "ine_ocr_front") {
        const fields = { nombres: clean(ocr.Nombres), primer_apellido: clean(ocr.ApellidoPaterno),
            segundo_apellido: clean(ocr.ApellidoMaterno), fecha_nacimiento: isoDate(ocr.FechaNacimiento),
            curp: clean(ocr.Curp), vigencia: isoDate(ocr.FechaExpiracion || ocr.DateOfExpiry).slice(0, 4),
            domicilio: clean(ocr.Address) || null, clave_elector: clean(ocr.ClaveElector), sexo: clean(ocr.Sex) };
        if (!fields.nombres || !fields.primer_apellido || !fields.fecha_nacimiento || !fields.curp || !fields.vigencia) throw invalid();
        return { side: "front", fields, officialValidation: false, providerReference: reference(payload) };
    }
    const mrz = row.MRZ;
    const cic = clean(mrz?.fields?.DocumentNumber);
    const citizen = ineCitizenIdFromOptional("<<" + clean(mrz?.fields?.PersonalNumber));
    if (mrz?.valid !== true || !/^\d{9}$/.test(cic) || !citizen) throw invalid();
    return { side: "back", fields: { cic, id_ciudadano: citizen, documentNumber: cic, mrzDetected: true }, officialValidation: false, providerReference: reference(payload) };
};