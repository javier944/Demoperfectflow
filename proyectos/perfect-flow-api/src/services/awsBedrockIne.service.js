import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import {
    birthDateFromCurp,
    extractIneWithTextract,
    isValidCurpCheckDigit,
    isValidIneNameValue,
    parseIneExpiryValue,
    parseIneBackLinesDetailed
} from "./awsIdentity.service.js";
import { confirmedConnectionNotSent } from "../utils/bankProviderPolicy.js";

export const DEFAULT_BEDROCK_OCR_MODEL_ID = "us.amazon.nova-pro-v1:0";
export const RECOMMENDED_BEDROCK_OCR_MODELS = Object.freeze({
    novaPro: "us.amazon.nova-pro-v1:0",
    claudeHaiku45: "us.anthropic.claude-haiku-4-5-20251001-v1:0"
});
const VALID_OCR_ENGINES = new Set(["textract", "bedrock", "textract_bedrock_fallback"]);
const MAX_BEDROCK_OUTPUT_TOKENS = 512;

const bedrockError = (status, code, message, extra = {}) =>
    Object.assign(new Error(message), { status, code, ...extra });

/** Indica si Amazon Bedrock fue explícitamente aprobado para OCR en este despliegue. */
export const isBedrockOcrApproved = (env = process.env) =>
    typeof env?.AWS_BEDROCK_OCR_APPROVED === "string" && env.AWS_BEDROCK_OCR_APPROVED.trim().toLowerCase() === "true";

/** Determina el motor OCR de AWS: textract (predeterminado). Bedrock exige motor explícito y aprobación; nunca se activa por un ID de modelo. */
export const resolveAwsOcrEngine = (env = process.env) => {
    const explicit = typeof env.AWS_INE_OCR_ENGINE === "string" ? env.AWS_INE_OCR_ENGINE.trim().toLowerCase() : "";
    if (explicit === "textract") return "textract";
    if (VALID_OCR_ENGINES.has(explicit) && isBedrockOcrApproved(env)) return explicit;
    return "textract";
};

export const resolveBedrockOcrConfig = (env = process.env) => ({
    engine: resolveAwsOcrEngine(env),
    approved: isBedrockOcrApproved(env),
    region: (env.AWS_BEDROCK_REGION || env.AWS_REGION || "us-east-2").trim(),
    modelId: (env.AWS_BEDROCK_OCR_MODEL_ID || DEFAULT_BEDROCK_OCR_MODEL_ID).trim()
});

const backendCredentials = env => env.AWS_ACCESS_KEY_ID?.trim() && env.AWS_SECRET_ACCESS_KEY?.trim()
    ? {
        accessKeyId: env.AWS_ACCESS_KEY_ID.trim(),
        secretAccessKey: env.AWS_SECRET_ACCESS_KEY.trim(),
        ...(env.AWS_SESSION_TOKEN?.trim() ? { sessionToken: env.AWS_SESSION_TOKEN.trim() } : {})
    }
    : undefined;

const cleanUpper = value =>
    typeof value === "string" ? value.trim().replace(/\s+/g, " ").normalize("NFC").toLocaleUpperCase("es-MX") : "";

const detectImageFormat = (bytes, mimeType) => {
    if (Buffer.isBuffer(bytes) && bytes.length >= 8) {
        if (bytes[0] === 0xff && bytes[1] === 0xd8) return "jpeg";
        if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "png";
    }
    if (mimeType === "image/png") return "png";
    if (mimeType === "image/jpeg") return "jpeg";
    throw bedrockError(400, "INVALID_IDENTITY_IMAGE", "Adjunta una imagen JPEG o PNG válida de hasta 2 MB.", {
        requestNotSentConfirmed: true
    });
};

const isoDate = (year, month, day) => {
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return "";
    return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
};

const parseStrictBirthIso = raw => {
    if (typeof raw !== "string") return "";
    const text = raw.trim();
    const currentYear = new Date().getUTCFullYear();
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (iso) {
        const y = Number(iso[1]);
        if (y < 1900 || y > currentYear) return "";
        return isoDate(y, Number(iso[2]), Number(iso[3]));
    }
    const dmy = /^(\d{2})[/.\-](\d{2})[/.\-](\d{4})$/.exec(text);
    if (dmy) {
        const y = Number(dmy[3]);
        if (y < 1900 || y > currentYear) return "";
        return isoDate(y, Number(dmy[2]), Number(dmy[1]));
    }
    return "";
};

