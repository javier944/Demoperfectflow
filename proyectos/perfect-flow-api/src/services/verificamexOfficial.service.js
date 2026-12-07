import { assertVerificamexConfigured } from "./verificamex.service.js";
import { confirmedConnectionNotSent } from "../utils/bankProviderPolicy.js";

const officialError = (status, code, message, extra = {}) =>
    Object.assign(new Error(message), { status, code, ...extra });

const postOfficial = async (endpoint, payload, timeoutSeconds = 25, send = fetch) => {
    try { assertVerificamexConfigured(); }
    catch (error) { error.requestNotSentConfirmed = true; throw error; }
    let response;
    try {
        response = await send("https://api.verificamex.com/identity/" + endpoint, {
            method: "POST",
            headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
                Authorization: "Bearer " + process.env.VERIFICAMEX_API_KEY.trim()
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout((timeoutSeconds || 25) * 1000),
            redirect: "error",
            cache: "no-store"
        });
    } catch (cause) {
        const notSent = confirmedConnectionNotSent(cause);
        const timeout = ["TimeoutError", "AbortError"].includes(cause?.name);
        throw officialError(
            503,
            notSent ? "VERIFICAMEX_OFFICIAL_NOT_SENT" : timeout ? "VERIFICAMEX_OFFICIAL_TIMEOUT" : "VERIFICAMEX_OFFICIAL_UNAVAILABLE",
            "No fue posible completar la consulta oficial con Verificamex.",
            { cause, requestNotSentConfirmed: notSent, timeout }
        );
    }
    if (!response?.ok) {
        throw officialError(
            503,
            "VERIFICAMEX_OFFICIAL_HTTP_ERROR",
            `Verificamex oficial respondió HTTP ${response?.status || "desconocido"}.`,
            { httpStatus: response?.status || null }
        );
    }
    try {
        return await response.json();
    } catch (cause) {
        throw officialError(503, "VERIFICAMEX_OFFICIAL_INVALID_RESPONSE", "Respuesta inválida de Verificamex oficial.", { cause });
    }
};

/** Consulta individual de vigencia del INE ante Lista Nominal usando CIC e ID ciudadano del reverso. */
export const validateIneNominalList = async ({ cic, idCiudadano }, { timeoutSeconds = 25, send = fetch } = {}) => {
    if (!/^\d{9}$/.test(cic || "") || !/^\d{9}$/.test(idCiudadano || "")) {
        return {
            checked: false,
            valid: false,
            reason: "INE_MRZ_INCOMPLETE",
            cic: cic || null,
            idCiudadano: idCiudadano || null
        };
    }
    const body = await postOfficial(
        "v1/scraping/ine",
        { model: "E", cic, id_citizen: idCiudadano },
        timeoutSeconds,
        send
    );
    const data = body?.data;
    const nominal = data?.ineNominalList;
    // Contrato documentado: no interpretar una respuesta genérica como vigencia oficial.
    if (data?.object !== "ine_validations" || typeof nominal?.status !== "boolean" || nominal.maintenance === true) {
        return { checked: false, valid: false, reason: "INE_NOMINAL_NOT_CONFIRMED", cic, idCiudadano };
    }
    const valid = data.status === true && nominal.status === true && String(nominal.data?.CIC || "") === cic;
    return { checked: true, valid, status: valid ? "VIGENTE" : "NO_CONFIRMADO", cic, idCiudadano };
};

/** Consulta individual de CURP ante RENAPO usando la CURP extraída del frente del INE. */
export const validateCurpRenapo = async ({ curp }, { timeoutSeconds = 25, send = fetch } = {}) => {
    const cleanCurp = typeof curp === "string" ? curp.trim().toUpperCase() : "";
    if (!/^[A-Z]{4}\d{6}[HMX][A-Z]{5}[A-Z0-9]\d$/.test(cleanCurp)) {
        return {
            checked: false,
            valid: false,
            reason: "INVALID_CURP_FORMAT",
            curp: cleanCurp || null
        };
    }
    const body = await postOfficial(
        "v1/scraping/renapo",
        { curp: cleanCurp },
        timeoutSeconds,
        send
    );
    const citizen = body?.data?.citizen;
    const upper = value => typeof value === "string" ? value.trim().toLocaleUpperCase("es-MX") : "";
    const matching = Array.isArray(citizen?.registros) ? citizen.registros.filter(record => upper(record?.curp) === cleanCurp) : [];
    const data = matching.length === 1 ? matching[0] : {};
    const valid = citizen?.status === true && citizen.codigo === 0 && matching.length === 1 &&
        Boolean(upper(data.nombres) && upper(data.primerApellido) && typeof data.fechaNacimiento === "string");
    return {
        checked: true,
        valid,
        curp: cleanCurp,
        nombres: upper(data.nombres),
        primerApellido: upper(data.primerApellido || data.primer_apellido || data.apellidoPaterno),
        segundoApellido: upper(data.segundoApellido || data.segundo_apellido || data.apellidoMaterno),
        fechaNacimiento: typeof data.fechaNacimiento === "string" ? data.fechaNacimiento : typeof data.fecha_nacimiento === "string" ? data.fecha_nacimiento : ""
    };
};
