/**
 * Catálogo de tipos, obligatoriedad y limitaciones reales de cada campo de Perfect Flow API.
 * Permite renderizar la tabla de contrato estructurada para cada endpoint sin duplicar lógica.
 */

const FIELD_DEFINITIONS = {
    websiteUsernameId: {
        type: "string",
        required: "Obligatorio",
        limits: "1 a 120 caracteres. Identificador estable del usuario dentro de tu comercio; nunca se mezcla entre comercios."
    },
    customerName: {
        type: "string",
        required: "Obligatorio",
        limits: "Nombre legal completo del titular. Se usa en el perfil y en el motor de coincidencia de nombres."
    },
    phone: {
        type: "string",
        required: "Obligatorio",
        limits: "7 a 15 dígitos (admite prefijo + y separadores; máx. 40 caracteres)."
    },
    email: {
        type: "string | null",
        required: "Opcional",
        limits: "Correo electrónico válido (máx. 254 caracteres) o null. Nunca enviar el texto \"null\"."
    },
    registrationIp: {
        type: "string",
        required: "Obligatorio",
        limits: "IPv4 o IPv6 pública del usuario al registrarse. Se conserva el primer valor informado y no se sobrescribe al iniciar sesión."
    },
    gameIp: {
        type: "string",
        required: "Obligatorio",
        limits: "IPv4 o IPv6 desde la que juega/opera el cliente en cada depósito o retiro. Alias admitido: clientIp (no enviar valores distintos o responde 400 IP_EVIDENCE_CONFLICT)."
    },
    clientIp: {
        type: "string",
        required: "Opcional",
        limits: "Alias de gameIp (IPv4 o IPv6 válida). Envía gameIp o clientIp, no dos direcciones diferentes en la misma solicitud."
    },
    nombres: {
        type: "string",
        required: "Obligatorio",
        limits: "Nombre(s) de pila del titular según identificación oficial."
    },
    apellidoPaterno: {
        type: "string",
        required: "Obligatorio",
        limits: "Primer apellido del titular."
    },
    apellidoMaterno: {
        type: "string",
        required: "Opcional",
        limits: "Segundo apellido del titular (puede omitirse si no aplica)."
    },
    fechaNacimiento: {
        type: "string",
        required: "Obligatorio",
        limits: "Formato ISO YYYY-MM-DD (ej. 1990-05-15). Fecha válida y real."
    },
    webSiteKycStatus: {
        type: "string",
        required: "Obligatorio",
        limits: "Valor admitido: \"verified\". Solo tu backend autenticado puede enviarlo tras confirmar el KYC externo."
    },
    kycProvider: {
        type: "string",
        required: "Obligatorio",
        limits: "Nombre del proveedor KYC real del comercio. Rechaza valores simulados/sandbox en producción."
    },
    kycReferenceId: {
        type: "string",
        required: "Obligatorio",
        limits: "Referencia única emitida por tu proveedor KYC."
    },
    rfc: {
        type: "string | null",
        required: "Opcional",
        limits: "RFC persona física de 13 caracteres (sin RFC genéricos XAXX/XEXX) o null."
    },
    transactionId: {
        type: "string",
        required: "Obligatorio",
        limits: "Identificador único del depósito dentro del comercio. Repetirlo con los mismos datos responde 200 idempotente."
    },
    paymentProcessor: {
        type: "string",
        required: "Obligatorio",
        limits: "2 a 64 caracteres [a-z0-9_-]. Para confirmedData: true requiere autorización previa en Enterprise."
    },
    amount: {
        type: "number",
        required: "Obligatorio",
        limits: "Número finito >= 0.01 (no enviar texto)."
    },
    currency: {
        type: "string",
        required: "Opcional",
        limits: "Código ISO-4217 de 3 letras mayúsculas (por defecto \"MXN\"; retiros admiten MXN o USD)."
    },
    beneficiaryName: {
        type: "string | null",
        required: "Condicional",
        limits: "Nombre del titular de la cuenta bancaria. Obligatorio en /accounts/verified y /accounts/validation."
    },
    clabe: {
        type: "string | null",
        required: "Condicional",
        limits: "Exactamente 18 dígitos numéricos como string (conserva ceros iniciales). Obligatorio en /accounts/verified y /accounts/validation."
    },
    confirmedData: {
        type: "boolean",
        required: "Obligatorio",
        limits: "Booleano estricto true o false (nunca string). true solo si el procesador certifica titular y está autorizado."
    },
    withdrawalAmount: {
        type: "number",
        required: "Opcional",
        limits: "Número positivo con máximo 2 decimales (ej. 20000 o 450.50). Omítelo para excluir riesgo monetario; 0, null o texto dan 400."
    },
    paymentMethod: {
        type: "string",
        required: "Opcional",
        limits: "Valor admitido: \"bank_transfer\" (por defecto)."
    },
    previousIntentKey: {
        type: "string",
        required: "Opcional",
        limits: "1 a 128 caracteres [A-Za-z0-9._:-]. Solo al retomar un retiro previamente aprobado en revisión manual."
    },
    externalReference: {
        type: "string",
        required: "Opcional",
        limits: "Referencia de correlación de tu comercio para la Sesión KYC."
    },
    expiresInMinutes: {
        type: "number",
        required: "Opcional",
        limits: "Vigencia del enlace temporal de sesión (en minutos, típicamente 15 a 60)."
    },
    paymentStatus: {
        type: "string",
        required: "Obligatorio",
        limits: "Resultado financiero notificado por tu sistema: \"paid\", \"failed\", \"canceled\" o \"returned\"."
    },
    paymentReference: {
        type: "string",
        required: "Obligatorio",
        limits: "Referencia de dispersión o folio bancario único por operación."
    },
    occurredAt: {
        type: "string",
        required: "Obligatorio",
        limits: "Fecha y hora ISO-8601 con zona horaria explícita (ej. 2026-12-08T16:30:00-06:00)."
    },
    portalKey: {
        type: "string",
        required: "Opcional",
        limits: "Enviar si la creación de la sesión devolvió portalKey."
    },
    retryValidation: {
        type: "boolean",
        required: "Opcional",
        limits: "Solo enviar true cuando la consulta previa indicó retryAllowed: true."
    },
    retryRequestId: {
        type: "string",
        required: "Condicional",
        limits: "8 a 80 caracteres [A-Za-z0-9_-]. Obligatorio cuando retryValidation es true."
    }
};

