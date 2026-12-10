import { readApiMarket } from "./apimarketIdentity.service.js";
import { TextractClient, DetectDocumentTextCommand } from "@aws-sdk/client-textract";
import { RekognitionClient, CompareFacesCommand } from "@aws-sdk/client-rekognition";
import { parseIneFrontLines, parseIneBackLinesDetailed, ineCitizenIdFromOptional, textractLineBlocks } from "./awsIdentity.service.js";
import {
    extractIneSideWithBedrock,
    isBackOcrIncomplete,
    isFrontOcrIncomplete,
    mergeBackOcrFields,
    mergeFrontOcrFields,
    resolveAwsOcrEngine,
    resolveBedrockOcrConfig
} from "./awsBedrockIne.service.js";
import { normalizeCapturedRfc, querySatRfc } from "./fiscalRfcValidation.service.js";
import { confirmedConnectionNotSent } from "../utils/bankProviderPolicy.js";
import { identityServiceError, standaloneIdentityConfiguration } from "./standaloneIdentityPolicy.service.js";
import { executeInternalIneOcr } from "./internalIneOcr.service.js";
import { executeInternalFaceComparison } from "./internalFaceLiveness.service.js";
import { validateIneMrzCheckDigits, crossValidateIneSides, buildStructuredOcrPayload } from "../utils/ineOcrValidation.js";
import { compareNames, isMinorNameDifference } from "../utils/nameComparison.js";
import { normalizeIdentityMatchMode } from "./risk/identityMatchPolicy.js";
import { generarRfc } from "./rfc.service.js";

