/**
 * Validación matemática de 3 vías para INE mexicano (CURP RENAPO módulo 10,
 * dígitos verificadores ICAO-9303 del MRZ y cruce determinista frente <-> reverso <-> CURP)
 * y constructor del contrato uniforme orientado a datos del OCR.
 * Nunca adivina ni inventa caracteres faltantes.
 */
import { isValidCurpCheckDigit, birthDateFromCurp } from "../services/awsIdentity.service.js";
import { compareNames } from "./nameComparison.js";
import { generarRfc } from "../services/rfc.service.js";

const ICAO_WEIGHTS = [7, 3, 1];
const cleanUpper = value =>
    typeof value === "string" ? value.trim().replace(/\s+/g, " ").normalize("NFC").toLocaleUpperCase("es-MX") : "";
const cleanCompact = value =>
    typeof value === "string"
        ? value.normalize("NFKD").replace(/\p{M}+/gu, "").toUpperCase().replace(/[^A-Z0-9<]/g, "")
        : "";

/** Calcula el dígito verificador ICAO-9303 módulo 10 con pesos 7-3-1. */
export function computeIcaoCheckDigit(input) {
    if (typeof input !== "string" || !input.length) return null;
    let sum = 0;
    for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        let val;
        if (ch === "<") val = 0;
        else if (ch >= "0" && ch <= "9") val = ch.charCodeAt(0) - 48;
        else if (ch >= "A" && ch <= "Z") val = ch.charCodeAt(0) - 55;
        else return null;
        sum += val * ICAO_WEIGHTS[i % 3];
    }
    return sum % 10;
}