const extractJsonObject = text => {
    if (typeof text !== "string" || !text.trim()) return null;
    const stripped = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    const start = stripped.indexOf("{");
    const end = stripped.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
        const parsed = JSON.parse(stripped.slice(start, end + 1));
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    } catch {
        return null;
    }
};

const FRONT_SYSTEM_PROMPT = [
    "Eres un extractor estricto de texto visible del anverso de una credencial para votar mexicana (INE/IFE).",
    "Reglas obligatorias:",
    "1. Lee la imagen sin importar si está inclinada, rotada (90, 180 o 270 grados) o tiene hologramas.",
    "2. Transcribe únicamente caracteres claramente legibles. Si un campo o carácter es borroso, está tapado por reflejo o es dudoso, devuelve null en ese campo.",
    "3. Nunca adivines, completes ni inventes dígitos o letras.",
    "4. Separa primer_apellido, segundo_apellido y nombres respetando apellidos compuestos (por ejemplo DE LA CRUZ, DEL RIO).",
    "5. Para vigencia, transcribe literalmente el valor completo asociado al rótulo VIGENCIA. Si hay un rango de años, conserva ambos años y su separador; no elijas uno. No uses años de registro o emisión. Si no se distingue el valor completo, devuelve null.",
    "6. Devuelve exclusivamente un objeto JSON válido, sin texto adicional ni bloques markdown."
].join("\n");

const FRONT_USER_PROMPT =
    "Extrae del frente del INE únicamente este JSON: " +
    '{"nombres":string|null,"primer_apellido":string|null,"segundo_apellido":string|null,' +
    '"fecha_nacimiento":"YYYY-MM-DD"|null,"curp":string|null,"vigencia":string|null,"domicilio":string|null}.';

const BACK_SYSTEM_PROMPT = [
    "Eres un extractor estricto del reverso de una credencial para votar mexicana (INE/IFE).",
    "Reglas obligatorias:",
    "1. Lee la imagen sin importar si está rotada (90, 180 o 270 grados) o inclinada.",
    "2. Transcribe textualmente las líneas OCR-B de la zona MRZ inferior (mrz_line_1 de 30 caracteres que inicia con IDMEX, mrz_line_2 de 30 caracteres que contiene MEX y mrz_line_3 con apellidos y nombres separados por <).",
    "3. Si algún dígito o carácter de la MRZ no se distingue con certeza, devuelve null en ese campo. Nunca adivines ni corrijas dígitos.",
    "4. Devuelve exclusivamente un objeto JSON válido, sin texto adicional ni bloques markdown."
].join("\n");

const BACK_USER_PROMPT =
    "Extrae del reverso del INE únicamente este JSON: " +
    '{"mrz_line_1":string|null,"mrz_line_2":string|null,"mrz_line_3":string|null,"cic":string|null,"id_ciudadano":string|null}.';

/** Valida estrictamente la salida estructurada de Bedrock para el frente del INE. */
export const normalizeBedrockFrontOutput = rawPayload => {
    const data = typeof rawPayload === "string" ? extractJsonObject(rawPayload) : rawPayload;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw bedrockError(503, "IDENTITY_PROVIDER_RESPONSE_INVALID", "El proveedor no devolvio un resultado comprobable.");
    }
    const cleanName = value => {
        const text = cleanUpper(value);
        return text && isValidIneNameValue(text) ? text : "";
    };
    const primerApellido = cleanName(data.primer_apellido);
    const segundoApellido = cleanName(data.segundo_apellido);
    const nombres = cleanName(data.nombres);

    const rawCurp = cleanUpper(data.curp).replace(/\s+/g, "");
    // Exige validación oficial RENAPO (entidad federativa, fecha válida y dígito verificador módulo 10)
    // para impedir que un dígito alucinado por el modelo llegue a RENAPO o al perfil.
    const curp = isValidCurpCheckDigit(rawCurp) ? rawCurp : "";

    const parsedBirth = parseStrictBirthIso(data.fecha_nacimiento);
    const curpBirth = curp ? birthDateFromCurp(curp) : "";
    let fechaNacimiento = "";
    if (parsedBirth && curpBirth) {
        fechaNacimiento = parsedBirth === curpBirth ? parsedBirth : "";
    } else {
        fechaNacimiento = parsedBirth || curpBirth || "";
    }

    const vigencia = parseIneExpiryValue(data.vigencia);

    const rawAddress = cleanUpper(data.domicilio);
    const domicilio = rawAddress && rawAddress.length >= 6 ? rawAddress.slice(0, 500) : null;

    return {
        nombres: nombres && primerApellido ? nombres : "",
        primer_apellido: nombres && primerApellido ? primerApellido : "",
        segundo_apellido: nombres && primerApellido ? segundoApellido : "",
        fecha_nacimiento: fechaNacimiento,
        curp,
        vigencia,
        domicilio
    };
};