const invalidResponse = () => identityServiceError(503, "IDENTITY_PROVIDER_RESPONSE_INVALID", "El proveedor no devolvio un resultado comprobable.");
const providerError = cause => identityServiceError(503, "IDENTITY_PROVIDER_UNAVAILABLE", "No fue posible completar el servicio con el proveedor.", {
    requestNotSentConfirmed: confirmedConnectionNotSent(cause) || ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED"].includes(cause?.code)
});
const clean = value => typeof value === "string" ? value.trim().toLocaleUpperCase("es-MX").slice(0, 500) : "";
const validDate = value => {
    const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value || "");
    return match ? match[3] + "-" + match[2] + "-" + match[1] : "";
};
export const decodeStandaloneIdentityImage = item => {
    if (!item || !["image/jpeg", "image/png"].includes(item.mimeType) || typeof item.base64 !== "string" ||
        item.base64.length > 4 * Math.ceil(2 * 1024 * 1024 / 3) || !/^[A-Za-z0-9+/]+={0,2}$/.test(item.base64)) {
        throw identityServiceError(400, "INVALID_IDENTITY_IMAGE", "Adjunta una imagen JPEG o PNG valida de hasta 2 MB.");
    }
    const bytes = Buffer.from(item.base64, "base64");
    if (!bytes.length || bytes.length > 2 * 1024 * 1024 || bytes.toString("base64") !== item.base64 ||
        (item.mimeType === "image/jpeg" && bytes.subarray(0, 2).toString("hex") !== "ffd8") ||
        (item.mimeType === "image/png" && bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a")) {
        throw identityServiceError(400, "INVALID_IDENTITY_IMAGE", "La imagen no coincide con su formato.");
    }
    return { mimeType: item.mimeType, bytes };
};

export const standaloneIdentityInput = (serviceId, body) => {
    if (typeof body?.websiteUsernameId !== "string" || !body.websiteUsernameId.trim() || body.websiteUsernameId.length > 128 ||
        /[\x00-\x1f\x7f]/.test(body.websiteUsernameId) || body.consent !== true) {
        throw identityServiceError(400, "IDENTITY_SERVICE_CONSENT_REQUIRED", "Indica el cliente y confirma su autorizacion para este servicio.");
    }
    const normalized = { websiteUsernameId: body.websiteUsernameId.trim() };
    if (["ine_ocr_front", "ine_ocr_back"].includes(serviceId)) {
        const image = decodeStandaloneIdentityImage(body.image);
        const originalImage = body.originalImage !== undefined && body.originalImage !== null
            ? decodeStandaloneIdentityImage(body.originalImage)
            : null;
        return {
            ...normalized,
            image,
            ...(originalImage && !originalImage.bytes.equals(image.bytes) ? { originalImage } : {})
        };
    }
    if (serviceId === "face_comparison") {
        const sourceImage = decodeStandaloneIdentityImage(body.sourceImage);
        const targetImage = decodeStandaloneIdentityImage(body.targetImage);
        const sourceOriginalImage = body.sourceOriginalImage !== undefined && body.sourceOriginalImage !== null
            ? decodeStandaloneIdentityImage(body.sourceOriginalImage)
            : null;
        return {
            ...normalized,
            sourceImage,
            targetImage,
            ...(sourceOriginalImage && !sourceOriginalImage.bytes.equals(sourceImage.bytes) ? { sourceOriginalImage } : {})
        };
    }
    if (serviceId === "ine_nominal") {
        const model = body.model ?? "E";
        if (typeof body.cic !== "string" || !/^\d{8,9}$/.test(body.cic) || typeof body.idCiudadano !== "string" || !/^\d{8,9}$/.test(body.idCiudadano) || !["E", "D"].includes(model)) {
            throw identityServiceError(400, "INVALID_INE_IDENTIFIERS", "Indica CIC e identificador ciudadano de ocho o nueve digitos y modelo E o D.");
        }
        return { ...normalized, cic: body.cic, idCiudadano: body.idCiudadano, model };
    }
    if (serviceId === "curp_renapo") {
        const curp = clean(body.curp);
        if (!/^[A-Z]{4}\d{6}[HMX][A-Z]{5}[A-Z0-9]\d$/.test(curp)) throw identityServiceError(400, "INVALID_CURP", "Indica una CURP valida de 18 caracteres.");
        return { ...normalized, curp };
    }
    if (serviceId === "fiscal_rfc_validation") return { ...normalized, rfc: normalizeCapturedRfc(body.rfc) };
    if (serviceId === "name_matching") {
        const expectedName = typeof body.expectedName === "string" ? body.expectedName.trim() : "";
        const receivedName = typeof body.receivedName === "string" ? body.receivedName.trim() : "";
        if (!expectedName || !receivedName || expectedName.length > 180 || receivedName.length > 180) {
            throw identityServiceError(400, "INVALID_NAME_MATCHING_INPUT", "Indica expectedName y receivedName validos (1 a 180 caracteres).");
        }
        const mode = normalizeIdentityMatchMode(body.mode);
        return { ...normalized, expectedName, receivedName, mode };
    }
    if (serviceId === "ine_document_math") {
        const frontFields = body.frontFields && typeof body.frontFields === "object" && !Array.isArray(body.frontFields)
            ? body.frontFields : null;
        const backFields = body.backFields && typeof body.backFields === "object" && !Array.isArray(body.backFields)
            ? body.backFields : null;
        let mrzLines = Array.isArray(body.mrzLines)
            ? body.mrzLines.filter(line => typeof line === "string" && line.trim()).map(line => line.trim().slice(0, 120)).slice(0, 10)
            : [];
        if (!mrzLines.length && backFields) {
            const fromFields = [backFields.mrzLine1, backFields.mrzLine2, backFields.mrzLine3]
                .filter(line => typeof line === "string" && line.trim())
                .map(line => line.trim().slice(0, 120));
            if (fromFields.length) {
                mrzLines = fromFields;
            } else if (typeof backFields.mrz === "string" && backFields.mrz.trim()) {
                mrzLines = backFields.mrz.split(/\r?\n/).map(line => line.trim().slice(0, 120)).filter(Boolean).slice(0, 10);
            }
        }
        if (!frontFields && !backFields && !mrzLines.length) {
            throw identityServiceError(400, "INVALID_INE_MATH_INPUT", "Envia al menos frontFields, backFields o mrzLines para validar matematicamente el INE.");
        }
        return { ...normalized, frontFields, backFields, mrzLines };
    }
    throw identityServiceError(404, "IDENTITY_SERVICE_UNKNOWN", "Este servicio no esta disponible en esta ruta.");
};

const awsOptions = env => ({
    region: env.AWS_REGION?.trim() || "us-east-2", maxAttempts: 1,
    ...(env.AWS_ACCESS_KEY_ID?.trim() && env.AWS_SECRET_ACCESS_KEY?.trim() ? {
        credentials: { accessKeyId: env.AWS_ACCESS_KEY_ID.trim(), secretAccessKey: env.AWS_SECRET_ACCESS_KEY.trim(),
            ...(env.AWS_SESSION_TOKEN?.trim() ? { sessionToken: env.AWS_SESSION_TOKEN.trim() } : {}) }
    } : {})
});

const sendAws = async (client, command, timeoutSeconds) => {
    try { return await client.send(command, { abortSignal: AbortSignal.timeout(Math.max(500, Math.round(timeoutSeconds * 1000))) }); }
    catch (error) { throw providerError(error); }
};

const readAws = async (serviceId, input, timeoutSeconds, env, deps) => {
    if (["ine_ocr_front", "ine_ocr_back"].includes(serviceId)) {
        const side = serviceId === "ine_ocr_front" ? "front" : "back";
        const bedrockConfig = resolveBedrockOcrConfig(env);
        const engine = bedrockConfig.engine;
        const deadlineMs = Date.now() + (timeoutSeconds || 20) * 1000;
        const remainingMs = () => deadlineMs - Date.now();

        if (engine === "bedrock") {
            const bedrockResult = await extractIneSideWithBedrock(
                { side, bytes: input.image.bytes, mimeType: input.image.mimeType, timeoutSeconds },
                { ...deps, env }
            );
            const primaryStep = {
                engine: "bedrock",
                modelId: bedrockResult.ocrExecution?.modelId || bedrockConfig.modelId,
                attemptRole: "primary",
                status: "accepted",
                occurredAt: new Date(),
                ...(bedrockResult.ocrExecution?.usage ? { usage: bedrockResult.ocrExecution.usage } : {})
            };
            const validations = side === "front" ? crossValidateIneSides({ front: bedrockResult.fields }) : { curpCheckDigit: null, mrzCheckDigits: null, cruceFrenteReverso: null };
            return {
                ...bedrockResult,
                validations,
                ocrData: buildStructuredOcrPayload({ side, fields: bedrockResult.fields, validations }),
                ocrExecution: { engine: "bedrock", fallbackUsed: false, steps: [primaryStep] }
            };
        }
        const client = deps.textractClient || new TextractClient(awsOptions(env));
        let textractResult;
        let rawBackLines = [];
        try {
            const response = await sendAws(client, new DetectDocumentTextCommand({ Document: { Bytes: input.image.bytes } }), timeoutSeconds);
            if (!Array.isArray(response?.Blocks)) throw invalidResponse();
            const lines = textractLineBlocks(response);
            const base = { linesDetected: lines.length, officialValidation: false };
            if (serviceId === "ine_ocr_front") {
                textractResult = { side: "front", fields: parseIneFrontLines(lines), ...base };
            } else {
                rawBackLines = lines.map(item => item.Text);
                const back = parseIneBackLinesDetailed(lines);
                textractResult = { side: "back", fields: back.fields, ...base, documentConsistency: back.consistency };
            }
        } finally { if (!deps.textractClient) client.destroy(); }

        const executionSteps = [{
            engine: "textract",
            attemptRole: "primary",
            status: "accepted",
            occurredAt: new Date()
        }];
        let fallbackUsed = false;

        if (engine === "textract_bedrock_fallback") {
            const needsRescue = side === "front"
                ? isFrontOcrIncomplete(textractResult.fields)
                : isBackOcrIncomplete(textractResult.fields);
            if (needsRescue) {
                const rem = remainingMs();
                if (rem >= 2000) {
                    fallbackUsed = true;
                    try {
                        const rescue = await extractIneSideWithBedrock(
                            { side, bytes: input.image.bytes, mimeType: input.image.mimeType, timeoutSeconds: rem / 1000 },
                            { ...deps, env }
                        );
                        executionSteps.push({
                            engine: "bedrock",
                            modelId: rescue.ocrExecution?.modelId || bedrockConfig.modelId,
                            attemptRole: "fallback",
                            status: "accepted",
                            occurredAt: new Date(),
                            ...(rescue.ocrExecution?.usage ? { usage: rescue.ocrExecution.usage } : {})
                        });
                        if (side === "front") {
                            textractResult = {
                                ...textractResult,
                                fields: mergeFrontOcrFields(textractResult.fields, rescue.fields),
                                linesDetected: Math.max(textractResult.linesDetected, rescue.linesDetected)
                            };
                        } else {
                            const merged = mergeBackOcrFields(
                                { fields: textractResult.fields, consistency: textractResult.documentConsistency },
                                { fields: rescue.fields, consistency: rescue.documentConsistency }
                            );
                            textractResult = {
                                ...textractResult,
                                fields: merged.fields,
                                documentConsistency: merged.consistency,
                                linesDetected: Math.max(textractResult.linesDetected, rescue.linesDetected)
                            };
                        }
                    } catch (error) {
                        executionSteps.push({
                            engine: "bedrock",
                            modelId: error?.modelId || bedrockConfig.modelId,
                            attemptRole: "fallback",
                            status: error?.requestNotSentConfirmed === true ? "not_sent" : "uncertain",
                            occurredAt: new Date(),
                            ...(error?.usage ? { usage: error.usage } : {})
                        });
                        // Conserva el resultado observado de Textract si Bedrock no responde.
                    }
                }
            }
        }
        const mrzValidation = side === "back" && rawBackLines.length ? validateIneMrzCheckDigits(rawBackLines) : null;
        const validations = side === "front"
            ? crossValidateIneSides({ front: textractResult.fields })
            : { curpCheckDigit: null, mrzCheckDigits: mrzValidation?.detected ? mrzValidation.mrzCheckDigitsValid : null, cruceFrenteReverso: null };
        return {
            ...textractResult,
            ...(mrzValidation ? { mrzValidation } : {}),
            validations,
            ocrData: buildStructuredOcrPayload({ side, fields: textractResult.fields, validations, mrzLines: rawBackLines }),
            ocrExecution: { engine, fallbackUsed, steps: executionSteps }
        };
    }
    const client = deps.rekognitionClient || new RekognitionClient(awsOptions(env));
    try {
        const response = await sendAws(client, new CompareFacesCommand({
            SourceImage: { Bytes: input.sourceImage.bytes }, TargetImage: { Bytes: input.targetImage.bytes }, SimilarityThreshold: 0
        }), timeoutSeconds);
        if (!Array.isArray(response?.FaceMatches) || response.FaceMatches.some(row => !Number.isFinite(row?.Similarity) || row.Similarity < 0 || row.Similarity > 100)) throw invalidResponse();
        const similarity = Math.max(0, ...response.FaceMatches.map(row => row.Similarity));
        return { match: similarity >= 90, similarity: Number(similarity.toFixed(2)), threshold: 90, livenessValidated: false };
    } finally { if (!deps.rekognitionClient) client.destroy(); }
};

const dataUri = image => "data:" + image.mimeType + ";base64," + image.bytes.toString("base64");
const postVerificamex = async (endpoint, body, timeoutSeconds, env, send) => {
    let response;
    try {
        response = await send("https://api.verificamex.com/identity/" + endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: "Bearer " + env.VERIFICAMEX_API_KEY.trim() },
            body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutSeconds * 1000), redirect: "error", cache: "no-store"
        });
    } catch (error) { throw providerError(error); }
    if (!response?.ok) throw identityServiceError(503, "IDENTITY_PROVIDER_UNAVAILABLE", "El proveedor no pudo completar el servicio.");
    try { return await response.json(); }
    catch { throw invalidResponse(); }
};