function parseMrzDateIso(yymmdd, { isExpiry = false, now = new Date() } = {}) {
    if (!/^\d{6}$/.test(yymmdd || "")) return "";
    const yy = Number(yymmdd.slice(0, 2));
    const mm = Number(yymmdd.slice(2, 4));
    const dd = Number(yymmdd.slice(4, 6));
    if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return "";
    const currentYear = now.getUTCFullYear();
    let year;
    if (isExpiry) {
        year = 2000 + yy;
    } else {
        const currentYY = currentYear % 100;
        year = yy > currentYY ? 1900 + yy : 2000 + yy;
        if (year > currentYear - 14) year -= 100;
    }
    const check = new Date(Date.UTC(year, mm - 1, dd));
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== mm - 1 || check.getUTCDate() !== dd) return "";
    return `${String(year).padStart(4, "0")}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

function parseMrzLine3Names(line3Raw) {
    const compact = cleanCompact(line3Raw);
    if (!compact || !compact.includes("<<") || !/^[A-Z<]{6,36}$/.test(compact)) return null;
    const [surnamePart, givenPart] = compact.split("<<");
    const surnames = (surnamePart || "").split("<").filter(Boolean);
    const givens = (givenPart || "").split("<").filter(Boolean);
    if (!surnames.length || !givens.length) return null;
    const primerApellido = surnames[0] || "";
    const segundoApellido = surnames.slice(1).join(" ");
    const nombres = givens.join(" ");
    const fullName = [nombres, primerApellido, segundoApellido].filter(Boolean).join(" ");
    return { nombres, primerApellido, segundoApellido, fullName };
}

/**
 * Valida dígitos verificadores ICAO-9303 de las líneas MRZ del INE mexicano (TD1, 3 líneas x 30 caracteres):
 * - Línea 1: IDMEX<CIC 9 dígitos><check1><<...
 * - Línea 2: <YYMMDD><checkDob><sexo><YYMMDD><checkExp>MEX...<checkComposite>
 * - Línea 3: APELLIDO1<APELLIDO2<<NOMBRES<<<
 */
export function validateIneMrzCheckDigits(mrzLines = [], now = new Date()) {
    const list = Array.isArray(mrzLines) ? mrzLines.map(cleanCompact).filter(Boolean) : [];
    const line1 = list.find(line => /^IDMEX\d{10}<<\d{13}$/.test(line)) || "";
    const line2 = list.find(line => /^\d{7}[HMFX<]\d{7}MEX[A-Z0-9<]{11,}$/.test(line)) || "";
    const line3 = list.find(line => line !== line1 && line !== line2 && /^[A-Z<]{6,36}$/.test(line) && line.includes("<<")) || "";

    let cic = null;
    let idCiudadano = null;
    let cicCheckValid = null;
    if (line1) {
        const cic9 = line1.slice(5, 14);
        const cicCheck = Number(line1[14]);
        const expected = computeIcaoCheckDigit(cic9);
        cicCheckValid = expected !== null && expected === cicCheck;
        cic = cic9;
        idCiudadano = line1.slice(-9);
    }

    let birthCheckValid = null;
    let expiryCheckValid = null;
    let compositeCheckValid = null;
    let mrzBirthYYMMDD = null;
    let mrzBirthIso = null;
    let mrzExpiryYear = null;
    if (line2) {
        const dob6 = line2.slice(0, 6);
        const dobCheck = Number(line2[6]);
        const exp6 = line2.slice(8, 14);
        const expCheck = Number(line2[14]);
        birthCheckValid = computeIcaoCheckDigit(dob6) === dobCheck;
        expiryCheckValid = computeIcaoCheckDigit(exp6) === expCheck;
        mrzBirthYYMMDD = dob6;
        mrzBirthIso = parseMrzDateIso(dob6, { isExpiry: false, now }) || null;
        const expIso = parseMrzDateIso(exp6, { isExpiry: true, now });
        mrzExpiryYear = expIso ? Number(expIso.slice(0, 4)) : null;

        // Dígito compuesto final en TD1 (30 chars): concatena campos posicionales de línea 1 (5..29) + línea 2 (0..6, 8..14, 18..28).
        if (line1.length === 30 && line2.length === 30 && /^\d$/.test(line2[29])) {
            const compositeSource = line1.slice(5, 30) + line2.slice(0, 7) + line2.slice(8, 15) + line2.slice(18, 29);
            compositeCheckValid = computeIcaoCheckDigit(compositeSource) === Number(line2[29]);
        }
    }

    const mrzNames = line3 ? parseMrzLine3Names(line3) : null;
    const checks = [cicCheckValid, birthCheckValid, expiryCheckValid, compositeCheckValid].filter(v => v !== null);
    const mrzCheckDigitsValid = checks.length > 0 && checks.every(v => v === true);

    return {
        detected: Boolean(line1 || line2),
        line1Present: Boolean(line1),
        line2Present: Boolean(line2),
        line3Present: Boolean(line3),
        cic,
        idCiudadano,
        cicCheckValid,
        birthCheckValid,
        expiryCheckValid,
        compositeCheckValid,
        mrzCheckDigitsValid,
        mrzBirthYYMMDD,
        mrzBirthIso,
        mrzExpiryYear,
        mrzNames,
        line3Raw: line3 || null
    };
}

/** Comprueba truncamiento determinista ICAO TD1 (30 caracteres) en nombres largos de la linea 3 del MRZ. */
function matchesMrzLine3Truncated(front, line3Raw) {
    const line3 = cleanCompact(line3Raw).replace(/<+$/, "");
    if (!line3 || line3.length < 24) return false;
    const tokensOf = value => String(value || "")
        .normalize("NFKD").replace(/\p{M}+/gu, "").toUpperCase()
        .replace(/[^A-Z\s]/g, " ").trim().split(/\s+/).filter(Boolean);
    const p1 = tokensOf(front?.primer_apellido || front?.primerApellido);
    const p2 = tokensOf(front?.segundo_apellido || front?.segundoApellido);
    const nom = tokensOf(front?.nombres);
    if (!p1.length || !nom.length) return false;
    const expectedFull = `${[...p1, ...p2].join("<")}<<${nom.join("<")}`;
    if (expectedFull.length <= 30) return false;
    const expected30 = expectedFull.slice(0, 30).replace(/<+$/, "");
    return expected30 === line3;
}

/**
 * Cruce determinista de 3 vías:
 * 1) CURP RENAPO módulo 10 y consistencia CURP <-> fecha de nacimiento frontal
 * 2) Dígitos verificadores ICAO-9303 del MRZ (cuando existe reverso)
 * 3) Cruce frente <-> reverso (fecha nacimiento, vigencia y nombre MRZ línea 3)
 */
export function crossValidateIneSides({ front = null, back = null, now = new Date() } = {}) {
    const discrepancies = [];
    const curp = cleanUpper(front?.curp || "").replace(/[^A-Z0-9]/g, "");
    const frontBirth = cleanUpper(front?.fecha_nacimiento || front?.fechaNacimiento || "");
    const frontExpiry = Number(front?.vigencia);
    const frontFullName = [
        front?.nombres,
        front?.primer_apellido || front?.primerApellido,
        front?.segundo_apellido || front?.segundoApellido
    ].map(cleanUpper).filter(Boolean).join(" ");

    const curpCheckDigit = curp ? isValidCurpCheckDigit(curp) : null;
    if (curp && curpCheckDigit === false) discrepancies.push("curp_check_digit");

    const curpBirthIso = curp && curpCheckDigit ? birthDateFromCurp(curp) : "";
    let curpFrontBirthMatch = null;
    if (curpBirthIso && /^\d{4}-\d{2}-\d{2}$/.test(frontBirth)) {
        curpFrontBirthMatch = curpBirthIso === frontBirth;
        if (!curpFrontBirthMatch) discrepancies.push("curp_birth_date_mismatch");
    }

    const mrzInfo = back?.mrzValidation
        || (Array.isArray(back?.mrzLines) && back.mrzLines.length ? validateIneMrzCheckDigits(back.mrzLines, now) : null);
    const mrzCheckDigits = mrzInfo?.detected ? mrzInfo.mrzCheckDigitsValid : null;
    if (mrzCheckDigits === false) discrepancies.push("mrz_check_digits");

    const backBirthYYMMDD = back?.documentConsistency?.birthDateYYMMDD || mrzInfo?.mrzBirthYYMMDD || null;
    let cruceFrenteReverso = null;
    const crossChecks = [];

    if (backBirthYYMMDD && /^\d{4}-\d{2}-\d{2}$/.test(frontBirth)) {
        const frontYYMMDD = frontBirth.slice(2, 4) + frontBirth.slice(5, 7) + frontBirth.slice(8, 10);
        const ok = frontYYMMDD === backBirthYYMMDD;
        crossChecks.push(ok);
        if (!ok) discrepancies.push("front_back_birth_date_mismatch");
    }
    if (backBirthYYMMDD && curp && curp.length === 18) {
        const ok = curp.slice(4, 10) === backBirthYYMMDD;
        crossChecks.push(ok);
        if (!ok) discrepancies.push("curp_back_birth_date_mismatch");
    }
    if (Number.isInteger(frontExpiry) && Number.isInteger(mrzInfo?.mrzExpiryYear)) {
        const ok = frontExpiry === mrzInfo.mrzExpiryYear;
        crossChecks.push(ok);
        if (!ok) discrepancies.push("front_back_expiry_mismatch");
    }
    if (frontFullName && mrzInfo?.mrzNames?.fullName) {
        const nameCmp = compareNames(frontFullName, mrzInfo.mrzNames.fullName);
        const ok = nameCmp.decision === "match" || matchesMrzLine3Truncated(front, mrzInfo.line3Raw);
        crossChecks.push(ok);
        if (!ok) discrepancies.push("front_back_name_mismatch");
    }

    if (crossChecks.length) {
        cruceFrenteReverso = crossChecks.every(Boolean);
    }

    return {
        curpCheckDigit,
        curpFrontBirthMatch,
        mrzCheckDigits,
        cruceFrenteReverso,
        passed: discrepancies.length === 0 &&
            (curpCheckDigit !== false) &&
            (mrzCheckDigits !== false) &&
            (cruceFrenteReverso !== false),
        discrepancies
    };
}

/**
 * Construye el contrato uniforme orientado a datos del OCR (sin exponer proveedores
 * ni reducir la respuesta al estatus técnico de la imagen).
 */
export function buildStructuredOcrPayload({
    side = "front",
    fields = {},
    confidenceByField = {},
    validations = {},
    profile = null,
    bank = null,
    mrzLines = null
} = {}) {
    const nombres = cleanUpper(fields.nombres || "") || null;
    const primerApellido = cleanUpper(fields.primer_apellido || fields.primerApellido || "") || null;
    const segundoApellido = cleanUpper(fields.segundo_apellido || fields.segundoApellido || "") || null;
    const curp = cleanUpper(fields.curp || "").replace(/[^A-Z0-9]/g, "") || null;
    const fechaNacimiento = cleanUpper(fields.fecha_nacimiento || fields.fechaNacimiento || "") || null;
    const vigencia = fields.vigencia !== undefined && fields.vigencia !== null && fields.vigencia !== ""
        ? Number(fields.vigencia) || String(fields.vigencia) : null;
    const domicilio = cleanUpper(fields.domicilio || "") || null;
    const cic = cleanUpper(fields.cic || "").replace(/\D/g, "") || null;
    const idCiudadano = cleanUpper(fields.id_ciudadano || fields.idCiudadano || "").replace(/\D/g, "") || null;

    const datos = side === "back"
        ? {
            cic,
            idCiudadano,
            mrzDetectado: Boolean(fields.mrzDetected || (Array.isArray(mrzLines) && mrzLines.length > 0))
        }
        : {
            nombres,
            primerApellido,
            segundoApellido,
            curp,
            fechaNacimiento,
            vigencia,
            domicilio
        };

    const normConf = value => Number.isFinite(value) ? Number(Math.max(0, Math.min(1, value > 1 ? value / 100 : value)).toFixed(4)) : null;
    const confianzaPorCampo = {};
    for (const [key, val] of Object.entries(confidenceByField || {})) {
        const c = normConf(val);
        if (c !== null) confianzaPorCampo[key] = c;
    }

    const camposConInconsistencia = [];
    if (side === "front" && profile) {
        const legalName = [nombres, primerApellido, segundoApellido].filter(Boolean).join(" ");
        const registeredName = cleanUpper(profile.kycName || profile.customerName || "");
        if (legalName && registeredName && compareNames(registeredName, legalName).decision !== "match") {
            camposConInconsistencia.push("nombre");
        }
        const regBirth = cleanUpper(profile.fiscalIdentity?.fechaNacimiento || "");
        if (fechaNacimiento && regBirth && fechaNacimiento !== regBirth) {
            camposConInconsistencia.push("fechaNacimiento");
        }
        const regCurp = cleanUpper(profile.fiscalIdentity?.curp || profile.curp || "");
        if (curp && regCurp && curp !== regCurp) {
            camposConInconsistencia.push("curp");
        }
        if (bank?.verifiedBeneficiaryName && legalName && compareNames(bank.verifiedBeneficiaryName, legalName).decision !== "match") {
            if (!camposConInconsistencia.includes("titularBancario")) camposConInconsistencia.push("titularBancario");
        }
    }

    let rfcRecalculado = null;
    if (side === "front" && nombres && primerApellido && /^\d{4}-\d{2}-\d{2}$/.test(fechaNacimiento || "")) {
        try {
            const calc = generarRfc({
                nombres,
                apellidoPaterno: primerApellido,
                apellidoMaterno: segundoApellido || "",
                fechaNacimiento
            });
            rfcRecalculado = calc?.rfc || calc?.rfcBase || null;
        } catch {
            rfcRecalculado = null;
        }
    }

    return {
        datos,
        confianzaPorCampo,
        validaciones: {
            curpCheckDigit: validations.curpCheckDigit ?? (curp ? isValidCurpCheckDigit(curp) : null),
            mrzCheckDigits: validations.mrzCheckDigits ?? null,
            cruceFrenteReverso: validations.cruceFrenteReverso ?? null
        },
        camposConInconsistencia,
        rfcRecalculado
    };
}