/** Valida la salida de Bedrock para el reverso mediante los dígitos verificadores ICAO 9303 estrictos. */
export const normalizeBedrockBackOutput = rawPayload => {
    const data = typeof rawPayload === "string" ? extractJsonObject(rawPayload) : rawPayload;
    if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw bedrockError(503, "IDENTITY_PROVIDER_RESPONSE_INVALID", "El proveedor no devolvio un resultado comprobable.");
    }
    const line1 = typeof data.mrz_line_1 === "string" ? cleanUpper(data.mrz_line_1).replace(/\s+/g, "") : "";
    const line2 = typeof data.mrz_line_2 === "string" ? cleanUpper(data.mrz_line_2).replace(/\s+/g, "") : "";

    // Exige la primera línea MRZ completa (30 caracteres IDMEX + dígito de control ICAO 9303) para impedir
    // que texto rotulado o dígitos sin dígito verificador pasen por lectura válida del reverso.
    if (!/^IDMEX\d{10}<<\d{13}$/.test(line1)) {
        return {
            fields: { cic: null, id_ciudadano: null, mrzDetected: false },
            consistency: { birthDateYYMMDD: null, reason: "MRZ_FIRST_LINE_UNAVAILABLE" }
        };
    }
    const mrzLines = line2 ? [line1, line2] : [line1];
    const parsed = parseIneBackLinesDetailed(mrzLines);
    // Si se recibió segunda línea MRZ, debe superar estrictamente los dígitos verificadores ICAO 9303
    // (rechaza MRZ_SECOND_LINE_INCONSISTENT, MRZ_SECOND_LINE_UNTRUSTED y MRZ_SECOND_LINE_UNAVAILABLE por formato malformado).
    const line2Rejected = Boolean(line2) && parsed.consistency?.reason !== "MRZ_SECOND_LINE_OBSERVED";
    if (!parsed.fields.mrzDetected || !parsed.fields.cic || !parsed.fields.id_ciudadano || line2Rejected) {
        return {
            fields: { cic: null, id_ciudadano: null, mrzDetected: false },
            consistency: line2Rejected ? parsed.consistency : { birthDateYYMMDD: null, reason: parsed.consistency?.reason || "MRZ_FIRST_LINE_UNTRUSTED" }
        };
    }
    return parsed;
};

export const isFrontOcrIncomplete = fields =>
    !fields?.nombres || !fields?.primer_apellido || !fields?.curp || !isValidCurpCheckDigit(fields.curp) || !fields?.fecha_nacimiento || (!fields?.vigencia && fields?.vigencia_ambigua !== true);

export const isBackOcrIncomplete = fields =>
    !fields?.cic || !fields?.id_ciudadano;

/** Combina Textract + rescate Bedrock completando solo vacíos y bloqueando contradicciones. */
export const mergeFrontOcrFields = (primary = {}, rescue = {}) => {
    const curpConflict = Boolean(primary.curp && rescue.curp && primary.curp !== rescue.curp);
    const birthConflict = Boolean(primary.fecha_nacimiento && rescue.fecha_nacimiento && primary.fecha_nacimiento !== rescue.fecha_nacimiento);
    const expiryConflict = primary.vigencia_ambigua === true || Boolean(primary.vigencia && rescue.vigencia && primary.vigencia !== rescue.vigencia);
    const useRescueName = (!primary.nombres || !primary.primer_apellido) && Boolean(rescue.nombres && rescue.primer_apellido);
    return {
        nombres: useRescueName ? rescue.nombres : (primary.nombres || ""),
        primer_apellido: useRescueName ? rescue.primer_apellido : (primary.primer_apellido || ""),
        segundo_apellido: useRescueName ? (rescue.segundo_apellido || "") : (primary.segundo_apellido || ""),
        fecha_nacimiento: birthConflict ? "" : (primary.fecha_nacimiento || rescue.fecha_nacimiento || ""),
        curp: curpConflict ? "" : (primary.curp || rescue.curp || ""),
        vigencia: expiryConflict ? "" : (primary.vigencia || rescue.vigencia || ""),
        ...(expiryConflict ? { vigencia_ambigua: true } : {}),
        domicilio: primary.domicilio || rescue.domicilio || null
    };
};