const readVerificamex = async (serviceId, input, timeoutSeconds, env, deps) => {
    const send = deps.send || fetch;
    const post = (endpoint, body) => postVerificamex(endpoint, body, timeoutSeconds, env, send);
    if (serviceId === "ine_ocr_front") {
        const { data } = await post("v1/ocr/obverse", { ine_front: dataUri(input.image) }) || {};
        if (data?.object !== "obverse_ocr_readings" || !Array.isArray(data.parse_ocr)) throw invalidResponse();
        const value = type => clean(data.parse_ocr.find(row => row?.type === type && row.source === "OCR")?.value);
        return { side: "front", fields: {
            nombres: value("Name"), primer_apellido: value("FatherSurname"), segundo_apellido: value("MotherSurname"),
            fecha_nacimiento: validDate(value("DateOfBirth")), curp: value("PersonalNumber"),
            vigencia: value("DateOfExpiry").slice(-4), domicilio: value("PermanentAddress") || null,
            clave_elector: value("Voter_Key"), sexo: value("Sex")
        }, officialValidation: false };
    }
    if (serviceId === "ine_ocr_back") {
        const { data } = await post("v1/ocr/reverse", { ine_back: dataUri(input.image) }) || {};
        if (data?.object !== "mrz_identifications" || !data.mrz || typeof data.mrz !== "object" || Array.isArray(data.mrz)) throw invalidResponse();
        const number = clean(data.mrz.doc_number);
        const idCiudadano = ineCitizenIdFromOptional(data.mrz.first_optional);
        return { side: "back", fields: { cic: /^\d{9}$/.test(number) ? number : null, id_ciudadano: idCiudadano,
            documentNumber: number || null, mrzDetected: Boolean(number) }, officialValidation: false };
    }
    if (serviceId === "face_comparison") {
        const { data } = await post("v1/validations/compare_face", { ine_front: dataUri(input.sourceImage), selfie: dataUri(input.targetImage) }) || {};
        if (data?.object !== "compare_face" || typeof data.isMatch !== "boolean") throw invalidResponse();
        return { match: data.isMatch, similarity: null, threshold: null, livenessValidated: false };
    }
    if (serviceId === "ine_nominal") {
        const { data } = await post("v1/scraping/ine", { cic: input.cic, id_citizen: input.idCiudadano, model: input.model }) || {};
        const nominal = data?.ineNominalList;
        if (data?.object !== "ine_validations" || typeof data.status !== "boolean" || typeof nominal?.status !== "boolean" ||
            nominal.maintenance !== false || data.status !== nominal.status || (nominal.status && String(nominal.data?.CIC || "") !== input.cic)) throw invalidResponse();
        return { checked: true, valid: nominal.status, status: nominal.status ? "VIGENTE" : "NO_CONFIRMADO" };
    }
    if (serviceId === "curp_renapo") {
        const { data } = await post("v1/scraping/renapo", { curp: input.curp }) || {};
        const citizen = data?.citizen;
        if (data?.object !== "citizeninformations" || !citizen || typeof citizen.status !== "boolean" || !Number.isInteger(citizen.codigo) ||
            citizen.status && !Array.isArray(citizen.registros)) throw invalidResponse();
        // Un error o respuesta de mantenimiento del registro es distinto de una CURP no encontrada.
        if (!citizen.status || citizen.codigo !== 0) throw invalidResponse();
        const records = citizen.registros.filter(row => clean(row?.curp) === input.curp);
        if (records.length > 1 || (records.length === 1 && (!clean(records[0].nombres) || !clean(records[0].primerApellido)))) throw invalidResponse();
        const row = records[0] || null;
        const birthRaw = clean(row?.fechaNacimiento || row?.fecha_nacimiento);
        const birthIso = /^\d{4}-\d{2}-\d{2}$/.test(birthRaw) ? birthRaw : validDate(birthRaw);
        const officialCitizen = row ? {
            curp: clean(row.curp),
            nombres: clean(row.nombres),
            primerApellido: clean(row.primerApellido || row.primer_apellido || row.apellidoPaterno),
            segundoApellido: clean(row.segundoApellido || row.segundo_apellido || row.apellidoMaterno),
            fechaNacimiento: birthIso || ""
        } : null;
        return {
            checked: true,
            valid: records.length === 1,
            status: records.length === 1 ? "CONFIRMADA" : "NO_CONFIRMADA",
            ...(officialCitizen ? { officialCitizen } : {})
        };
    }
    const result = await (deps.querySat || querySatRfc)(input.rfc, (url, options) => send(url, { ...options, signal: AbortSignal.timeout(timeoutSeconds * 1000) }));
    if (typeof result?.satValid !== "boolean") throw invalidResponse();
    return { checked: true, valid: result.satValid, registeredName: result.satValid ? clean(result.registeredName) : null };
};