const ENDPOINT_EXTRA_FIELDS = {
    perfil: [
        { name: "phone", type: "string", required: "Obligatorio", limits: FIELD_DEFINITIONS.phone.limits },
        { name: "email", type: "string", required: "Obligatorio", limits: "Correo electrónico válido (máx. 254 caracteres). Obligatorio al registrar perfil." },
        { name: "registrationIp", ...FIELD_DEFINITIONS.registrationIp }
    ],
    kyc: [
        { name: "phone", type: "string", required: "Obligatorio", limits: FIELD_DEFINITIONS.phone.limits },
        { name: "email", type: "string", required: "Obligatorio", limits: "Correo electrónico válido del titular (máx. 254 caracteres)." },
        { name: "registrationIp", type: "string", required: "Condicional", limits: "Obligatorio si el perfil todavía no existe o no tiene registrationIp registrada; si ya se registró con /accounts/profile se conserva." }
    ],
    depositos: [
        { name: "currency", ...FIELD_DEFINITIONS.currency },
        { name: "gameIp", ...FIELD_DEFINITIONS.gameIp }
    ],
    "retiro-iniciar": [
        { name: "currency", ...FIELD_DEFINITIONS.currency },
        { name: "gameIp", ...FIELD_DEFINITIONS.gameIp },
        { name: "previousIntentKey", ...FIELD_DEFINITIONS.previousIntentKey }
    ],
    "cuenta-validar": [
        { name: "retryValidation", ...FIELD_DEFINITIONS.retryValidation },
        { name: "retryRequestId", ...FIELD_DEFINITIONS.retryRequestId }
    ]
};

function inferType(value) {
    if (value === null) return "string | null";
    if (Array.isArray(value)) return "array";
    if (typeof value === "boolean") return "boolean";
    if (typeof value === "number") return "number";
    if (typeof value === "object") return "object";
    return "string";
}

/**
 * Devuelve las filas de parámetros (ruta + body) con tipo, obligatoriedad y límites
 * para el endpoint activo en la documentación.
 */
export function describeEndpointFields(endpoint, hydratedRequest = null) {
    const rows = [];
    const seen = new Set();

    // 1. Parámetros de ruta (:sessionId, :trackingCode, :websiteUsernameId, etc.)
    const pathParams = String(endpoint?.path || "").matchAll(/:([A-Za-z0-9_]+)/g);
    for (const match of pathParams) {
        const param = match[1];
        if (seen.has(`path:${param}`)) continue;
        seen.add(`path:${param}`);
        rows.push({
            name: `:${param} (ruta)`,
            type: "string",
            required: "Obligatorio",
            limits:
                param === "sessionId"
                    ? "UUID v4 devuelto al crear la sesión."
                    : param === "trackingCode"
                        ? "Código de rastreo bancario devuelto por /accounts/validation."
                        : "Identificador exacto del recurso dentro de tu comercio."
        });
    }

    // 2. Campos presentes en el body de ejemplo
    if (hydratedRequest && typeof hydratedRequest === "object" && !Array.isArray(hydratedRequest)) {
        for (const [key, value] of Object.entries(hydratedRequest)) {
            if (seen.has(key)) continue;
            seen.add(key);
            const known = FIELD_DEFINITIONS[key];
            const isRequiredEmail = (endpoint.id === "perfil" || endpoint.id === "kyc") && key === "email";
            const isRequiredBankField =
                (endpoint.id === "cuenta-importada" || endpoint.id === "cuenta-validar") &&
                (key === "clabe" || key === "beneficiaryName");
            rows.push({
                name: key,
                type: isRequiredEmail ? "string" : known?.type || inferType(value),
                required: isRequiredEmail || isRequiredBankField
                    ? "Obligatorio"
                    : known?.required || (value === null ? "Opcional" : "Obligatorio"),
                limits:
                    known?.limits ||
                    "Valor estructurado según el contrato publicado de esta operación."
            });
        }
    }

    // 3. Campos adicionales recomendados / condicionales del endpoint
    for (const extra of ENDPOINT_EXTRA_FIELDS[endpoint?.id] || []) {
        if (seen.has(extra.name)) continue;
        seen.add(extra.name);
        rows.push(extra);
    }

    return rows;
}