export const mergeBackOcrFields = (primary, rescue) => {
    const pFields = primary?.fields || {};
    const rFields = rescue?.fields || {};
    const cicConflict = Boolean(pFields.cic && rFields.cic && pFields.cic !== rFields.cic);
    const idConflict = Boolean(pFields.id_ciudadano && rFields.id_ciudadano && pFields.id_ciudadano !== rFields.id_ciudadano);
    if (cicConflict || idConflict) {
        return {
            fields: { cic: null, id_ciudadano: null, mrzDetected: Boolean(pFields.mrzDetected || rFields.mrzDetected) },
            consistency: { birthDateYYMMDD: null, reason: "MRZ_AMBIGUOUS" }
        };
    }
    const useRescue = !pFields.cic || !pFields.id_ciudadano;
    const fields = {
        cic: pFields.cic || (useRescue ? rFields.cic : null) || null,
        id_ciudadano: pFields.id_ciudadano || (useRescue ? rFields.id_ciudadano : null) || null,
        mrzDetected: Boolean(pFields.mrzDetected || rFields.mrzDetected)
    };
    const consistency = primary?.consistency?.birthDateYYMMDD
        ? primary.consistency
        : (rescue?.consistency || primary?.consistency || { birthDateYYMMDD: null, reason: "MRZ_FIRST_LINE_UNAVAILABLE" });
    return { fields, consistency };
};

const readConverseText = response => {
    const blocks = response?.output?.message?.content;
    if (!Array.isArray(blocks)) return "";
    return blocks
        .filter(block => typeof block?.text === "string")
        .map(block => block.text)
        .join("\n")
        .trim();
};

const readConverseUsage = response => {
    const usage = response?.usage;
    if (!usage || typeof usage !== "object") return null;
    const inputTokens = Number.isInteger(usage.inputTokens) && usage.inputTokens >= 0 ? usage.inputTokens : null;
    const outputTokens = Number.isInteger(usage.outputTokens) && usage.outputTokens >= 0 ? usage.outputTokens : null;
    const totalTokens = Number.isInteger(usage.totalTokens) && usage.totalTokens >= 0
        ? usage.totalTokens
        : (inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null);
    if (inputTokens === null && outputTokens === null && totalTokens === null) return null;
    return { inputTokens, outputTokens, totalTokens };
};

