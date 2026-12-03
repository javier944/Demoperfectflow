/** Datos de contacto proporcionados por el backend autenticado del comercio. */
export const humanUpper = value => typeof value === "string" ? value.trim().toLocaleUpperCase("es-MX") : value;

const profileError = (message, code = "PROFILE_CONTACT_REQUIRED") => Object.assign(new Error(message), { status: 400, code });

export const normalizePhone = value => {
    if (typeof value !== "string" || value.length > 40 || !/^\+?[\d()\s.-]+$/.test(value.trim())) return null;
    const normalized = value.trim().replace(/[()\s.-]/g, "");
    return /^\+?\d{7,15}$/.test(normalized) ? normalized : null;
};

export const normalizeEmail = value => {
    if (typeof value !== "string") return null;
    const email = value.trim();
    return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
};

export function requireProfileContacts(input) {
    const phone = normalizePhone(input?.phone);
    const email = normalizeEmail(input?.email);
    if (!phone || !email) throw profileError("El comercio debe enviar phone y email válidos del titular.");
    return { phone, email };
}

/** Sólo campos humanos opcionales; no se modifican referencias ni se inventan datos. */
export function optionalProfileDetails(body = {}) {
    const data = {};
    for (const [key, max] of [["occupation", 200], ["countryOfBirth", 80]]) {
        if (body[key] === undefined) continue;
        if (typeof body[key] !== "string" || !body[key].trim() || body[key].trim().length > max)
            throw profileError("El campo " + key + " no tiene el formato permitido.", "PROFILE_DATA_INVALID");
        data[key] = humanUpper(body[key]);
    }
    return data;
}

// Catálogo de claves de entidad utilizado por RENAPO en la CURP. NE no identifica el país.
const mexicanBirthStates = new Set("AS BC BS CC CL CM CS CH DF DG GT GR HG JC MC MN MS NT NL OC PL QT QR SP SL SR TC TS TL VZ YN ZS".split(" "));
export function countryOfBirthFromCurp(curp) {
    const normalized = humanUpper(curp);
    return typeof normalized === "string" && /^[A-Z]{4}\d{6}[HMX][A-Z]{2}[A-Z]{3}[A-Z0-9]\d$/.test(normalized) &&
        mexicanBirthStates.has(normalized.slice(11, 13)) ? "MÉXICO" : null;
}
