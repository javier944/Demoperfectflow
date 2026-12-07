/**
 * Pruebas unitarias e integrales del motor Amazon Bedrock (Nova Pro / Claude Haiku 4.5 vía Converse API)
 * y de las mejoras del parser INE incorporadas (dígito verificador RENAPO, apellidos compuestos y SEXO en línea).
 * Ejecución 100% local con clientes simulados y datos sintéticos, sin llamadas reales a AWS.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
    isValidCurpCheckDigit,
    parseIneFrontLines
} from "../src/services/awsIdentity.service.js";
import {
    DEFAULT_BEDROCK_OCR_MODEL_ID,
    RECOMMENDED_BEDROCK_OCR_MODELS,
    extractInePairWithAwsOcr,
    extractIneSideWithBedrock,
    normalizeBedrockBackOutput,
    isFrontOcrIncomplete,
    mergeFrontOcrFields,
    normalizeBedrockFrontOutput,
    resolveAwsOcrEngine,
    resolveBedrockOcrConfig
} from "../src/services/awsBedrockIne.service.js";
import { executeStandaloneIdentityProvider } from "../src/services/standaloneIdentityProvider.service.js";
import { runStandaloneIdentityOperation } from "../src/services/standaloneIdentityOperation.service.js";
import { publicStandaloneIdentityData } from "../src/controllers/standaloneIdentity.controller.js";
import { standaloneIdentityConfiguration } from "../src/services/standaloneIdentityPolicy.service.js";
import { getIdentityProviderConfiguration, validateIdentityProviderActivation } from "../src/utils/identityProviderConfiguration.js";
import { defaultIdentityProviderPolicy } from "../src/utils/identityProviderPolicy.js";
import { recordPldBilling, recordPldExecutionStep, PLD_AWS_BILLING_EVENT } from "../src/services/pldOperationalEvents.service.js";
import BillingEvent from "../src/models/BillingEvent.js";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";

const SYNTHETIC_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const SYNTHETIC_KEY = "a".repeat(64);

const computeCurpCheckDigit = prefix17 => {
    const alphabet = "0123456789ABCDEFGHIJKLMNÑOPQRSTUVWXYZ";
    let sum = 0;
    for (let i = 0; i < 17; i++) sum += alphabet.indexOf(prefix17[i]) * (18 - i);
    return String((10 - (sum % 10)) % 10);
};

const VALID_CURP_ANA = "LOPA900115MDFRZN0" + computeCurpCheckDigit("LOPA900115MDFRZN0");
const VALID_CURP_CRUZ = "CUPA920410MDFRZN0" + computeCurpCheckDigit("CUPA920410MDFRZN0");
const VALID_CURP_SECOND_COMPOUND = "LOCA920410MDFRZN0" + computeCurpCheckDigit("LOCA920410MDFRZN0");
const VALID_CURP_NONBINARY = "LOPA900115XDFRZN0" + computeCurpCheckDigit("LOPA900115XDFRZN0");

const VALID_MRZ_1 = "IDMEX1234567897<<1234987654321";
const VALID_MRZ_2 = "9001158M3012316MEX<01<<12345<5";

const baseAwsEnv = (extra = {}) => ({
    AWS_ACCESS_KEY_ID: "synthetic-key",
    AWS_SECRET_ACCESS_KEY: "synthetic-secret",
    AWS_REGION: "us-east-2",
    AWS_IDENTITY_ENABLED: "true",
    PLD_EVIDENCE_KEY: SYNTHETIC_KEY,
    ...extra
});

const makeBedrockStub = (responses, recorded = [], usage = { inputTokens: 420, outputTokens: 85, totalTokens: 505 }) => {
    let idx = 0;
    return {
        send: async command => {
            recorded.push({ name: command.constructor.name, input: command.input });
            const next = Array.isArray(responses) ? responses[idx++] : responses;
            if (next instanceof Error) throw next;
            return {
                output: { message: { content: [{ text: typeof next === "string" ? next : JSON.stringify(next) }] } },
                ...(usage ? { usage } : {})
            };
        }
    };
};

test("Resolución de motor OCR AWS y perfiles Bedrock (Nova Pro y Claude Haiku 4.5)", () => {
    assert.equal(resolveAwsOcrEngine({}), "textract");
    // Bedrock jamás se activa implícitamente por AWS_BEDROCK_OCR_MODEL_ID ni sin aprobación explícita.
    assert.equal(resolveAwsOcrEngine({ AWS_BEDROCK_OCR_MODEL_ID: RECOMMENDED_BEDROCK_OCR_MODELS.claudeHaiku45 }), "textract");
    assert.equal(resolveAwsOcrEngine({ AWS_INE_OCR_ENGINE: "bedrock" }), "textract");
    assert.equal(resolveAwsOcrEngine({ AWS_INE_OCR_ENGINE: "textract_bedrock_fallback" }), "textract");
    assert.equal(resolveAwsOcrEngine({ AWS_INE_OCR_ENGINE: "bedrock", AWS_BEDROCK_OCR_APPROVED: "true" }), "bedrock");
    assert.equal(resolveAwsOcrEngine({ AWS_INE_OCR_ENGINE: "textract_bedrock_fallback", AWS_BEDROCK_OCR_APPROVED: "true" }), "textract_bedrock_fallback");

    const defaultCfg = resolveBedrockOcrConfig({ AWS_REGION: "us-east-2", AWS_INE_OCR_ENGINE: "bedrock", AWS_BEDROCK_OCR_APPROVED: "true" });
    assert.equal(defaultCfg.engine, "bedrock");
    assert.equal(defaultCfg.approved, true);
    assert.equal(defaultCfg.modelId, DEFAULT_BEDROCK_OCR_MODEL_ID);
    assert.equal(defaultCfg.region, "us-east-2");
    // Región predeterminada alineada con AWS_REGION (us-east-2) cuando no se especifica ninguna variable.
    assert.equal(resolveBedrockOcrConfig({}).region, "us-east-2");

    // Región o modelo Bedrock inválidos bloquean disponibilidad local de OCR.
    const badBedrockEnv = baseAwsEnv({ AWS_INE_OCR_ENGINE: "bedrock", AWS_BEDROCK_OCR_APPROVED: "true", AWS_BEDROCK_REGION: "invalid-region" });
    assert.equal(getIdentityProviderConfiguration(badBedrockEnv).awsBedrockRegionValid, false);
    assert.equal(standaloneIdentityConfiguration(badBedrockEnv).ine_ocr_front.aws, false);
    assert.equal(standaloneIdentityConfiguration(badBedrockEnv).ine_ocr_back.aws, false);
    const awsPolicy = defaultIdentityProviderPolicy();
    awsPolicy.primaryProvider = "aws";
    awsPolicy.providers.aws.enabled = true;
    const activationErrors = validateIdentityProviderActivation(awsPolicy, getIdentityProviderConfiguration({
        ...badBedrockEnv,
        AWS_REKOGNITION_LIVENESS_REGION: "us-east-1",
        AWS_LIVENESS_STREAM_ROLE_ARN: "arn:aws:iam::123456789012:role/fixture",
        AWS_LIVENESS_CAPTURE_ENABLED: "true"
    }));
    assert.ok(activationErrors.some(msg => /Bedrock/i.test(msg)));

    const haikuCfg = resolveBedrockOcrConfig({
        AWS_REGION: "us-east-2",
        AWS_BEDROCK_REGION: "us-east-1",
        AWS_BEDROCK_OCR_MODEL_ID: RECOMMENDED_BEDROCK_OCR_MODELS.claudeHaiku45
    });
    assert.equal(haikuCfg.region, "us-east-1");
    assert.equal(haikuCfg.modelId, "us.anthropic.claude-haiku-4-5-20251001-v1:0");
});

test("Parser INE mejorado: dígito verificador RENAPO, SEXO en línea, etiqueta NOMBFE y apellidos compuestos", () => {
    assert.equal(isValidCurpCheckDigit(VALID_CURP_ANA), true);
    assert.equal(isValidCurpCheckDigit(VALID_CURP_NONBINARY), true);
    const badCheckDigit = VALID_CURP_ANA.slice(0, 17) + String((Number(VALID_CURP_ANA[17]) + 1) % 10);
    assert.equal(isValidCurpCheckDigit(badCheckDigit), false);
    assert.equal(isValidCurpCheckDigit("LOPA900115MZZRZN0" + computeCurpCheckDigit("LOPA900115MZZRZN0")), false);

    // Textract fusiona SEXO H en la misma línea que el apellido y holograma deforma NOMBRE -> NOMBFE
    const inlineSexo = parseIneFrontLines([
        "NOMBFE",
        "LÓPEZ SEXO M",
        "PÉREZ",
        "ANA MARÍA",
        "DOMICILIO",
        "FECHA DE NACIMIENTO 15-01-1990",
        "CURP " + VALID_CURP_ANA
    ]);
    assert.equal(inlineSexo.primer_apellido, "LÓPEZ");
    assert.equal(inlineSexo.segundo_apellido, "PÉREZ");
    assert.equal(inlineSexo.nombres, "ANA MARÍA");
    assert.equal(inlineSexo.fecha_nacimiento, "1990-01-15");

    // 4 líneas con apellido paterno compuesto (DE LA + CRUZ) desempatado contra CURP[0]='C'
    const compoundFirst = parseIneFrontLines([
        "NOMBRE",
        "DE LA",
        "CRUZ",
        "PÉREZ",
        "ANA",
        "DOMICILIO",
        "CURP " + VALID_CURP_CRUZ
    ]);
    assert.equal(compoundFirst.primer_apellido, "DE LA CRUZ");
    assert.equal(compoundFirst.segundo_apellido, "PÉREZ");
    assert.equal(compoundFirst.nombres, "ANA");

    // 4 líneas con apellido materno compuesto (DE LA + CRUZ) desempatado contra CURP[2]='C'
    const compoundSecond = parseIneFrontLines([
        "NOMBRE",
        "LÓPEZ",
        "DE LA",
        "CRUZ",
        "ANA",
        "DOMICILIO",
        "CURP " + VALID_CURP_SECOND_COMPOUND
    ]);
    assert.equal(compoundSecond.primer_apellido, "LÓPEZ");
    assert.equal(compoundSecond.segundo_apellido, "DE LA CRUZ");
    assert.equal(compoundSecond.nombres, "ANA");
});

test("Bedrock Converse API (Nova Pro y Claude Haiku 4.5) establece maxTokens/temperature=0 y valida estrictamente frente y reverso", async () => {
    const calls = [];
    const bedrockClient = makeBedrockStub([
        "```json\n" + JSON.stringify({
            nombres: "ANA MARÍA",
            primer_apellido: "DE LA CRUZ",
            segundo_apellido: "PÉREZ",
            fecha_nacimiento: "1992-04-10",
            curp: VALID_CURP_CRUZ,
            vigencia: "2022 - 2032",
            domicilio: "CALLE REFORMA 120 COL CENTRO 06000"
        }) + "\n```",
        {
            mrz_line_1: VALID_MRZ_1,
            mrz_line_2: VALID_MRZ_2,
            mrz_line_3: "DE<LA<CRUZ<PEREZ<<ANA<MARIA<<<",
            cic: "123456789",
            id_ciudadano: "987654321"
        }
    ], calls);

    const env = baseAwsEnv({
        AWS_INE_OCR_ENGINE: "bedrock",
        AWS_BEDROCK_OCR_APPROVED: "true",
        AWS_BEDROCK_OCR_MODEL_ID: RECOMMENDED_BEDROCK_OCR_MODELS.claudeHaiku45
    });

    const front = await executeStandaloneIdentityProvider(
        { serviceId: "ine_ocr_front", provider: "aws", input: { image: { mimeType: "image/jpeg", bytes: SYNTHETIC_JPEG } }, timeoutSeconds: 15 },
        { env, bedrockClient }
    );
    assert.equal(front.side, "front");
    assert.equal(front.fields.primer_apellido, "DE LA CRUZ");
    assert.equal(front.fields.segundo_apellido, "PÉREZ");
    assert.equal(front.fields.nombres, "ANA MARÍA");
    assert.equal(front.fields.curp, VALID_CURP_CRUZ);
    assert.equal(front.fields.fecha_nacimiento, "1992-04-10");
    assert.equal(front.fields.vigencia, "2032");

    const back = await executeStandaloneIdentityProvider(
        { serviceId: "ine_ocr_back", provider: "aws", input: { image: { mimeType: "image/jpeg", bytes: SYNTHETIC_JPEG } }, timeoutSeconds: 15 },
        { env, bedrockClient }
    );
    assert.equal(back.side, "back");
    assert.equal(back.fields.cic, "123456789");
    assert.equal(back.fields.id_ciudadano, "987654321");
    assert.equal(back.fields.mrzDetected, true);
    assert.equal(back.documentConsistency.birthDateYYMMDD, "900115");

    assert.equal(calls.length, 2);
    for (const call of calls) {
        assert.equal(call.name, "ConverseCommand");
        assert.equal(call.input.modelId, RECOMMENDED_BEDROCK_OCR_MODELS.claudeHaiku45);
        assert.equal(call.input.inferenceConfig.maxTokens, 512);
        assert.equal(call.input.inferenceConfig.temperature, 0);
        assert.equal(call.input.messages[0].content[0].image.format, "jpeg");
    }
});

test("Post-validación Bedrock rechaza CURP alucinada (dígito RENAPO inválido), fecha contradictoria, MRZ alterada y JSON corrupto", () => {
    const hallucinatedCurp = VALID_CURP_ANA.slice(0, 17) + String((Number(VALID_CURP_ANA[17]) + 3) % 10);
    const badFront = normalizeBedrockFrontOutput({
        nombres: "ANA MARÍA",
        primer_apellido: "LÓPEZ",
        segundo_apellido: "PÉREZ",
        fecha_nacimiento: "2035-01-01",
        curp: hallucinatedCurp,
        vigencia: "2030"
    });
    assert.equal(badFront.curp, "");
    assert.equal(badFront.fecha_nacimiento, "");
    assert.equal(badFront.nombres, "ANA MARÍA");

    const conflictingDob = normalizeBedrockFrontOutput({
        nombres: "ANA MARÍA",
        primer_apellido: "LÓPEZ",
        segundo_apellido: "PÉREZ",
        fecha_nacimiento: "1991-01-15",
        curp: VALID_CURP_ANA
    });
    assert.equal(conflictingDob.curp, VALID_CURP_ANA);
    assert.equal(conflictingDob.fecha_nacimiento, "");

    // MRZ con dígito de control alterado NUNCA acepta el cic directo sin verificar
    const badBack = normalizeBedrockBackOutput({
        mrz_line_1: "IDMEX1234567890<<1234987654321",
        mrz_line_2: VALID_MRZ_2,
        cic: "123456789",
        id_ciudadano: "987654321"
    });
    assert.equal(badBack.fields.cic, null);
    assert.equal(badBack.fields.id_ciudadano, null);

    // Sin mrz_line_1 válida (IDMEX + 30 chars) o con mrz_line_2 inconsistente, Bedrock NUNCA acepta dígitos sin verificación ICAO 9303.
    const backWithoutMrz = normalizeBedrockBackOutput({
        mrz_line_1: null,
        mrz_line_2: null,
        cic: "123456789",
        id_ciudadano: "987654321"
    });
    assert.equal(backWithoutMrz.fields.cic, null);
    assert.equal(backWithoutMrz.fields.id_ciudadano, null);
    assert.equal(backWithoutMrz.fields.mrzDetected, false);
    assert.equal(backWithoutMrz.consistency.reason, "MRZ_FIRST_LINE_UNAVAILABLE");

    const backLabeledNoMrz = normalizeBedrockBackOutput({
        mrz_line_1: "CIC: 123456789 ID CIUDADANO: 987654321",
        mrz_line_2: null
    });
    assert.equal(backLabeledNoMrz.fields.cic, null);
    assert.equal(backLabeledNoMrz.fields.id_ciudadano, null);

    const backBadLine2 = normalizeBedrockBackOutput({
        mrz_line_1: VALID_MRZ_1,
        mrz_line_2: "9001159M3012316MEX<01<<12345<5"
    });
    assert.equal(backBadLine2.fields.cic, null);
    assert.equal(backBadLine2.fields.id_ciudadano, null);
    assert.equal(backBadLine2.consistency.reason, "MRZ_SECOND_LINE_INCONSISTENT");

    // Segunda línea MRZ malformada (MRZ_SECOND_LINE_UNAVAILABLE) tampoco devuelve identificadores sin completar ICAO.
    const backMalformedLine2 = normalizeBedrockBackOutput({
        mrz_line_1: VALID_MRZ_1,
        mrz_line_2: "LINEA_CORRUPTA"
    });
    assert.equal(backMalformedLine2.fields.cic, null);
    assert.equal(backMalformedLine2.fields.id_ciudadano, null);
    assert.equal(backMalformedLine2.fields.mrzDetected, false);

    assert.throws(() => normalizeBedrockFrontOutput("respuesta sin json"), { code: "IDENTITY_PROVIDER_RESPONSE_INVALID" });
    assert.throws(() => normalizeBedrockBackOutput("[]"), { code: "IDENTITY_PROVIDER_RESPONSE_INVALID" });
});

test("Modo textract_bedrock_fallback solo invoca Bedrock cuando Textract deja campos incompletos y bloquea contradicciones", async () => {
    const bedrockCalls = [];
    const env = baseAwsEnv({ AWS_INE_OCR_ENGINE: "textract_bedrock_fallback", AWS_BEDROCK_OCR_APPROVED: "true" });

    // Caso 1: Textract completo -> 0 llamadas a Bedrock
    const fullTextract = {
        send: async () => ({
            Blocks: [
                { BlockType: "LINE", Text: "NOMBRE", Confidence: 99 },
                { BlockType: "LINE", Text: "LÓPEZ", Confidence: 99 },
                { BlockType: "LINE", Text: "PÉREZ", Confidence: 99 },
                { BlockType: "LINE", Text: "ANA MARÍA", Confidence: 99 },
                { BlockType: "LINE", Text: "CURP " + VALID_CURP_ANA, Confidence: 99 },
                { BlockType: "LINE", Text: "VIGENCIA 2030", Confidence: 99 }
            ]
        })
    };
    const noRescue = await executeStandaloneIdentityProvider(
        { serviceId: "ine_ocr_front", provider: "aws", input: { image: { mimeType: "image/jpeg", bytes: SYNTHETIC_JPEG } }, timeoutSeconds: 15 },
        { env, textractClient: fullTextract, bedrockClient: makeBedrockStub({}, bedrockCalls) }
    );
    assert.equal(noRescue.fields.primer_apellido, "LÓPEZ");
    assert.equal(bedrockCalls.length, 0);

    // Caso 2: Textract perdió NOMBRE por holograma -> Bedrock rescata nombre conservando CURP
    const missingNameTextract = {
        send: async () => ({
            Blocks: [
                { BlockType: "LINE", Text: "CURP " + VALID_CURP_ANA, Confidence: 99 },
                { BlockType: "LINE", Text: "VIGENCIA 2030", Confidence: 99 }
            ]
        })
    };
    const rescued = await executeStandaloneIdentityProvider(
        { serviceId: "ine_ocr_front", provider: "aws", input: { image: { mimeType: "image/jpeg", bytes: SYNTHETIC_JPEG } }, timeoutSeconds: 15 },
        {
            env,
            textractClient: missingNameTextract,
            bedrockClient: makeBedrockStub({
                nombres: "ANA MARÍA",
                primer_apellido: "LÓPEZ",
                segundo_apellido: "PÉREZ",
                fecha_nacimiento: "1990-01-15",
                curp: VALID_CURP_ANA,
                vigencia: "2030"
            }, bedrockCalls)
        }
    );
    assert.equal(bedrockCalls.length, 1);
    assert.equal(rescued.fields.primer_apellido, "LÓPEZ");
    assert.equal(rescued.fields.nombres, "ANA MARÍA");
    assert.equal(rescued.fields.curp, VALID_CURP_ANA);

    // Caso 3: Flujo integral PLD AWS con Bedrock directo registra ambos pasos aceptados
    const steps = [];
    const pldBedrockCalls = [];
    const pair = await extractInePairWithAwsOcr(
        {
            frontBytes: SYNTHETIC_JPEG,
            frontMime: "image/jpeg",
            backBytes: SYNTHETIC_JPEG,
            backMime: "image/jpeg",
            timeoutSeconds: 15,
            onStep: async (service, status) => steps.push(`${service}:${status}`)
        },
        {
            env: baseAwsEnv({ AWS_INE_OCR_ENGINE: "bedrock", AWS_BEDROCK_OCR_APPROVED: "true" }),
            bedrockClient: makeBedrockStub([
                {
                    nombres: "ANA MARÍA",
                    primer_apellido: "LÓPEZ",
                    segundo_apellido: "PÉREZ",
                    fecha_nacimiento: "1990-01-15",
                    curp: VALID_CURP_ANA,
                    vigencia: "2030"
                },
                { mrz_line_1: VALID_MRZ_1, mrz_line_2: VALID_MRZ_2 }
            ], pldBedrockCalls)
        }
    );
    assert.deepEqual(steps, ["ine_ocr_front:accepted", "ine_ocr_back:accepted"]);
    assert.equal(pair.ocrFront.curp, VALID_CURP_ANA);
    assert.equal(pair.ocrBack.cic, "123456789");
    assert.equal(pair.ocrBack.id_ciudadano, "987654321");
    assert.equal(pldBedrockCalls[0].input.modelId, DEFAULT_BEDROCK_OCR_MODEL_ID);
});

test("Error de conexión Bedrock marca requestNotSentConfirmed=true sin filtrar datos", async () => {
    const netErr = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    await assert.rejects(
        () => extractIneSideWithBedrock(
            { side: "front", bytes: SYNTHETIC_JPEG, mimeType: "image/jpeg", timeoutSeconds: 10 },
            { env: baseAwsEnv({ AWS_INE_OCR_ENGINE: "bedrock", AWS_BEDROCK_OCR_APPROVED: "true" }), bedrockClient: makeBedrockStub(netErr) }
        ),
        error => error.status === 503 && error.code === "AWS_CONNECTION_NOT_SENT" && error.requestNotSentConfirmed === true
    );
});

test("Fallback Textract->Bedrock rescata CURP con dígito RENAPO inválido, registra ambos motores/tokens sin duplicar cobro y oculta telemetría pública", async t => {
    const memory = installMemoryDatabase([BillingEvent]);
    t.after(() => memory.restore());

    const badDigitCurp = VALID_CURP_ANA.slice(0, 17) + String((Number(VALID_CURP_ANA[17]) + 2) % 10);
    // 1. Textract rechaza dígito RENAPO inválido -> fallback integral invoca Bedrock y registra ambos pasos en BillingEvent sin duplicar cargo.
    const row = {
        clientId: "merchant-ocr",
        websiteUsernameId: "user-ocr-1",
        sessionId: "sess-ocr-fallback-1",
        providerId: "prov-1",
        providerMode: "aws_verificamex_hybrid",
        fallbackUsed: false,
        policySnapshot: { version: 1 }
    };
    await recordPldBilling(row, "FINISHED", [
        { provider: "aws", service: "face_liveness", status: "accepted", occurredAt: new Date() }
    ]);

    const recordedSteps = [];
    let tCall = 0;
    const textractClient = {
        send: async () => {
            tCall++;
            if (tCall === 1) {
                return {
                    Blocks: [
                        { BlockType: "LINE", Text: "NOMBRE", Confidence: 99 },
                        { BlockType: "LINE", Text: "LÓPEZ", Confidence: 99 },
                        { BlockType: "LINE", Text: "PÉREZ", Confidence: 99 },
                        { BlockType: "LINE", Text: "ANA MARÍA", Confidence: 99 },
                        { BlockType: "LINE", Text: "CURP " + badDigitCurp, Confidence: 99 }
                    ]
                };
            }
            return {
                Blocks: [
                    { BlockType: "LINE", Text: VALID_MRZ_1, Confidence: 99 },
                    { BlockType: "LINE", Text: VALID_MRZ_2, Confidence: 99 }
                ]
            };
        }
    };
    const bedrockCalls = [];
    const bedrockClient = makeBedrockStub({
        nombres: "ANA MARÍA",
        primer_apellido: "LÓPEZ",
        segundo_apellido: "PÉREZ",
        fecha_nacimiento: "1990-01-15",
        curp: VALID_CURP_ANA,
        vigencia: "2030"
    }, bedrockCalls, { inputTokens: 310, outputTokens: 64, totalTokens: 374 });

    const pair = await extractInePairWithAwsOcr(
        {
            frontBytes: SYNTHETIC_JPEG,
            frontMime: "image/jpeg",
            backBytes: SYNTHETIC_JPEG,
            backMime: "image/jpeg",
            timeoutSeconds: 15,
            onStep: async (service, status, meta) => {
                recordedSteps.push({ service, status, ...meta });
                await recordPldExecutionStep(row, { provider: "aws", service, status, ...meta, occurredAt: new Date() });
            }
        },
        { env: baseAwsEnv({ AWS_INE_OCR_ENGINE: "textract_bedrock_fallback", AWS_BEDROCK_OCR_APPROVED: "true" }), textractClient, bedrockClient }
    );

    assert.equal(pair.ocrFront.curp, VALID_CURP_ANA);
    assert.equal(bedrockCalls.length, 1);
    assert.equal(recordedSteps.length, 3);
    assert.equal(recordedSteps[0].engine, "textract");
    assert.equal(recordedSteps[0].attemptRole, "primary");
    assert.equal(recordedSteps[2].engine, "bedrock");
    assert.equal(recordedSteps[2].attemptRole, "fallback");
    assert.deepEqual(recordedSteps[2].usage, { inputTokens: 310, outputTokens: 64, totalTokens: 374 });

    // Contabilidad PLD: un solo BillingEvent comercial (quantity=1), pero conserva ambos motores OCR y consumo de tokens.
    const bills = await BillingEvent.find({ clientId: "merchant-ocr", eventType: PLD_AWS_BILLING_EVENT }).lean();
    assert.equal(bills.length, 1);
    assert.equal(bills[0].quantity, 1);
    const frontSteps = bills[0].providerExecution.steps.filter(s => s.service === "ine_ocr_front");
    assert.equal(frontSteps.length, 2);
    assert.equal(frontSteps[0].engine, "textract");
    assert.equal(frontSteps[1].engine, "bedrock");
    assert.deepEqual(frontSteps[1].usage, { inputTokens: 310, outputTokens: 64, totalTokens: 374 });

    // 2. Servicio independiente: registra paso primario + fallback en BillingEvent y oculta ocrExecution en respuesta pública.
    const ops = [];
    const opStore = {
        findOne(filter) {
            const found = ops.find(r => Object.entries(filter).every(([k, v]) => r[k] === v)) || null;
            return { select: () => ({ lean: async () => found ? structuredClone(found) : null }) };
        },
        async create(doc) { ops.push(structuredClone(doc)); return doc; },
        async updateOne(filter, update) {
            const idx = ops.findIndex(r => Object.entries(filter).every(([k, v]) => r[k] === v));
            if (idx < 0) return { matchedCount: 0 };
            Object.assign(ops[idx], structuredClone(update.$set));
            return { matchedCount: 1 };
        }
    };
    const standaloneBills = [];
    const opRes = await runStandaloneIdentityOperation(
        {
            clientId: "merchant-ocr",
            serviceId: "ine_ocr_front",
            idempotencyKey: "standalone-fallback-1",
            body: {
                websiteUsernameId: "user-ocr-2",
                consent: true,
                image: { mimeType: "image/jpeg", base64: SYNTHETIC_JPEG.toString("base64") }
            }
        },
        {
            env: baseAwsEnv({ AWS_INE_OCR_ENGINE: "textract_bedrock_fallback", AWS_BEDROCK_OCR_APPROVED: "true" }),
            store: opStore,
            resolve: async () => ({ version: 1, primaryProvider: "aws", fallbackProvider: null, timeoutSeconds: 15 }),
            transaction: async fn => fn(null),
            bill: async payload => standaloneBills.push(payload),
            providerDeps: {
                textractClient: {
                    send: async () => ({ Blocks: [{ BlockType: "LINE", Text: "CURP " + badDigitCurp, Confidence: 99 }] })
                },
                bedrockClient: makeBedrockStub({
                    nombres: "ANA MARÍA",
                    primer_apellido: "LÓPEZ",
                    segundo_apellido: "PÉREZ",
                    fecha_nacimiento: "1990-01-15",
                    curp: VALID_CURP_ANA,
                    vigencia: "2030"
                }, [], { inputTokens: 200, outputTokens: 50, totalTokens: 250 })
            }
        }
    );
    assert.equal(standaloneBills.length, 1);
    assert.equal(standaloneBills[0].providerExecution.steps.length, 2);
    assert.equal(standaloneBills[0].providerExecution.steps[0].engine, "textract");
    assert.equal(standaloneBills[0].providerExecution.steps[1].engine, "bedrock");
    assert.deepEqual(standaloneBills[0].providerExecution.steps[1].usage, { inputTokens: 200, outputTokens: 50, totalTokens: 250 });

    const pub = publicStandaloneIdentityData(opRes);
    assert.equal(Object.hasOwn(pub.result, "ocrExecution"), false);
    assert.equal(pub.result.fields.curp, VALID_CURP_ANA);

    // 3. Si falla el rescate Bedrock, se registra el intento fallido (no se silencia) y se conserva el resultado de Textract.
    const failedFallbackSteps = [];
    const failErr = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    const withFail = await extractInePairWithAwsOcr(
        {
            frontBytes: SYNTHETIC_JPEG,
            frontMime: "image/jpeg",
            backBytes: SYNTHETIC_JPEG,
            backMime: "image/jpeg",
            timeoutSeconds: 15,
            onStep: async (service, status, meta) => failedFallbackSteps.push({ service, status, ...meta })
        },
        {
            env: baseAwsEnv({ AWS_INE_OCR_ENGINE: "textract_bedrock_fallback", AWS_BEDROCK_OCR_APPROVED: "true" }),
            textractClient: {
                send: async () => ({
                    Blocks: [
                        { BlockType: "LINE", Text: "NOMBRE", Confidence: 99 },
                        { BlockType: "LINE", Text: "LÓPEZ", Confidence: 99 },
                        { BlockType: "LINE", Text: "PÉREZ", Confidence: 99 },
                        { BlockType: "LINE", Text: "ANA MARÍA", Confidence: 99 }
                    ]
                })
            },
            bedrockClient: makeBedrockStub(failErr)
        }
    );
    assert.equal(withFail.ocrFront.primer_apellido, "LÓPEZ");
    assert.ok(failedFallbackSteps.some(s => s.engine === "bedrock" && s.attemptRole === "fallback" && s.status === "not_sent"));

    // 4. Si Bedrock responde texto no-JSON tras consumir tokens, esos tokens se conservan en el intento uncertain.
    const invalidJsonSteps = [];
    await extractInePairWithAwsOcr(
        {
            frontBytes: SYNTHETIC_JPEG,
            frontMime: "image/jpeg",
            backBytes: SYNTHETIC_JPEG,
            backMime: "image/jpeg",
            timeoutSeconds: 15,
            onStep: async (service, status, meta) => invalidJsonSteps.push({ service, status, ...meta })
        },
        {
            env: baseAwsEnv({ AWS_INE_OCR_ENGINE: "textract_bedrock_fallback", AWS_BEDROCK_OCR_APPROVED: "true" }),
            textractClient: { send: async () => ({ Blocks: [{ BlockType: "LINE", Text: "SOLO TEXTO", Confidence: 99 }] }) },
            bedrockClient: makeBedrockStub("salida no json", [], { inputTokens: 180, outputTokens: 25, totalTokens: 205 })
        }
    );
    const badJsonStep = invalidJsonSteps.find(s => s.service === "ine_ocr_front" && s.engine === "bedrock" && s.attemptRole === "fallback");
    assert.ok(badJsonStep);
    assert.equal(badJsonStep.status, "uncertain");
    assert.deepEqual(badJsonStep.usage, { inputTokens: 180, outputTokens: 25, totalTokens: 205 });

    // 5. En operación independiente con Bedrock como motor primario, si falla la normalización JSON se conservan tokens/modelo en providerSteps.
    const primaryFailOps = [];
    const primaryFailStore = {
        findOne(filter) {
            const found = primaryFailOps.find(r => Object.entries(filter).every(([k, v]) => r[k] === v)) || null;
            return { select: () => ({ lean: async () => found ? structuredClone(found) : null }) };
        },
        async create(doc) { primaryFailOps.push(structuredClone(doc)); return doc; },
        async updateOne(filter, update) {
            const idx = primaryFailOps.findIndex(r => Object.entries(filter).every(([k, v]) => r[k] === v));
            if (idx < 0) return { matchedCount: 0 };
            Object.assign(primaryFailOps[idx], structuredClone(update.$set));
            return { matchedCount: 1 };
        }
    };
    await assert.rejects(
        () => runStandaloneIdentityOperation(
            {
                clientId: "merchant-ocr",
                serviceId: "ine_ocr_front",
                idempotencyKey: "standalone-primary-bad-json-1",
                body: {
                    websiteUsernameId: "user-ocr-3",
                    consent: true,
                    image: { mimeType: "image/jpeg", base64: SYNTHETIC_JPEG.toString("base64") }
                }
            },
            {
                env: baseAwsEnv({ AWS_INE_OCR_ENGINE: "bedrock", AWS_BEDROCK_OCR_APPROVED: "true" }),
                store: primaryFailStore,
                resolve: async () => ({ version: 1, primaryProvider: "aws", fallbackProvider: null, timeoutSeconds: 15 }),
                transaction: async fn => fn(null),
                bill: async () => {},
                providerDeps: {
                    bedrockClient: makeBedrockStub("texto no json del motor primario", [], { inputTokens: 150, outputTokens: 20, totalTokens: 170 })
                }
            }
        ),
        error => error.status === 503 && error.code === "IDENTITY_SERVICE_UNAVAILABLE"
    );
    assert.equal(primaryFailOps.length, 1);
    assert.equal(primaryFailOps[0].providerSteps[0].engine, "bedrock");
    assert.equal(primaryFailOps[0].providerSteps[0].modelId, DEFAULT_BEDROCK_OCR_MODEL_ID);
    assert.deepEqual(primaryFailOps[0].providerSteps[0].usage, { inputTokens: 150, outputTokens: 20, totalTokens: 170 });
});

test("El rescate OCR aprobado considera fecha y vigencia ausentes; nunca reemplaza fechas de vigencia contradictorias", () => {
    // Datos de fixture sintético, sin llamadas a proveedores.
    const complete = {
        nombres: "ANA", primer_apellido: "LOPEZ", curp: "LOPA900105MDFRZN09",
        fecha_nacimiento: "1990-01-05", vigencia: "2032"
    };
    assert.equal(isFrontOcrIncomplete(complete), false);
    assert.equal(isFrontOcrIncomplete({ ...complete, fecha_nacimiento: "" }), true);
    assert.equal(isFrontOcrIncomplete({ ...complete, vigencia: "" }), true);
    assert.equal(isFrontOcrIncomplete({ ...complete, vigencia: "", vigencia_ambigua: true }), false);
    assert.equal(isFrontOcrIncomplete({ ...complete, vigencia: "2020" }), false);
    assert.equal(mergeFrontOcrFields({ ...complete, vigencia: "" }, complete).vigencia, "2032");
    const conflict = mergeFrontOcrFields({ ...complete, vigencia: "2020" }, complete);
    assert.equal(conflict.vigencia, "");
    assert.equal(conflict.vigencia_ambigua, true);
    assert.equal(mergeFrontOcrFields({ ...complete, vigencia: "", vigencia_ambigua: true }, complete).vigencia, "");
});

test("Integración simulada Textract + Bedrock: ambigua, fallo confirmado not_sent, fallo incierto e idempotencia sin cobro duplicado", async t => {
    const memory = installMemoryDatabase([BillingEvent, WithdrawalProfile]);
    t.after(() => memory.restore());
    const env = baseAwsEnv({ AWS_INE_OCR_ENGINE: "textract_bedrock_fallback", AWS_BEDROCK_OCR_APPROVED: "true" });

    // 1. Ambigua / contradictoria (frente CURP distinta + reverso MRZ distinta): limpia conflicto y marca ambigüedad, nunca adivina.
    const conflictingCurp = VALID_CURP_CRUZ;
    const altMrz1 = "IDMEX9999999998<<1234987654321";
    const ambiguousSteps = [];
    const ambiguousPair = await extractInePairWithAwsOcr(
        {
            frontBytes: SYNTHETIC_JPEG, frontMime: "image/jpeg",
            backBytes: SYNTHETIC_JPEG, backMime: "image/jpeg",
            timeoutSeconds: 15,
            onStep: async (service, status, meta) => ambiguousSteps.push({ service, status, ...meta })
        },
        {
            env,
            textractClient: {
                send: (() => {
                    let n = 0;
                    return async () => {
                        n++;
                        if (n === 1) {
                            return {
                                Blocks: [
                                    { BlockType: "LINE", Text: "NOMBRE", Confidence: 99 },
                                    { BlockType: "LINE", Text: "LOPEZ", Confidence: 99 },
                                    { BlockType: "LINE", Text: "PEREZ", Confidence: 99 },
                                    { BlockType: "LINE", Text: "ANA MARIA", Confidence: 99 },
                                    { BlockType: "LINE", Text: "CURP " + VALID_CURP_ANA, Confidence: 99 }
                                    // Falta vigencia -> dispara rescate Bedrock
                                ]
                            };
                        }
                        return { Blocks: [{ BlockType: "LINE", Text: "SOLO QR", Confidence: 95 }] };
                    };
                })()
            },
            bedrockClient: makeBedrockStub([
                {
                    nombres: "ANA MARIA", primer_apellido: "LOPEZ", segundo_apellido: "PEREZ",
                    fecha_nacimiento: "1992-04-10", curp: conflictingCurp, vigencia: "2032"
                },
                { mrz_line_1: altMrz1, mrz_line_2: VALID_MRZ_2 }
            ])
        }
    );
    assert.equal(ambiguousPair.ocrFront.curp, "", "Conflicto de CURP entre Textract y Bedrock jamás adivina");
    assert.equal(ambiguousPair.ocrFront.fecha_nacimiento, "", "Conflicto de nacimiento entre Textract y Bedrock jamás adivina");
    assert.equal(ambiguousPair.ocrBack.cic, null, "MRZ con dígito de control inválido jamás se acepta");
    assert.ok(ambiguousSteps.some(s => s.engine === "textract" && s.attemptRole === "primary"));
    assert.ok(ambiguousSteps.some(s => s.engine === "bedrock" && s.attemptRole === "fallback"));

    // 2. Operación independiente: idempotencia con misma clave no repite llamada al proveedor ni duplica facturación.
    const ops = [];
    const opStore = {
        findOne(filter) {
            const found = ops.find(r => Object.entries(filter).every(([k, v]) => r[k] === v)) || null;
            return { select: () => ({ lean: async () => found ? structuredClone(found) : null }) };
        },
        async create(doc) { ops.push(structuredClone(doc)); return doc; },
        async updateOne(filter, update) {
            const idx = ops.findIndex(r => Object.entries(filter).every(([k, v]) => r[k] === v));
            if (idx < 0) return { matchedCount: 0 };
            Object.assign(ops[idx], structuredClone(update.$set));
            return { matchedCount: 1 };
        }
    };
    const bills = [];
    let textractCalls = 0, bedrockCalls = 0;
    const providerDeps = {
        textractClient: {
            send: async () => {
                textractCalls++;
                return {
                    Blocks: [
                        { BlockType: "LINE", Text: "NOMBRE", Confidence: 99 },
                        { BlockType: "LINE", Text: "LOPEZ", Confidence: 99 },
                        { BlockType: "LINE", Text: "PEREZ", Confidence: 99 },
                        { BlockType: "LINE", Text: "ANA MARIA", Confidence: 99 },
                        { BlockType: "LINE", Text: "CURP " + VALID_CURP_ANA, Confidence: 99 }
                    ]
                };
            }
        },
        bedrockClient: {
            send: async () => {
                bedrockCalls++;
                return {
                    output: {
                        message: {
                            content: [{
                                text: JSON.stringify({
                                    nombres: "ANA MARIA", primer_apellido: "LOPEZ", segundo_apellido: "PEREZ",
                                    fecha_nacimiento: "1990-01-15", curp: VALID_CURP_ANA, vigencia: "2032"
                                })
                            }]
                        }
                    },
                    usage: { inputTokens: 210, outputTokens: 55, totalTokens: 265 }
                };
            }
        }
    };
    const commonReq = {
        clientId: "merchant-idem",
        serviceId: "ine_ocr_front",
        idempotencyKey: "ocr-fallback-idempotent-key-1",
        body: { websiteUsernameId: "user-idem-1", consent: true, image: { mimeType: "image/jpeg", base64: SYNTHETIC_JPEG.toString("base64") } }
    };
    const commonDeps = {
        env, store: opStore,
        resolve: async () => ({ version: 1, primaryProvider: "aws", fallbackProvider: null, timeoutSeconds: 15 }),
        transaction: async fn => fn(null),
        bill: async payload => bills.push(payload),
        providerDeps
    };
    const first = await runStandaloneIdentityOperation(commonReq, commonDeps);
    const second = await runStandaloneIdentityOperation(commonReq, commonDeps);
    assert.equal(first.operationId, second.operationId);
    assert.equal(textractCalls, 1, "Reintento idempotente no vuelve a invocar Textract");
    assert.equal(bedrockCalls, 1, "Reintento idempotente no vuelve a invocar Bedrock");
    assert.equal(bills.length, 1, "Un solo cobro comercial sin duplicación ante recarga/reintento");

    // 3. Fallo confirmado not_sent (ECONNREFUSED) -> 0 cobro comercial.
    const notSentBills = [];
    const notSentOps = [];
    const notSentStore = {
        findOne(filter) {
            const found = notSentOps.find(r => Object.entries(filter).every(([k, v]) => r[k] === v)) || null;
            return { select: () => ({ lean: async () => found ? structuredClone(found) : null }) };
        },
        async create(doc) { notSentOps.push(structuredClone(doc)); return doc; },
        async updateOne(filter, update) {
            const idx = notSentOps.findIndex(r => Object.entries(filter).every(([k, v]) => r[k] === v));
            if (idx < 0) return { matchedCount: 0 };
            Object.assign(notSentOps[idx], structuredClone(update.$set));
            return { matchedCount: 1 };
        }
    };
    const connErr = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    await assert.rejects(
        () => runStandaloneIdentityOperation(
            { ...commonReq, idempotencyKey: "ocr-not-sent-key-1" },
            {
                ...commonDeps,
                store: notSentStore,
                bill: async payload => notSentBills.push(payload),
                providerDeps: { textractClient: { send: async () => { throw connErr; } } }
            }
        ),
        err => err.status === 503
    );
    assert.equal(notSentBills.length, 0, "Fallo confirmado sin envío no factura venta comercial");
    assert.equal(notSentOps[0].providerSteps[0].status, "not_sent");

    // 4. Fallo incierto (timeout tras enviar) -> registrado como uncertain, no duplica cargo ni reenvía al repetir la misma clave.
    const timeoutErr = Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    const uncertainBills = [];
    const uncertainOps = [];
    const uncertainStore = {
        findOne(filter) {
            const found = uncertainOps.find(r => Object.entries(filter).every(([k, v]) => r[k] === v)) || null;
            return { select: () => ({ lean: async () => found ? structuredClone(found) : null }) };
        },
        async create(doc) { uncertainOps.push(structuredClone(doc)); return doc; },
        async updateOne(filter, update) {
            const idx = uncertainOps.findIndex(r => Object.entries(filter).every(([k, v]) => r[k] === v));
            if (idx < 0) return { matchedCount: 0 };
            Object.assign(uncertainOps[idx], structuredClone(update.$set));
            return { matchedCount: 1 };
        }
    };
    let timeoutCalls = 0;
    await assert.rejects(
        () => runStandaloneIdentityOperation(
            { ...commonReq, idempotencyKey: "ocr-uncertain-timeout-1" },
            {
                ...commonDeps,
                store: uncertainStore,
                bill: async payload => uncertainBills.push(payload),
                providerDeps: { textractClient: { send: async () => { timeoutCalls++; throw timeoutErr; } } }
            }
        ),
        err => err.status === 503
    );
    assert.equal(timeoutCalls, 1);
    assert.equal(uncertainBills.length, 0, "Fallo incierto no registra venta comercial automática");
    assert.equal(uncertainOps[0].providerSteps[0].status, "uncertain");

    // 5. Compatibilidad hacia atrás + originalImage opcional (QA P2-5): conserva original cifrado sin exponerlo públicamente.
    const origBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x02, 0xaa, 0xbb, 0xff, 0xd9]);
    const origOps = [];
    const origStore = {
        findOne(filter) {
            const found = origOps.find(r => Object.entries(filter).every(([k, v]) => r[k] === v)) || null;
            return { select: () => ({ lean: async () => found ? structuredClone(found) : null }) };
        },
        async create(doc) { origOps.push(structuredClone(doc)); return doc; },
        async updateOne(filter, update) {
            const idx = origOps.findIndex(r => Object.entries(filter).every(([k, v]) => r[k] === v));
            if (idx < 0) return { matchedCount: 0 };
            Object.assign(origOps[idx], structuredClone(update.$set));
            return { matchedCount: 1 };
        }
    };
    let sentProviderBytes = null;
    const withOrig = await runStandaloneIdentityOperation(
        {
            clientId: "merchant-orig",
            serviceId: "ine_ocr_front",
            idempotencyKey: "ocr-with-original-1",
            body: {
                websiteUsernameId: "user-orig-1",
                consent: true,
                image: { mimeType: "image/jpeg", base64: SYNTHETIC_JPEG.toString("base64") },
                originalImage: { mimeType: "image/jpeg", base64: origBytes.toString("base64") }
            }
        },
        {
            ...commonDeps,
            store: origStore,
            bill: async () => {},
            providerDeps: {
                textractClient: {
                    send: async cmd => {
                        sentProviderBytes = Buffer.from(cmd.input.Document.Bytes);
                        return {
                            Blocks: [
                                { BlockType: "LINE", Text: "NOMBRE", Confidence: 99 },
                                { BlockType: "LINE", Text: "LOPEZ", Confidence: 99 },
                                { BlockType: "LINE", Text: "PEREZ", Confidence: 99 },
                                { BlockType: "LINE", Text: "ANA MARIA", Confidence: 99 },
                                { BlockType: "LINE", Text: "CURP " + VALID_CURP_ANA, Confidence: 99 },
                                { BlockType: "LINE", Text: "VIGENCIA 2032", Confidence: 99 }
                            ]
                        };
                    }
                }
            }
        }
    );
    assert.deepEqual(sentProviderBytes, SYNTHETIC_JPEG, "El proveedor recibe la derivada optimizada, no el original");
    assert.equal(typeof origOps[0].encryptedOriginalEvidence, "string");
    assert.ok(origOps[0].encryptedOriginalEvidence.length > 20);
    assert.match(origOps[0].originalImageDigest, /^[a-f0-9]{64}$/);
    const pubWithOrig = publicStandaloneIdentityData(withOrig);
    assert.equal(Object.hasOwn(pubWithOrig, "encryptedOriginalEvidence"), false);
    assert.doesNotMatch(JSON.stringify(pubWithOrig), new RegExp(origBytes.toString("base64").replace(/[+/=]/g, "\\$&")));

    // originalImage inválido (magic bytes falsos) falla con 400 antes de tocar el proveedor.
    await assert.rejects(
        () => runStandaloneIdentityOperation(
            {
                clientId: "merchant-orig",
                serviceId: "ine_ocr_front",
                idempotencyKey: "ocr-bad-original-1",
                body: {
                    websiteUsernameId: "user-orig-1",
                    consent: true,
                    image: { mimeType: "image/jpeg", base64: SYNTHETIC_JPEG.toString("base64") },
                    originalImage: { mimeType: "image/jpeg", base64: Buffer.from("not-a-jpeg").toString("base64") }
                }
            },
            { ...commonDeps, store: origStore, bill: async () => {} }
        ),
        err => err.status === 400 && err.code === "INVALID_IDENTITY_IMAGE"
    );
});