/** Invoca Amazon Bedrock Converse API (Nova Pro / Claude Haiku 4.5) para leer frente o reverso del INE. */
export const extractIneSideWithBedrock = async ({ side, bytes, mimeType, timeoutSeconds = 20 }, deps = {}) => {
    if (!["front", "back"].includes(side)) {
        throw bedrockError(400, "INVALID_INE_SIDE", "Lado de credencial inválido.", { requestNotSentConfirmed: true });
    }
    if (!Buffer.isBuffer(bytes) || !bytes.length) {
        throw bedrockError(400, "INE_IMAGES_REQUIRED", "Adjunta una imagen válida del INE.", { requestNotSentConfirmed: true });
    }
    const format = detectImageFormat(bytes, mimeType);
    const env = deps.env || process.env;
    const config = resolveBedrockOcrConfig(env);
    const credentials = backendCredentials(env);
    const client = deps.bedrockClient || new BedrockRuntimeClient({
        region: config.region,
        maxAttempts: 1,
        ...(credentials ? { credentials } : {})
    });

    const systemPrompt = side === "front" ? FRONT_SYSTEM_PROMPT : BACK_SYSTEM_PROMPT;
    const userPrompt = side === "front" ? FRONT_USER_PROMPT : BACK_USER_PROMPT;

    try {
        let response;
        try {
            response = await client.send(new ConverseCommand({
                modelId: config.modelId,
                system: [{ text: systemPrompt }],
                messages: [{
                    role: "user",
                    content: [
                        { image: { format, source: { bytes: new Uint8Array(bytes) } } },
                        { text: userPrompt }
                    ]
                }],
                inferenceConfig: {
                    maxTokens: MAX_BEDROCK_OUTPUT_TOKENS,
                    temperature: 0
                }
            }), { abortSignal: AbortSignal.timeout(Math.max(500, Math.round((timeoutSeconds || 20) * 1000))) });
        } catch (cause) {
            const notSent = confirmedConnectionNotSent(cause) || ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED"].includes(cause?.code);
            const timeout = ["TimeoutError", "AbortError"].includes(cause?.name);
            throw bedrockError(
                503,
                notSent ? "AWS_CONNECTION_NOT_SENT" : timeout ? "AWS_TIMEOUT" : "IDENTITY_PROVIDER_UNAVAILABLE",
                "No fue posible completar el servicio con el proveedor.",
                { cause, requestNotSentConfirmed: notSent, timeout, engine: "bedrock", modelId: config.modelId, region: config.region }
            );
        }

        const rawText = readConverseText(response);
        const usage = readConverseUsage(response);
        const ocrExecution = {
            engine: "bedrock",
            modelId: config.modelId,
            region: config.region,
            ...(usage ? { usage } : {})
        };
        try {
            if (side === "front") {
                const fields = normalizeBedrockFrontOutput(rawText);
                const observedCount = [fields.nombres, fields.primer_apellido, fields.segundo_apellido, fields.curp, fields.fecha_nacimiento, fields.vigencia, fields.domicilio]
                    .filter(Boolean).length;
                return { side: "front", fields, linesDetected: observedCount, officialValidation: false, ocrExecution };
            }

            const back = normalizeBedrockBackOutput(rawText);
            return {
                side: "back",
                fields: back.fields,
                documentConsistency: back.consistency,
                linesDetected: back.fields.mrzDetected ? 2 : 0,
                officialValidation: false,
                ocrExecution
            };
        } catch (parseError) {
            // Preserva los tokens ya consumidos por Bedrock aun si la salida no fue JSON válido.
            if (usage) parseError.usage = usage;
            parseError.engine = "bedrock";
            parseError.modelId = config.modelId;
            parseError.region = config.region;
            throw parseError;
        }
    } finally {
        if (!deps.bedrockClient) client.destroy();
    }
};