const readPerfectFlowInternal = (serviceId, input) => {
    if (serviceId === "name_matching") {
        const comparison = compareNames(input.expectedName, input.receivedName);
        const minorDifference = isMinorNameDifference(comparison);
        return {
            match: comparison.match === true,
            decision: comparison.decision,
            score: comparison.score,
            reason: comparison.reason,
            mode: input.mode,
            minorSpellingDifference: minorDifference,
            algorithmVersion: comparison.algorithmVersion,
            expectedName: comparison.expectedName,
            receivedName: comparison.receivedName,
            details: {
                matchedTokens: comparison.matchedTokens,
                missingTokens: comparison.missingTokens,
                unexpectedTokens: comparison.unexpectedTokens,
                approximateMatches: comparison.approximateMatches,
                joinedTokens: comparison.joinedTokens,
                warnings: comparison.warnings
            }
        };
    }
    if (serviceId === "ine_document_math") {
        const mrzValidation = input.mrzLines.length ? validateIneMrzCheckDigits(input.mrzLines) : null;
        const back = {
            ...(input.backFields || {}),
            ...(mrzValidation?.mrzBirthYYMMDD && !input.backFields?.birthDateYYMMDD ? { birthDateYYMMDD: mrzValidation.mrzBirthYYMMDD } : {}),
            ...(mrzValidation?.mrzExpiryYear && !input.backFields?.mrzExpiryYear ? { mrzExpiryYear: mrzValidation.mrzExpiryYear } : {})
        };
        const cross = crossValidateIneSides({ front: input.frontFields || {}, back, mrzInfo: mrzValidation });
        const validations = {
            ...cross,
            mrzCheckDigits: mrzValidation?.detected ? mrzValidation.mrzCheckDigitsValid : cross.mrzCheckDigits
        };
        let rfcRecalculado = null;
        const f = input.frontFields || {};
        if (f.nombres && (f.primer_apellido || f.apellidoPaterno) && (f.fecha_nacimiento || f.fechaNacimiento)) {
            try {
                const birthRaw = String(f.fecha_nacimiento || f.fechaNacimiento).trim();
                const birthIso = /^\d{2}\/\d{2}\/\d{4}$/.test(birthRaw)
                    ? birthRaw.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, "$3-$2-$1")
                    : birthRaw;
                if (/^\d{4}-\d{2}-\d{2}$/.test(birthIso)) {
                    const calc = generarRfc({
                        nombres: String(f.nombres),
                        apellidoPaterno: String(f.primer_apellido || f.apellidoPaterno),
                        apellidoMaterno: String(f.segundo_apellido || f.apellidoMaterno || ""),
                        fechaNacimiento: birthIso
                    });
                    rfcRecalculado = calc?.rfc || null;
                }
            } catch {
                rfcRecalculado = null;
            }
        }
        const ocrData = buildStructuredOcrPayload({
            side: input.frontFields ? "front" : "back",
            fields: input.frontFields || input.backFields || {},
            validations,
            mrzLines: input.mrzLines
        });
        const checks = [validations.curpCheckDigit, validations.mrzCheckDigits, validations.cruceFrenteReverso, validations.curpFrontBirthMatch]
            .filter(v => typeof v === "boolean");
        const valid = checks.length > 0 && checks.every(Boolean);
        return {
            valid,
            curpCheckDigit: validations.curpCheckDigit ?? null,
            mrzCheckDigits: validations.mrzCheckDigits ?? null,
            cruceFrenteReverso: validations.cruceFrenteReverso ?? null,
            curpFrontBirthMatch: validations.curpFrontBirthMatch ?? null,
            rfcRecalculado: rfcRecalculado || ocrData?.rfcRecalculado || null,
            inconsistentFields: Array.isArray(ocrData?.camposConInconsistencia) ? ocrData.camposConInconsistencia : [],
            mrzValidation,
            validations
        };
    }
    throw identityServiceError(404, "IDENTITY_SERVICE_UNKNOWN", "Servicio interno no reconocido.");
};

export const executeStandaloneIdentityProvider = async ({ serviceId, provider, input, timeoutSeconds }, deps = {}) => {
    const env = deps.env || process.env;
    if (provider === "perfectflow" && ["name_matching", "ine_document_math"].includes(serviceId)) {
        return readPerfectFlowInternal(serviceId, input);
    }
    if (!standaloneIdentityConfiguration(env)[serviceId]?.[provider]) throw identityServiceError(503, "IDENTITY_PROVIDER_NOT_CONFIGURED", "Proveedor sin configuracion local.", { requestNotSentConfirmed: true });
    if (provider === "perfect_flow_ocr") {
        return executeInternalIneOcr(
            { side: serviceId === "ine_ocr_back" ? "back" : "front", image: input.image, timeoutSeconds },
            { ...deps, env }
        );
    }
    if (provider === "perfect_flow_liveness" && serviceId === "face_comparison") {
        return executeInternalFaceComparison(
            { sourceImage: input.sourceImage, targetImage: input.targetImage, timeoutSeconds },
            { ...deps, env }
        );
    }
    if (provider === "aws") return readAws(serviceId, input, timeoutSeconds, env, deps);
    if (provider === "apimarket") return readApiMarket(serviceId, input, timeoutSeconds, env, deps);
    if (provider === "verificamex") return readVerificamex(serviceId, input, timeoutSeconds, env, deps);
    throw identityServiceError(503, "IDENTITY_PROVIDER_NOT_CONFIGURED", "Proveedor no disponible.", { requestNotSentConfirmed: true });
};