/** Ejecuta OCR frontal y reverso en flujo integral PLD AWS respetando AWS_INE_OCR_ENGINE y un presupuesto único de espera. */
export const extractInePairWithAwsOcr = async ({ frontBytes, frontMime, backBytes, backMime, timeoutSeconds = 20, onStep }, deps = {}) => {
    const env = deps.env || process.env;
    const config = resolveBedrockOcrConfig(env);
    const engine = config.engine;
    const deadlineMs = Date.now() + (timeoutSeconds || 20) * 1000;
    const remainingMs = () => deadlineMs - Date.now();

    if (engine === "textract") {
        const result = await extractIneWithTextract({ frontBytes, backBytes, timeoutSeconds, deadlineMs, onStep }, deps);
        return {
            ...result,
            ocrExecution: { engine: "textract", fallbackUsed: false, fallbackAttempts: [] }
        };
    }
    if (engine === "bedrock") {
        const usageSteps = [];
        const readSide = async (side, bytes, mimeType, service) => {
            const rem = remainingMs();
            if (rem < 500) {
                if (onStep) await onStep(service, "not_sent", { engine: "bedrock", modelId: config.modelId, attemptRole: "primary" });
                throw bedrockError(503, "AWS_TIMEOUT", "Tiempo de espera agotado antes de invocar Bedrock.", {
                    timeout: true, requestNotSentConfirmed: true
                });
            }
            let result;
            try {
                result = await extractIneSideWithBedrock({ side, bytes, mimeType, timeoutSeconds: rem / 1000 }, deps);
            } catch (error) {
                if (onStep) {
                    await onStep(service, error.requestNotSentConfirmed === true ? "not_sent" : "uncertain", {
                        engine: "bedrock",
                        modelId: error.modelId || config.modelId,
                        attemptRole: "primary",
                        ...(error.usage ? { usage: error.usage } : {})
                    });
                }
                throw error;
            }
            const meta = {
                engine: "bedrock",
                modelId: result.ocrExecution?.modelId || config.modelId,
                attemptRole: "primary",
                ...(result.ocrExecution?.usage ? { usage: result.ocrExecution.usage } : {})
            };
            usageSteps.push({ service, status: "accepted", ...meta });
            if (onStep) await onStep(service, "accepted", meta);
            return result;
        };
        const frontRes = await readSide("front", frontBytes, frontMime, "ine_ocr_front");
        const backRes = await readSide("back", backBytes, backMime, "ine_ocr_back");
        return {
            ocrFront: frontRes.fields,
            ocrBack: backRes.fields,
            backConsistency: backRes.documentConsistency,
            frontLineCount: frontRes.linesDetected,
            backLineCount: backRes.linesDetected,
            ocrExecution: { engine: "bedrock", modelId: config.modelId, fallbackUsed: false, steps: usageSteps }
        };
    }
    // Modo textract_bedrock_fallback: intenta Textract primero y rescata con Bedrock solo si falta un campo clave
    // dentro del presupuesto compartido de tiempo, registrando cada consumo real sin duplicar el cargo comercial.
    const primary = await extractIneWithTextract({ frontBytes, backBytes, timeoutSeconds, deadlineMs, onStep }, deps);
    let ocrFront = primary.ocrFront;
    let ocrBack = primary.ocrBack;
    let backConsistency = primary.backConsistency;
    let frontLineCount = primary.frontLineCount;
    let backLineCount = primary.backLineCount;
    const fallbackAttempts = [];

    const runFallback = async (side, bytes, mimeType, service) => {
        const rem = remainingMs();
        if (rem < 2000) {
            fallbackAttempts.push({ service, engine: "bedrock", modelId: config.modelId, status: "skipped_budget" });
            return null;
        }
        try {
            const rescue = await extractIneSideWithBedrock({ side, bytes, mimeType, timeoutSeconds: rem / 1000 }, deps);
            const meta = {
                engine: "bedrock",
                modelId: rescue.ocrExecution?.modelId || config.modelId,
                attemptRole: "fallback",
                ...(rescue.ocrExecution?.usage ? { usage: rescue.ocrExecution.usage } : {})
            };
            fallbackAttempts.push({ service, status: "accepted", ...meta });
            if (onStep) await onStep(service, "accepted", meta);
            return rescue;
        } catch (error) {
            const status = error.requestNotSentConfirmed === true ? "not_sent" : "uncertain";
            const meta = {
                engine: "bedrock",
                modelId: error.modelId || config.modelId,
                attemptRole: "fallback",
                ...(error.usage ? { usage: error.usage } : {})
            };
            fallbackAttempts.push({ service, status, ...meta });
            if (onStep) await onStep(service, status, meta);
            return null;
        }
    };

    if (isFrontOcrIncomplete(ocrFront)) {
        const rescueFront = await runFallback("front", frontBytes, frontMime, "ine_ocr_front");
        if (rescueFront) {
            ocrFront = mergeFrontOcrFields(ocrFront, rescueFront.fields);
            frontLineCount = Math.max(frontLineCount, rescueFront.linesDetected);
        }
    }
    if (isBackOcrIncomplete(ocrBack)) {
        const rescueBack = await runFallback("back", backBytes, backMime, "ine_ocr_back");
        if (rescueBack) {
            const mergedBack = mergeBackOcrFields({ fields: ocrBack, consistency: backConsistency }, { fields: rescueBack.fields, consistency: rescueBack.documentConsistency });
            ocrBack = mergedBack.fields;
            backConsistency = mergedBack.consistency;
            backLineCount = Math.max(backLineCount, rescueBack.linesDetected);
        }
    }
    return {
        ocrFront,
        ocrBack,
        backConsistency,
        frontLineCount,
        backLineCount,
        ocrExecution: {
            engine: "textract_bedrock_fallback",
            fallbackUsed: fallbackAttempts.some(item => item.status !== "skipped_budget"),
            fallbackAttempts
        }
    };
};
