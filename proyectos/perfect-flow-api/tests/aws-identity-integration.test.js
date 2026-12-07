/**
 * Pruebas integrales de identidad PLD con Amazon AWS (Textract + Rekognition CompareFaces + Face Liveness)
 * y complemento/respaldo con Verificamex. Ejercita los comandos reales de AWS SDK v3 con clientes simulados
 * y datos sintéticos (sin credenciales ni llamadas externas).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import BillingEvent from "../src/models/BillingEvent.js";
import IdentityProviderPolicy from "../src/models/IdentityProviderPolicy.js";
import IdentityProviderPolicyChange from "../src/models/IdentityProviderPolicyChange.js";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import PldAudit from "../src/models/PldAudit.js";
import PldCase from "../src/models/PldCase.js";
import PldIdentitySession from "../src/models/PldIdentitySession.js";
import RiskAlert from "../src/models/RiskAlert.js";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import {
    defaultIdentityProviderPolicy,
    IDENTITY_SERVICES,
    pickIdentityProviderPolicy,
    snapshotIdentityProviderPolicy,
    evaluateIdentityCoverage,
    validateIdentityProviderPolicy,
} from "../src/utils/identityProviderPolicy.js";
import {
    AWS_FACE_LIVENESS_REGIONS,
    AWS_LIVENESS_CAPTURE_INTEGRATED,
    getIdentityProviderConfiguration,
    validateIdentityProviderActivation,
} from "../src/utils/identityProviderConfiguration.js";
import {
    readIdentityProviderPolicy,
    saveIdentityProviderPolicy,
} from "../src/services/identityProviderPolicy.service.js";
import {
    parseIneFrontLines,
    parseIneBackLines,
    parseIneBackLinesDetailed,
} from "../src/services/awsIdentity.service.js";
import {
    consentVersion,
    startIdentity,
    completeAwsIdentity,
    openDeferredAwsIdentity,
    refreshIdentity,
    presentIdentitySession,
} from "../src/services/pldIdentity.service.js";
import { decodeUploadedImage } from "../src/services/pldAwsIdentity.service.js";
import { getWithdrawalPldStatus } from "../src/services/withdrawalPld.service.js";
import { recordPldBilling } from "../src/services/pldOperationalEvents.service.js";
import { validateIneNominalList, validateCurpRenapo } from "../src/services/verificamexOfficial.service.js";

const SYNTHETIC_JPEG_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]).toString("base64");
const SYNTHETIC_KEY = "a".repeat(64);
const SYNTHETIC_ROLE_ARN = "arn:aws:iam::123456789012:role/perfectflow-liveness-fixture";

const makeModelsMemory = () => installMemoryDatabase([
    IdentityProviderPolicy,
    IdentityProviderPolicyChange,
    MerchantRiskPolicy,
    PldIdentitySession,
    PldCase,
    PldAudit,
    RiskAlert,
    WithdrawalProfile,
    BillingEvent,
]);

const withAwsEnv = (t, extra = {}) => {
    const keys = [
        "AWS_ACCESS_KEY_ID",
        "AWS_SECRET_ACCESS_KEY",
        "AWS_REGION",
        "AWS_REKOGNITION_LIVENESS_REGION",
        "AWS_LIVENESS_STREAM_ROLE_ARN",
        "AWS_LIVENESS_CAPTURE_ENABLED",
        "AWS_IDENTITY_ENABLED",
        "VERIFICAMEX_API_KEY",
        "VERIFICAMEX_WEBHOOK_URL",
        "VERIFICAMEX_WEBHOOK_SECRET",
        "PLD_EVIDENCE_KEY",
        "PLD_IDENTITY_ENABLED",
    ];
    const prev = Object.fromEntries(keys.map(k => [k, process.env[k]]));
    Object.assign(process.env, {
        AWS_ACCESS_KEY_ID: "synthetic-access-key",
        AWS_SECRET_ACCESS_KEY: "synthetic-secret-key",
        AWS_REGION: "us-east-2",
        AWS_REKOGNITION_LIVENESS_REGION: "us-east-1",
        AWS_LIVENESS_STREAM_ROLE_ARN: SYNTHETIC_ROLE_ARN,
        AWS_LIVENESS_CAPTURE_ENABLED: "false",
        AWS_IDENTITY_ENABLED: "true",
        VERIFICAMEX_API_KEY: "synthetic-verificamex-key",
        VERIFICAMEX_WEBHOOK_URL: "https://perfectflow.example/webhook",
        VERIFICAMEX_WEBHOOK_SECRET: "whsec_c3ludGhldGljVGVzdFdlYmhvb2tTZWNyZXQxMjM0",
        PLD_EVIDENCE_KEY: SYNTHETIC_KEY,
        PLD_IDENTITY_ENABLED: "true",
        ...extra,
    });
    t.after(() => {
        for (const [k, v] of Object.entries(prev)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    });
};

const makeTextractBlocks = lines => ({
    Blocks: lines.map(Text => ({ BlockType: "LINE", Text, Confidence: 99 })),
});

const defaultFrontLines = [
    "INSTITUTO NACIONAL ELECTORAL",
    "CREDENCIAL PARA VOTAR",
    "NOMBRE",
    "LOPEZ",
    "PEREZ",
    "ANA MARIA",
    "DOMICILIO",
    "CALLE REFORMA 120 COL CENTRO 06000",
    "CURP LOPA900115MDFRZN09",
    "FECHA DE NACIMIENTO 15/01/1990",
    "VIGENCIA 2030",
];

const defaultBackLines = [
    "IDMEX1234567897<<1234987654321",
    "9001158M3012316MEX<01<<12345<5",
    "LOPEZ<PEREZ<<ANA<MARIA<<<<<<<<<",
];

const makeAwsClients = ({
    frontLines = defaultFrontLines,
    backLines = defaultBackLines,
    livenessStatus = "SUCCEEDED",
    livenessConfidence = 97.4,
    similarity = 96.8,
    createError = null,
} = {}) => {
    let textractCall = 0;
    return {
        textractClient: {
            send: async () => {
                textractCall += 1;
                return makeTextractBlocks(textractCall % 2 === 1 ? frontLines : backLines);
            },
        },
        livenessClient: {
            send: async command => {
                const name = command.constructor.name;
                if (name === "CreateFaceLivenessSessionCommand") {
                    if (createError) throw createError;
                    return { SessionId: randomUUID() };
                }
                if (name === "GetFaceLivenessSessionResultsCommand") {
                    return {
                        Status: livenessStatus,
                        Confidence: livenessConfidence,
                        ReferenceImage: { Bytes: Buffer.from("synthetic-reference-jpeg") },
                        AuditImages: [
                            { Bytes: Buffer.from("synthetic-audit-1") },
                            { Bytes: Buffer.from("synthetic-audit-2") },
                        ],
                    };
                }
                throw new Error("Comando inesperado livenessClient: " + name);
            },
        },
        rekognitionClient: {
            send: async command => {
                assert.equal(command.constructor.name, "CompareFacesCommand");
                return { FaceMatches: similarity > 0 ? [{ Similarity: similarity }] : [] };
            },
        },
    };
};

const makeStoreEvidenceStub = () => async (_row, meta, readBytes) => {
    const bytes = await readBytes();
    return {
        id: meta.id,
        type: meta.file_type,
        mimeType: meta.mime_type,
        size: bytes.length,
        storageId: "gridfs-" + meta.id + "-" + randomUUID().slice(0, 6),
        sha256: "b".repeat(64),
    };
};

const jsonHttp = (body, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
});

const makeVerificamexSend = ({ ineValid = true, curpValid = true, calls = [], failSession = false } = {}) => async (url, options) => {
    const u = String(url);
    calls.push(u);
    if (u.includes("v3/identity/sessions")) {
        if (failSession) {
            const err = new Error("connect ECONNREFUSED 127.0.0.1");
            err.code = "ECONNREFUSED";
            throw err;
        }
        const id = randomUUID();
        return jsonHttp({
            uuid: id,
            status: "OPEN",
            verification_url: `https://kyc.verificamex.com/verify/${id}?t=signedtoken123456`,
        });
    }
    if (u.includes("scraping/ine")) {
        assert.deepEqual(JSON.parse(options.body), { model: "E", cic: "123456789", id_citizen: "987654321" });
        return jsonHttp({ data: { object: "ine_validations", status: ineValid,
            ineNominalList: { status: ineValid, maintenance: false, data: { CIC: "123456789" } } } });
    }
    if (u.includes("scraping/renapo")) {
        assert.deepEqual(JSON.parse(options.body), { curp: "LOPA900115MDFRZN09" });
        return jsonHttp({ data: { object: "citizeninformations", citizen: {
            status: curpValid, codigo: curpValid ? 0 : 1, registros: curpValid ? [{
                curp: "LOPA900115MDFRZN09", nombres: "ANA MARIA", primerApellido: "LOPEZ", segundoApellido: "PEREZ", fechaNacimiento: "1990-01-15"
            }] : []
        } } });
    }
    throw new Error("URL inesperada en stub Verificamex: " + u);
};

test("AWS regional: us-east-2 es válido para Textract/CompareFaces pero rechazado para Face Liveness", () => {
    assert.ok(!AWS_FACE_LIVENESS_REGIONS.includes("us-east-2"));
    assert.ok(AWS_FACE_LIVENESS_REGIONS.includes("us-east-1"));

    const badRegion = getIdentityProviderConfiguration({
        AWS_ACCESS_KEY_ID: "synthetic-key",
        AWS_SECRET_ACCESS_KEY: "synthetic-secret",
        AWS_REGION: "us-east-2",
        AWS_REKOGNITION_LIVENESS_REGION: "us-east-2",
        AWS_LIVENESS_STREAM_ROLE_ARN: SYNTHETIC_ROLE_ARN,
        VERIFICAMEX_API_KEY: "synthetic-vmx",
    });
    assert.equal(badRegion.awsLivenessRegionSupported, false);
    assert.equal(badRegion.aws, false);

    const policyAws = defaultIdentityProviderPolicy();
    policyAws.primaryProvider = "aws";
    policyAws.providers.aws.enabled = true;
    const errors = validateIdentityProviderActivation(policyAws, badRegion);
    assert.ok(errors.length >= 1);
    assert.match(errors[0], /Face Liveness|us-east-2/i);

    const goodRegion = getIdentityProviderConfiguration({
        AWS_ACCESS_KEY_ID: "synthetic-key",
        AWS_SECRET_ACCESS_KEY: "synthetic-secret",
        AWS_REGION: "us-east-2",
        AWS_REKOGNITION_LIVENESS_REGION: "us-east-1",
        AWS_LIVENESS_STREAM_ROLE_ARN: SYNTHETIC_ROLE_ARN,
        VERIFICAMEX_API_KEY: "synthetic-vmx",
    });
    assert.equal(goodRegion.awsLivenessRegionSupported, true);
    assert.equal(goodRegion.aws, true);
    assert.equal(goodRegion.awsLivenessCaptureIntegrated, AWS_LIVENESS_CAPTURE_INTEGRATED);
    assert.equal(goodRegion.awsCaptureEnabled, false);
    assert.equal(goodRegion.awsCaptureReady, false);
    assert.match(validateIdentityProviderActivation(policyAws, goodRegion).join(" "), /captura.*Face Liveness|captura oficial/i);
    const captureEnv = {
        AWS_PROFILE: "perfectflow-fixture", AWS_REGION: "us-east-1", AWS_REKOGNITION_LIVENESS_REGION: "us-east-1",
        AWS_LIVENESS_CAPTURE_ENABLED: "true", AWS_LIVENESS_STREAM_ROLE_ARN: SYNTHETIC_ROLE_ARN
    };
    assert.equal(getIdentityProviderConfiguration(captureEnv).awsCaptureReady, false);
    assert.equal(getIdentityProviderConfiguration({ ...captureEnv, PLD_EVIDENCE_KEY: SYNTHETIC_KEY,
        AWS_LIVENESS_STREAM_ROLE_ARN: "invalid-role" }).awsCaptureReady, false);
    const captureConfigured = getIdentityProviderConfiguration({ ...captureEnv, PLD_EVIDENCE_KEY: SYNTHETIC_KEY });
    assert.equal(captureConfigured.awsCaptureReady, AWS_LIVENESS_CAPTURE_INTEGRATED);
    assert.ok(!JSON.stringify(captureConfigured).includes(SYNTHETIC_ROLE_ARN));
});

test("Parser OCR del INE mexicano extrae CURP, nombre, domicilio, vigencia y MRZ/CIC del reverso", () => {
    const front = parseIneFrontLines(defaultFrontLines);
    assert.equal(front.curp, "LOPA900115MDFRZN09");
    assert.equal(front.vigencia, "2030");
    assert.equal(front.nombres, "ANA MARIA");
    assert.equal(front.primer_apellido, "LOPEZ");
    assert.equal(front.segundo_apellido, "PEREZ");
    assert.equal(front.fecha_nacimiento, "1990-01-15");
    assert.match(front.domicilio, /REFORMA 120/);

    const back = parseIneBackLines(defaultBackLines);
    assert.equal(back.mrzDetected, true);
    assert.equal(back.cic, "123456789");
    assert.equal(back.id_ciudadano, "987654321");
});

const syntheticBackBlock = (Text, Top, Left = 0.10, Confidence = 99) => ({
    Text, Confidence, Geometry: { BoundingBox: { Top, Left, Width: Text.replace(/\s+/g, "").length * 0.024, Height: 0.03 } }
});
const backMissing = fields => assert.equal(fields.id_ciudadano, null);

test("Reverso AWS interpreta control y OCR completo preservando ceros y los ultimos nueve digitos", () => {
    const fields = parseIneBackLines(["IDMEX 123456789 7 << 1234987654321"]);
    assert.deepEqual(fields, { cic: "123456789", id_ciudadano: "987654321", mrzDetected: true });
    // Etiquetas de campos exactos: se conservan como cadenas, sin rellenar caracteres.
    assert.deepEqual(parseIneBackLines(["CIC: 000000001", "IDENTIFICADOR DEL CIUDADANO: 000000002"]),
        { cic: "000000001", id_ciudadano: "000000002", mrzDetected: false });
});

test("Reverso AWS une solo fragmentos alineados con geometria y confianza", () => {
    const a = syntheticBackBlock("IDMEX1234567897", 0.78);
    const b = syntheticBackBlock("<<1234987654321", 0.781, 0.462);
    const other = syntheticBackBlock("9001158M3012316MEX<01<<12345<5", 0.817);
    assert.equal(parseIneBackLines([b, other, a]).id_ciudadano, "987654321");
    backMissing(parseIneBackLines([a, { ...b, Confidence: 45 }]));
    backMissing(parseIneBackLines([a, syntheticBackBlock("<<1234987654321", 0.83, 0.462)]));
    backMissing(parseIneBackLines([a, syntheticBackBlock("<<1234987654321", 0.78, 0.55)]));
    backMissing(parseIneBackLines([a.Text, b.Text]));
    backMissing(parseIneBackLines([a, b, { ...b, Text: "<<1234000000001" }]));
});

test("Reverso AWS mantiene revision por lectura parcial, control ilegible o discrepancia", () => {
    const valid = defaultBackLines[0];
    for (const input of [
        ["IDMEX123456789<<987654321"], // antiguo formato sintetico sin control
        ["IDMEX1234567890<<1234987654321"], // control discordante
        ["IDMEX1234567897<<123498765"], // truncado; no inventa nueve digitos finales
        ["IDMEX1234567897<<123498765432"], // falta un digito
        ["IDMEX1234567897<<12349876543210"], // sobra un digito
        ["IDMEX1234567897<<12349876543O1"], // no sustituye O por 0
        ["IDMEX1234567897<<123498765", "ID CIUDADANO 987654321"],
        [valid, "ID CIUDADANO 987654320"],
        [valid, "IDMEX1234567897<<1234987654322"],
        [{ Text: valid }],
        [syntheticBackBlock(valid, 0.78, 0.1, 79)],
        [syntheticBackBlock(valid, 0.99)]
    ]) backMissing(parseIneBackLines(input));
});

test("Detalle interno cruza la fecha MRZ validada sin exponer dos primeras lineas", () => {
    const first = syntheticBackBlock(defaultBackLines[0], 0.78);
    const second = syntheticBackBlock(defaultBackLines[1], 0.817);
    const observed = parseIneBackLinesDetailed([second, first]);
    assert.deepEqual(observed.consistency, { birthDateYYMMDD: "900115", reason: "MRZ_SECOND_LINE_OBSERVED" });
    assert.ok(!JSON.stringify(observed).includes(first.Text));
    assert.ok(!JSON.stringify(observed).includes(second.Text));
    assert.deepEqual(Object.keys(parseIneBackLines([second, first])).sort(), ["cic", "id_ciudadano", "mrzDetected"]);
    for (const row of [{ ...second, Confidence: 60 }, { ...second, Text: second.Text.slice(0, -1) + "0" },
        syntheticBackBlock(second.Text, 0.94), syntheticBackBlock(second.Text, 0.817, 0.26)]) {
        assert.equal(parseIneBackLinesDetailed([first, row]).consistency.birthDateYYMMDD, null);
    }
});

test("OCR del nombre conserva encabezado con apellido en la misma línea y nombres multilínea", () => {
    for (const label of ["NOMBRE: LÓPEZ", "NOMBRES LÓPEZ", "NOMBRE(S): LÓPEZ", "N0MBRE COMPLETO LÓPEZ"]) {
        const fields = parseIneFrontLines([label, "PÉREZ", "ANA", "MARÍA", "DOMICILIO", "TEXTO AJENO"]);
        assert.equal(fields.primer_apellido, "LÓPEZ", label);
        assert.equal(fields.segundo_apellido, "PÉREZ", label);
        assert.equal(fields.nombres, "ANA MARÍA", label);
    }
    const singleSurname = parseIneFrontLines(["NOMBRE", "DE LA CRUZ", "ANA MARÍA", "DOMICILIO"]);
    assert.equal(singleSurname.primer_apellido, "DE LA CRUZ");
    assert.equal(singleSurname.nombres, "ANA MARÍA");
    assert.equal(singleSurname.segundo_apellido, "");
});

const syntheticNameBlock = (Text, Top, Left = 0.24, Confidence = 99) => ({
    Text, Confidence, Geometry: { BoundingBox: { Top, Left, Width: 0.14, Height: 0.02 } }
});

test("OCR usa geometría de Textract para ordenar únicamente el bloque de nombre", () => {
    const fields = parseIneFrontLines([
        syntheticNameBlock("DOMICILIO", 0.275),
        syntheticNameBlock("ANA MARÍA", 0.225),
        syntheticNameBlock("GABRIEL", 0.165, 0.72),
        syntheticNameBlock("SEXO", 0.17, 0.72),
        syntheticNameBlock("NOMBRE", 0.12),
        syntheticNameBlock("PÉREZ", 0.19, 0.244),
        syntheticNameBlock("LÓPEZ", 0.155, 0.245),
        syntheticNameBlock("CURP LOPA900105MDFRZN09", 0.42)
    ]);
    assert.equal(fields.primer_apellido, "LÓPEZ");
    assert.equal(fields.segundo_apellido, "PÉREZ");
    assert.equal(fields.nombres, "ANA MARÍA");
    assert.equal(fields.fecha_nacimiento, "1990-01-05");
    assert.ok(!fields.nombres.includes("GABRIEL"));
});

test("OCR conserva revisión si falta ancla, hay nombre ambiguo, geometría incompatible o baja confianza", () => {
    const empty = { nombres: "", primer_apellido: "", segundo_apellido: "" };
    const cases = [
        ["LÓPEZ", "PÉREZ", "ANA MARÍA", "DOMICILIO"],
        ["NOMBRE: LÓPEZ PÉREZ ANA MARÍA", "DOMICILIO"],
        ["NOMBRE", "LÓPEZ", "P3REZ", "ANA MARÍA", "DOMICILIO"],
        ["NOMBRE", "LÓPEZ", "PÉREZ", "ANA MARÍA", "NOMBRE", "DOMICILIO"],
        [syntheticNameBlock("NOMBRE", 0.12), syntheticNameBlock("LÓPEZ", 0.155, 0.24, 65),
            syntheticNameBlock("PÉREZ", 0.19), syntheticNameBlock("ANA MARÍA", 0.225)],
        [syntheticNameBlock("NOMBRE", 0.12), syntheticNameBlock("LÓPEZ", 0.155),
            syntheticNameBlock("PÉREZ", 0.158), syntheticNameBlock("ANA MARÍA", 0.225)],
        [syntheticNameBlock("NOMBRE", 0.12), syntheticNameBlock("LÓPEZ", 0.155),
            syntheticNameBlock("PÉREZ", 0.19), "ANA MARÍA"],
        [{ Text: "NOMBRE", Confidence: 79 }, "LÓPEZ", "PÉREZ", "ANA MARÍA", "DOMICILIO"]
    ];
    for (const lines of cases) {
        const { nombres, primer_apellido, segundo_apellido } = parseIneFrontLines(lines);
        assert.deepEqual({ nombres, primer_apellido, segundo_apellido }, empty);
    }
});

test("OCR fecha derivada de CURP usa ISO con ceros y rechaza días imposibles o dígito verificador RENAPO inválido", () => {
    assert.equal(parseIneFrontLines(["CURP LOPA900105MDFRZN09"]).fecha_nacimiento, "1990-01-05");
    assert.equal(parseIneFrontLines(["CURP LOPA900105MDFRZN08"]).curp, "");
    assert.equal(parseIneFrontLines(["CURP LOPA900231MDFRZN08"]).fecha_nacimiento, "");
    assert.equal(parseIneFrontLines(["CURP LOPA900105MDFRZN09", "FECHA DE NACIMIENTO 31/02/1990"]).fecha_nacimiento, "");
});

test("OCR frontal exige confianza en CURP/vigencia, rechaza CURP duplicadas y evita confundir vigencia con fecha de nacimiento", () => {
    const lowCurp = parseIneFrontLines([{ Text: "CURP LOPA900105MDFRZN09", Confidence: 62 }]);
    assert.equal(lowCurp.curp, "");
    const duplicateCurp = parseIneFrontLines(["CURP LOPA900105MDFRZN09", "CURP GALA900515MDFRPN00"]);
    assert.equal(duplicateCurp.curp, "");
    const withExpiryDate = parseIneFrontLines([
        "VIGENCIA 31/12/2032",
        "FECHA DE NACIMIENTO",
        "15/05/1990",
        "CURP BEIJ900515HDFNLS02"
    ]);
    assert.equal(withExpiryDate.fecha_nacimiento, "1990-05-15");
    assert.equal(withExpiryDate.vigencia, "2032");
    assert.equal(withExpiryDate.curp, "BEIJ900515HDFNLS02");
});

test("Vigencia: rótulo OCR, rango Unicode, fechas válidas y asociación geométrica segura", () => {
    assert.equal(parseIneFrontLines(["VIGENC1A", "2022—2032"]).vigencia, "2032");
    assert.equal(parseIneFrontLines(["VIGEN CIA 31/12/2032"]).vigencia, "2032");
    assert.equal(parseIneFrontLines(["VIGENCIA 2030-12-31"]).vigencia, "2030");
    assert.equal(parseIneFrontLines(["VIGENCIA 31/02/2032"]).vigencia, "");
    assert.equal(parseIneFrontLines(["VIGENCIA", "AÑO DE REGISTRO 2029"]).vigencia, "");
    assert.equal(parseIneFrontLines(["VIGENCIA", "2031", "2032"]).vigencia_ambigua, true);
    assert.equal(parseIneFrontLines(["VIGENCIA 2031", "VIGENCIA 2032"]).vigencia, "");
    assert.equal(parseIneFrontLines([{ Text: "VIGENCIA 2032", Confidence: 65 }]).vigencia, "");
    assert.equal(parseIneFrontLines(["VIGENCIA 2020"]).vigencia, "2020");
    assert.equal(parseIneFrontLines(["AÑO DE REGISTRO 2022", "2022-2032"]).vigencia, "");
    const row = (Text, Left, Top, Width, Height) => ({
        Text, Confidence: 99, Geometry: { BoundingBox: { Left, Top, Width, Height } }
    });
    const spaced = [
        row("VIGENCIA", .7, .8, .13, .03),
        row("SECCION", .1, .5, .15, .03),
        row("AÑO DE REGISTRO", .1, .8, .25, .03),
        row("2028", .1, .84, .10, .03),
        row("2032", .7, .84, .10, .03)
    ];
    assert.equal(parseIneFrontLines(spaced).vigencia, "2032");
    assert.equal(parseIneFrontLines(spaced.slice(0, 4)).vigencia, "");
    assert.equal(parseIneFrontLines(["VIGENCIA", "2022-", "2032"]).vigencia, "2032");
});
test("Política de identidad PLD: sin umbrales, timeouts 1..45, cobertura/descubiertos, RBAC y concurrencia 409", async t => {
    const memory = makeModelsMemory();
    t.after(() => memory.restore());
    withAwsEnv(t);

    const soloAws = {
        primaryProvider: "aws",
        officialComplement: "none",
        fallbackEnabled: false,
        providers: { aws: { enabled: true, timeoutSeconds: 15 }, verificamex: { enabled: false, timeoutSeconds: 15 } },
    };
    const covSolo = evaluateIdentityCoverage(soloAws);
    assert.deepEqual(covSolo.uncoveredServices.map(s => s.id), ["ine_nominal", "curp_renapo"]);
    assert.equal(covSolo.mode, "aws_only");

    const hybrid = {
        primaryProvider: "aws",
        officialComplement: "verificamex",
        fallbackEnabled: true,
        providers: { aws: { enabled: true, timeoutSeconds: 15 }, verificamex: { enabled: true, timeoutSeconds: 15 } },
    };
    const covHybrid = evaluateIdentityCoverage(hybrid);
    assert.deepEqual(covHybrid.uncoveredServices, []);
    assert.equal(covHybrid.mode, "aws_verificamex_hybrid");

    assert.ok(validateIdentityProviderPolicy({ ...hybrid, providers: { aws: { enabled: true, timeoutSeconds: 0 }, verificamex: { enabled: true, timeoutSeconds: 15 } } }).length > 0);
    assert.ok(validateIdentityProviderPolicy({ ...hybrid, providers: { aws: { enabled: true, timeoutSeconds: 46 }, verificamex: { enabled: true, timeoutSeconds: 15 } } }).length > 0);

    const admin = { role: "admin", userId: "admin-1", username: "admin" };
    await assert.rejects(
        saveIdentityProviderPolicy({ ...hybrid, expectedVersion: 0, changeId: randomUUID(), reason: "Cambio no permitido" }, { role: "auditor", userId: "u2", username: "aud" }),
        { code: "PROVIDER_ADMIN_REQUIRED", status: 403 }
    );
    await assert.rejects(
        saveIdentityProviderPolicy({ ...hybrid, expectedVersion: 0, changeId: randomUUID(), reason: "123456789" }, admin),
        { code: "INVALID_IDENTITY_PROVIDER_POLICY", status: 400 }
    );

    await assert.rejects(
        saveIdentityProviderPolicy({ ...hybrid, expectedVersion: 0, changeId: randomUUID(), reason: "Activar AWS sin captura oficial" }, admin),
        { code: "IDENTITY_PROVIDER_CONFIGURATION_REQUIRED", status: 400 }
    );
    await assert.rejects(
        saveIdentityProviderPolicy({ ...soloAws, expectedVersion: 0, changeId: randomUUID(), reason: "Activar AWS sin validaciones oficiales" }, admin),
        { code: "INVALID_IDENTITY_PROVIDER_POLICY", status: 400 }
    );
    const v1Policy = defaultIdentityProviderPolicy();
    v1Policy.providers.verificamex.timeoutSeconds = 12;
    const v1 = await saveIdentityProviderPolicy({ ...v1Policy, expectedVersion: 0, changeId: randomUUID(), reason: "Cambiar espera Verificamex" }, admin);
    assert.equal(v1.version, 1);
    assert.equal(Object.keys(v1.serviceAssignments).length, 6);
    assert.ok(Object.values(v1.serviceAssignments).every(provider => provider === "verificamex"));
    const changeWait = seconds => ({ ...v1Policy, providers: { ...v1Policy.providers, verificamex: { enabled: true, timeoutSeconds: seconds } } });
    const settled = await Promise.allSettled([
        saveIdentityProviderPolicy({ ...changeWait(13), expectedVersion: 1, changeId: randomUUID(), reason: "Cambio concurrente A timeout" }, admin),
        saveIdentityProviderPolicy({ ...changeWait(14), expectedVersion: 1, changeId: randomUUID(), reason: "Cambio concurrente B timeout" }, admin),
    ]);
    assert.equal(settled.filter(x => x.status === "fulfilled").length, 1);
    assert.equal(settled.filter(x => x.status === "rejected").length, 1);
    assert.equal(settled.find(x => x.status === "rejected").reason.status, 409);
    assert.equal((await readIdentityProviderPolicy()).version, 2);
});

test("Escenario 1 (Híbrido AWS + Verificamex oficial): OCR + Liveness + CompareFaces + INE/CURP + expediente sin video + 1 cobro AWS idempotente", async t => {
    const memory = makeModelsMemory();
    t.after(() => memory.restore());
    withAwsEnv(t);

    const policy = {
        version: 7,
        primaryProvider: "aws",
        officialComplement: "verificamex",
        fallbackEnabled: true,
        providers: { aws: { enabled: true, timeoutSeconds: 15 }, verificamex: { enabled: true, timeoutSeconds: 15 } },
    };
    const awsClients = makeAwsClients();
    const vmxCalls = [];
    const send = makeVerificamexSend({ calls: vmxCalls });

    const { row: started } = await startIdentity({
        clientId: "1",
        websiteUsernameId: "user-hybrid",
        customerName: "ANA MARIA LOPEZ PEREZ",
        idempotencyKey: "idem-hybrid-001",
        body: { biometricConsent: true, consentVersion },
        requestId: "req-hybrid-1",
        identityPolicy: policy,
        awsDeps: awsClients,
    }, send);

    assert.equal(started.providerMode, "aws_verificamex_hybrid");
    assert.equal(started.fallbackUsed, false);
    assert.deepEqual(started.uncoveredServices, []);
    assert.ok(started.awsLivenessSessionId);
    assert.equal(started.policySnapshot.serviceAssignments.ine_nominal, "verificamex");
    assert.equal(started.policySnapshot.serviceAssignments.face_liveness, "aws");

    const original = { mimeType: "image/jpeg", base64: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x02, 0xff, 0xd9]).toString("base64") };
    const completed = await completeAwsIdentity(started, {
        frontImage: { mimeType: "image/jpeg", base64: SYNTHETIC_JPEG_B64 },
        backImage: { mimeType: "image/jpeg", base64: SYNTHETIC_JPEG_B64 },
        frontOriginalImage: original,
        backOriginalImage: original,
        policy,
    }, { aws: awsClients, send, storeEvidenceBytes: makeStoreEvidenceStub() });

    assert.equal(completed.status, "verified");
    assert.equal(completed.providerMode, "aws_verificamex_hybrid");
    assert.ok(vmxCalls.some(u => u.includes("scraping/ine")));
    assert.ok(vmxCalls.some(u => u.includes("scraping/renapo")));
    const types = completed.files.map(e => e.type);
    assert.ok(types.includes("INE_FRONT"));
    assert.ok(types.includes("INE_BACK"));
    assert.ok(types.includes("INE_FRONT_ORIGINAL"));
    assert.ok(types.includes("INE_BACK_ORIGINAL"));
    assert.ok(types.includes("CROP_LIVE_PORTRAIT"));
    assert.ok(types.includes("LIVENESS_AUDIT_1"));
    assert.ok(!types.includes("VIDEO"));

    const bills = await BillingEvent.find({ clientId: "1", websiteUsernameId: "user-hybrid" }).lean();
    assert.equal(bills.length, 1);
    assert.equal(bills[0].eventType, "pld_identity_verification_aws");
    assert.equal(bills[0].verificationSource, "aws_verificamex_hybrid");
    const execution = bills[0].providerExecution;
    assert.equal(execution.providerMode, "aws_verificamex_hybrid");
    assert.equal(execution.fallbackUsed, false);
    assert.equal(execution.policyVersion, 7);
    assert.deepEqual(execution.steps.map(step => step.service).sort(), IDENTITY_SERVICES.map(item => item.id).sort());
    assert.ok(execution.steps.every(step => step.status === "accepted" && step.quantity === 1));

    // Reintento idempotente: no duplica cargos
    const replay = await completeAwsIdentity(completed, {
        frontImage: { mimeType: "image/jpeg", base64: SYNTHETIC_JPEG_B64 },
        backImage: { mimeType: "image/jpeg", base64: SYNTHETIC_JPEG_B64 },
        policy,
    }, { aws: awsClients, send, storeEvidenceBytes: makeStoreEvidenceStub() });
    assert.equal(replay.status, "verified");
    assert.equal((await BillingEvent.find({ clientId: "1", websiteUsernameId: "user-hybrid" }).lean()).length, 1);
});

test("Escenario 2 (Solo AWS simulado): conserva evidencia, requiere revisión oficial y registra un cobro confirmado", async t => {
    const memory = makeModelsMemory();
    t.after(() => memory.restore());
    withAwsEnv(t);

    const policy = {
        primaryProvider: "aws",
        officialComplement: "none",
        fallbackEnabled: false,
        providers: { aws: { enabled: true, timeoutSeconds: 15 }, verificamex: { enabled: false, timeoutSeconds: 15 } },
    };
    const awsClients = makeAwsClients();
    const vmxCalls = [];
    const send = makeVerificamexSend({ calls: vmxCalls });

    const { row: started } = await startIdentity({
        clientId: "1",
        websiteUsernameId: "user-solo-aws",
        customerName: "ANA MARIA LOPEZ PEREZ",
        idempotencyKey: "idem-solo-aws-01",
        body: { biometricConsent: true, consentVersion },
        requestId: "req-solo-aws",
        identityPolicy: policy,
        awsDeps: awsClients,
    }, send);

    assert.equal(started.providerMode, "aws_only");
    assert.deepEqual(started.uncoveredServices, ["ine_nominal", "curp_renapo"]);

    const completed = await completeAwsIdentity(started, {
        frontImage: { mimeType: "image/jpeg", base64: SYNTHETIC_JPEG_B64 },
        backImage: { mimeType: "image/jpeg", base64: SYNTHETIC_JPEG_B64 },
        policy,
    }, { aws: awsClients, send, storeEvidenceBytes: makeStoreEvidenceStub() });

    assert.equal(completed.status, "review");
    assert.equal(completed.reason, "OFFICIAL_IDENTITY_CHECKS_REQUIRED");
    assert.equal(completed.providerValidated, false);
    assert.equal(presentIdentitySession(completed).verified, false);
    assert.equal(vmxCalls.length, 0);
    assert.equal((await PldCase.findOne({ clientId: "1", websiteUsernameId: "user-solo-aws" }).lean()).identityVerifiedAt, undefined);
    assert.equal(await WithdrawalProfile.countDocuments({ clientId: "1", websiteUsernameId: "user-solo-aws" }), 0);
    assert.deepEqual(completed.uncoveredServices, ["ine_nominal", "curp_renapo"]);
    const bills = await BillingEvent.find({ clientId: "1", websiteUsernameId: "user-solo-aws" }).lean();
    assert.equal(bills.length, 1);
    assert.equal(bills[0].eventType, "pld_identity_verification_aws");
    assert.equal(bills[0].verificationSource, "aws_only");
});

test("Escenario 3 (Respaldo AWS -> Verificamex, Verificamex -> AWS y ambos caídos) sin duplicar sesiones ni cobros", async t => {
    const memory = makeModelsMemory();
    t.after(() => memory.restore());
    withAwsEnv(t);

    const hybridWithFallback = {
        primaryProvider: "aws",
        officialComplement: "verificamex",
        fallbackEnabled: true,
        providers: { aws: { enabled: true, timeoutSeconds: 15 }, verificamex: { enabled: true, timeoutSeconds: 15 } },
    };

    const connErr = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1"), { code: "ECONNREFUSED" });
    const failingAws = makeAwsClients({ createError: connErr });
    const okVmxSend = makeVerificamexSend();

    // A) AWS falla con conexión no enviada confirmada -> respaldo automático a Verificamex
    const { row: resA } = await startIdentity({
        clientId: "1",
        websiteUsernameId: "user-fb-vmx",
        customerName: "ANA MARIA LOPEZ PEREZ",
        idempotencyKey: "idem-fb-vmx-001",
        body: { biometricConsent: true, consentVersion },
        requestId: "req-fb-vmx",
        identityPolicy: hybridWithFallback,
        awsDeps: failingAws,
    }, okVmxSend);
    assert.equal(resA.providerMode, "verificamex_v3");
    assert.equal(resA.fallbackUsed, true);
    assert.equal(presentIdentitySession(resA).fallbackUsed, true);

    // B) Verificamex falla -> respaldo automático a AWS (modo aws_only con advertencia)
    const vmxPrimaryFallback = {
        primaryProvider: "verificamex",
        officialComplement: "verificamex",
        fallbackEnabled: true,
        providers: { aws: { enabled: true, timeoutSeconds: 15 }, verificamex: { enabled: true, timeoutSeconds: 15 } },
    };
    const failingVmxSend = makeVerificamexSend({ failSession: true });
    const { row: resB } = await startIdentity({
        clientId: "1",
        websiteUsernameId: "user-fb-aws",
        customerName: "ANA MARIA LOPEZ PEREZ",
        idempotencyKey: "idem-fb-aws-001",
        body: { biometricConsent: true, consentVersion },
        requestId: "req-fb-aws",
        identityPolicy: vmxPrimaryFallback,
        awsDeps: makeAwsClients(),
    }, failingVmxSend);
    assert.equal(resB.providerMode, "aws_only");
    assert.equal(resB.fallbackUsed, true);
    assert.deepEqual(resB.uncoveredServices, ["ine_nominal", "curp_renapo"]);

    // C) Ambos proveedores caídos -> error 503 sin generar cobros
    await assert.rejects(
        startIdentity({
            clientId: "1",
            websiteUsernameId: "user-both-down",
            customerName: "ANA MARIA LOPEZ PEREZ",
            idempotencyKey: "idem-both-down-1",
            body: { biometricConsent: true, consentVersion },
            requestId: "req-both-down",
            identityPolicy: hybridWithFallback,
            awsDeps: failingAws,
        }, failingVmxSend),
        { status: 503 }
    );
    assert.equal(await BillingEvent.countDocuments({ websiteUsernameId: "user-both-down" }), 0);
});

test("Escenario 4 (Rechazos y revisiones): baja prueba de vida, rostro no coincide, INE no vigente o CURP inválida van a review sin duplicar cobro", async t => {
    const memory = makeModelsMemory();
    t.after(() => memory.restore());
    withAwsEnv(t);

    const policy = {
        primaryProvider: "aws",
        officialComplement: "verificamex",
        fallbackEnabled: false,
        providers: { aws: { enabled: true, timeoutSeconds: 15 }, verificamex: { enabled: true, timeoutSeconds: 15 } },
    };

    const cases = [
        { user: "rev-liveness", aws: makeAwsClients({ livenessConfidence: 55 }), send: makeVerificamexSend() },
        { user: "rev-compare", aws: makeAwsClients({ similarity: 42 }), send: makeVerificamexSend() },
        { user: "rev-ine", aws: makeAwsClients(), send: makeVerificamexSend({ ineValid: false }) },
        { user: "rev-curp", aws: makeAwsClients(), send: makeVerificamexSend({ curpValid: false }) },
    ];

    for (const item of cases) {
        const { row: started } = await startIdentity({
            clientId: "1",
            websiteUsernameId: item.user,
            customerName: "ANA MARIA LOPEZ PEREZ",
            idempotencyKey: "idem-" + item.user + "-01",
            body: { biometricConsent: true, consentVersion },
            requestId: "req-" + item.user,
            identityPolicy: policy,
            awsDeps: item.aws,
        }, item.send);

        const result = await completeAwsIdentity(started, {
            frontImage: { mimeType: "image/jpeg", base64: SYNTHETIC_JPEG_B64 },
            backImage: { mimeType: "image/jpeg", base64: SYNTHETIC_JPEG_B64 },
            policy,
        }, { aws: item.aws, send: item.send, storeEvidenceBytes: makeStoreEvidenceStub() });

        assert.equal(result.status, "review", `Esperaba review en ${item.user}`);
        const bills = await BillingEvent.find({ clientId: "1", websiteUsernameId: item.user }).lean();
        assert.equal(bills.length, 1, `Debe facturar una única vez en ${item.user}`);
        assert.equal(bills[0].eventType, "pld_identity_verification_aws");
        if (item.user === "rev-liveness") {
            assert.deepEqual(bills[0].providerExecution.steps.map(step => [step.service, step.status]), [["face_liveness", "failed"]]);
            assert.ok(result.files.some(file => file.type === "LIVENESS_AUDIT_1"));
        }
    }
});

test("Escenario 5 (Validación de imágenes cargadas en portal): acepta data-URL JPEG/PNG y rechaza vacías o MIME inválido", () => {
    const ok = decodeUploadedImage({ base64: `data:image/jpeg;base64,${SYNTHETIC_JPEG_B64}` }, "frente del INE");
    assert.equal(ok.mimeType, "image/jpeg");
    assert.ok(Buffer.isBuffer(ok.bytes) && ok.bytes.length > 0);
    assert.throws(() => decodeUploadedImage(null, "frente del INE"), { code: "INE_IMAGES_REQUIRED", status: 400 });
    assert.throws(() => decodeUploadedImage({ mimeType: "application/pdf", base64: SYNTHETIC_JPEG_B64 }, "frente del INE"), { code: "INVALID_IMAGE_UPLOAD", status: 400 });
    assert.throws(() => decodeUploadedImage({ mimeType: "image/webp", base64: SYNTHETIC_JPEG_B64 }, "frente del INE"), { code: "INVALID_IMAGE_UPLOAD", status: 400 });
    assert.throws(() => decodeUploadedImage({ mimeType: "image/png", base64: SYNTHETIC_JPEG_B64 }, "frente del INE"), { code: "INVALID_IMAGE_UPLOAD", status: 400 });
});

test("AWS no puede abrir ni completar sesiones reales sin captura oficial, aunque existan credenciales y región compatibles", async t => {
    const memory = makeModelsMemory();
    t.after(() => memory.restore());
    withAwsEnv(t);
    const policy = {
        primaryProvider: "aws", officialComplement: "verificamex", fallbackEnabled: true,
        providers: { aws: { enabled: true, timeoutSeconds: 15 }, verificamex: { enabled: true, timeoutSeconds: 15 } }
    };
    let calls = 0;
    const request = {
        clientId: "1", websiteUsernameId: "no-capture", customerName: "ANA MARIA LOPEZ PEREZ",
        idempotencyKey: "no-capture-001", body: { biometricConsent: true, consentVersion }, requestId: "fixture", identityPolicy: policy
    };
    await assert.rejects(startIdentity(request, async () => { calls++; throw Error("no debe enviar"); }),
        { code: "AWS_LIVENESS_CAPTURE_UNAVAILABLE", status: 503 });
    assert.equal(calls, 0);
    assert.equal(await PldIdentitySession.countDocuments({ websiteUsernameId: request.websiteUsernameId }), 0);
    assert.equal(await BillingEvent.countDocuments({ websiteUsernameId: request.websiteUsernameId }), 0);
    // Los adaptadores usan clientes de doble de prueba sólo vía inyección interna; la API pública no los acepta.
    const { row } = await startIdentity({ ...request, awsDeps: makeAwsClients() }, makeVerificamexSend());
    await assert.rejects(completeAwsIdentity(row, { frontImage: null, backImage: null, policy }),
        { code: "AWS_LIVENESS_CAPTURE_UNAVAILABLE", status: 503 });
    assert.equal(presentIdentitySession(row).reason, "AWS_LIVENESS_CAPTURE_UNAVAILABLE");
    assert.equal(presentIdentitySession(row).awsLiveness, undefined);
});

test("Respaldo sólo antes de enviar: timeout, HTTP 503 y respuesta inválida no abren segundo proveedor ni repiten sesión con otra clave", async t => {
    const memory = makeModelsMemory();
    t.after(() => memory.restore());
    withAwsEnv(t);
    const policy = {
        primaryProvider: "verificamex", officialComplement: "verificamex", fallbackEnabled: true,
        providers: { aws: { enabled: true, timeoutSeconds: 15 }, verificamex: { enabled: true, timeoutSeconds: 15 } }
    };
    const cases = [
        async () => { throw Object.assign(new Error("fixture"), { name: "TimeoutError" }); },
        async () => jsonHttp({}, 503),
        async () => jsonHttp({ status: "OPEN" })
    ];
    for (const [index, fixture] of cases.entries()) {
        let awsCalls = 0, vmxCalls = 0;
        const clients = makeAwsClients();
        const originalSend = clients.livenessClient.send;
        clients.livenessClient.send = command => { awsCalls++; return originalSend(command); };
        const request = {
            clientId: "1", websiteUsernameId: "ambiguous-vmx-" + index, customerName: "ANA MARIA LOPEZ PEREZ",
            idempotencyKey: "ambiguous-vmx-key-" + index, body: { biometricConsent: true, consentVersion },
            requestId: "fixture", identityPolicy: policy, awsDeps: clients
        };
        const send = async (...args) => { vmxCalls++; return fixture(...args); };
        await assert.rejects(startIdentity(request, send), { status: 503 });
        const replay = await startIdentity({ ...request, idempotencyKey: "ambiguous-vmx-replay-" + index }, send);
        assert.equal(replay.reused, true);
        assert.equal(replay.row.status, "unavailable");
        assert.equal(replay.row.reason, "RECONCILIATION_PENDING");
        assert.equal(vmxCalls, 1);
        assert.equal(awsCalls, 0);
        assert.equal(await BillingEvent.countDocuments({ websiteUsernameId: request.websiteUsernameId }), 0);
    }

    const awsPolicy = { ...policy, primaryProvider: "aws" };
    const clients = makeAwsClients({ createError: Object.assign(new Error("fixture"), { name: "TimeoutError" }) });
    let vmxFallback = 0;
    await assert.rejects(startIdentity({
        clientId: "2", websiteUsernameId: "ambiguous-aws", customerName: "ANA MARIA LOPEZ PEREZ",
        idempotencyKey: "ambiguous-aws-001", body: { biometricConsent: true, consentVersion },
        requestId: "fixture", identityPolicy: awsPolicy, awsDeps: clients
    }, () => { vmxFallback++; return jsonHttp({}); }), { code: "AWS_TIMEOUT", status: 503 });
    assert.equal(vmxFallback, 0);
});

test("Liveness pendiente no consume OCR ni factura y dos finalizaciones concurrentes sólo llaman una vez al proveedor", async t => {
    const memory = makeModelsMemory();
    t.after(() => memory.restore());
    withAwsEnv(t);
    const policy = {
        primaryProvider: "aws", officialComplement: "verificamex", fallbackEnabled: false,
        providers: { aws: { enabled: true, timeoutSeconds: 15 }, verificamex: { enabled: true, timeoutSeconds: 15 } }
    };
    const clients = makeAwsClients({ livenessStatus: "IN_PROGRESS" });
    let ocrCalls = 0, livenessQueries = 0, officialCalls = [];
    const originalOcr = clients.textractClient.send;
    clients.textractClient.send = command => { ocrCalls++; return originalOcr(command); };
    const request = {
        clientId: "1", websiteUsernameId: "pending-aws", customerName: "ANA MARIA LOPEZ PEREZ",
        idempotencyKey: "pending-aws-001", body: { biometricConsent: true, consentVersion },
        requestId: "fixture", identityPolicy: policy, awsDeps: clients
    };
    const send = makeVerificamexSend({ calls: officialCalls });
    const { row } = await startIdentity(request, send);
    const image = { mimeType: "image/jpeg", base64: SYNTHETIC_JPEG_B64 };
    const input = { frontImage: image, backImage: image, policy };
    const deps = { aws: clients, send, storeEvidenceBytes: makeStoreEvidenceStub() };
    const pending = await completeAwsIdentity(row, input, deps);
    assert.equal(pending.status, "open");
    assert.equal(pending.reason, "LIVENESS_IN_PROGRESS");
    assert.equal(ocrCalls, 0);
    assert.equal(await BillingEvent.countDocuments({ websiteUsernameId: request.websiteUsernameId }), 0);
    const finishedClients = makeAwsClients();
    clients.livenessClient = { send: async command => { livenessQueries++; return finishedClients.livenessClient.send(command); } };
    const results = await Promise.all([completeAwsIdentity(pending, input, deps), completeAwsIdentity(pending, input, deps)]);
    assert.ok(results.some(result => result.status === "verified"));
    assert.equal(livenessQueries, 1);
    assert.equal(ocrCalls, 2);
    assert.equal(officialCalls.length, 2);
    assert.equal(await BillingEvent.countDocuments({ websiteUsernameId: request.websiteUsernameId }), 1);
});

test("Una identidad AWS sola histórica no permite dar PLD por completado y el cobro por sesión no cambia de concepto", async t => {
    const memory = makeModelsMemory();
    t.after(() => memory.restore());
    withAwsEnv(t);
    const owner = { clientId: "2", websiteUsernameId: "history-only-aws" };
    const row = await PldIdentitySession.create({ ...owner, status: "verified", providerMode: "aws_only",
        sessionId: randomUUID(), providerId: "fixture", idempotencyKey: "history-only-001", customerName: "ANA MARIA LOPEZ PEREZ",
        consent: "fixture", uncoveredServices: ["ine_nominal", "curp_renapo"] });
    await PldCase.create({ ...owner, identitySessionId: row.sessionId, identityVerifiedAt: new Date() });
    const profile = { ...owner, webSiteKycStatus: "verified", kycReferenceId: row.providerId, customerName: row.customerName };
    const status = await getWithdrawalPldStatus(owner.clientId, owner.websiteUsernameId, profile);
    assert.equal(status.ready, false);
    assert.ok(status.pending.includes("identity"));
    assert.equal(presentIdentitySession(row).verified, false);
    await Promise.all([recordPldBilling(row, "FINISHED"), recordPldBilling({ ...row, providerMode: "verificamex_v3" }, "FINISHED")]);
    const events = await BillingEvent.find(owner).lean();
    assert.equal(events.length, 1);
    assert.equal(events[0].quantity, 1);
});

test("Consultas oficiales sólo aceptan estados y referencias correspondientes a la respuesta documentada", async t => {
    withAwsEnv(t);
    const ine = { cic: "123456789", idCiudadano: "987654321" };
    for (const body of [
        { data: { valid: true } },
        { data: { object: "ine_validations", status: true, ineNominalList: { status: true, maintenance: true, data: { CIC: ine.cic } } } },
        { data: { object: "ine_validations", status: true, ineNominalList: { status: true, maintenance: false, data: { CIC: "123456780" } } } }
    ]) assert.equal((await validateIneNominalList(ine, { send: async () => jsonHttp(body) })).valid, false);
    const curp = "LOPA900115MDFRZN08";
    for (const body of [
        { data: { valid: true, curp } },
        { data: { citizen: { status: true, codigo: 0, registros: [{ curp: "LOPA900115MDFRZN09", nombres: "ANA", primerApellido: "LOPEZ", fechaNacimiento: "1990-01-15" }] } } },
        { data: { citizen: { status: false, codigo: 1, registros: [{ curp, nombres: "ANA", primerApellido: "LOPEZ", fechaNacimiento: "1990-01-15" }] } } }
    ]) assert.equal((await validateCurpRenapo({ curp }, { send: async () => jsonHttp(body) })).valid, false);
});

test("Configuración de perfil AWS estándar es sólo indicación local, nunca habilita captura ni confirma conectividad", () => {
    const config = getIdentityProviderConfiguration({
        AWS_PROFILE: "perfectflow-fixture", AWS_REGION: "us-east-2",
        AWS_REKOGNITION_LIVENESS_REGION: "us-east-1", AWS_LIVENESS_STREAM_ROLE_ARN: SYNTHETIC_ROLE_ARN
    });
    assert.equal(config.awsProfileConfigured, true);
    assert.equal(config.awsCredentialsConfigured, true);
    assert.equal(config.awsCaptureReady, false);
    assert.ok(!JSON.stringify(config).includes("perfectflow-fixture"));
});


test("Matriz de identidad: cada servicio requerido, proveedor incompatible, cobertura y política histórica", () => {
    const vmex = pickIdentityProviderPolicy(defaultIdentityProviderPolicy());
    const hybrid = pickIdentityProviderPolicy({
        primaryProvider: "aws", officialComplement: "verificamex", fallbackEnabled: true,
        providers: { aws: { enabled: true, timeoutSeconds: 15 }, verificamex: { enabled: true, timeoutSeconds: 15 } }
    });
    assert.deepEqual(validateIdentityProviderPolicy(vmex), []);
    assert.deepEqual(validateIdentityProviderPolicy(hybrid), []);
    assert.equal(evaluateIdentityCoverage(hybrid).evidenceComplete, false);
    assert.equal(evaluateIdentityCoverage(vmex, { aws: false, verificamex: true }).activatable, true);
    const unavailable = evaluateIdentityCoverage(hybrid, { aws: false, verificamex: true });
    assert.equal(unavailable.plannedComplete, true);
    assert.equal(unavailable.completeCoverage, false);
    assert.equal(unavailable.activatable, false);
    for (const { id } of IDENTITY_SERVICES) {
        for (const policy of [vmex, hybrid]) {
            const opposite = policy.serviceAssignments[id] === "aws" ? "verificamex" : "aws";
            for (const disabled of ["none", opposite]) {
                const candidate = { ...policy, serviceAssignments: { ...policy.serviceAssignments, [id]: disabled } };
                assert.equal(evaluateIdentityCoverage(candidate).plannedComplete, false, id);
                assert.ok(validateIdentityProviderPolicy(candidate).length, id);
            }
        }
    }
    for (const assignments of [null, [], {}, { ...hybrid.serviceAssignments, extra: "aws" }]) {
        assert.ok(validateIdentityProviderPolicy({ ...hybrid, serviceAssignments: assignments }).length);
    }
    assert.ok(validateIdentityProviderPolicy({ ...vmex, fallbackEnabled: true,
        providers: { ...vmex.providers, aws: { enabled: true, timeoutSeconds: 15 } } }).length);
    const snapshot = snapshotIdentityProviderPolicy({ ...hybrid, version: 8 });
    hybrid.serviceAssignments.ine_nominal = "none";
    hybrid.providers.verificamex.timeoutSeconds = 42;
    assert.equal(snapshot.version, 8);
    assert.equal(snapshot.serviceAssignments.ine_nominal, "verificamex");
    assert.equal(snapshot.providers.verificamex.timeoutSeconds, 15);
});

test("Costo AWS parcial: OCR frontal confirmado y reverso incierto no inventan comparación ni complemento", async t => {
    const memory = makeModelsMemory();
    t.after(() => memory.restore());
    withAwsEnv(t);
    const policy = {
        version: 4, primaryProvider: "aws", officialComplement: "verificamex", fallbackEnabled: false,
        providers: { aws: { enabled: true, timeoutSeconds: 15 }, verificamex: { enabled: true, timeoutSeconds: 15 } }
    };
    const clients = makeAwsClients();
    const originalSend = clients.textractClient.send;
    let calls = 0;
    clients.textractClient.send = command => {
        calls++;
        if (calls === 2) throw Object.assign(new Error("fixture timeout"), { name: "TimeoutError" });
        return originalSend(command);
    };
    const vmxCalls = [];
    const send = makeVerificamexSend({ calls: vmxCalls });
    const { row } = await startIdentity({
        clientId: "1", websiteUsernameId: "partial-ocr", customerName: "ANA MARIA LOPEZ PEREZ",
        idempotencyKey: "idem-partial-ocr-01", body: { biometricConsent: true, consentVersion },
        requestId: "fixture", identityPolicy: policy, awsDeps: clients
    }, send);
    const changedPolicy = { ...policy, version: 5, officialComplement: "none", providers: {
        ...policy.providers, verificamex: { enabled: false, timeoutSeconds: 30 }
    } };
    await assert.rejects(completeAwsIdentity(row, {
        frontImage: { mimeType: "image/jpeg", base64: SYNTHETIC_JPEG_B64 },
        backImage: { mimeType: "image/jpeg", base64: SYNTHETIC_JPEG_B64 },
        policy: changedPolicy
    }, { aws: clients, send, storeEvidenceBytes: makeStoreEvidenceStub() }), { code: "AWS_TIMEOUT" });
    const partial = await PldIdentitySession.findById(row._id).lean();
    assert.equal(partial.status, "review");
    assert.equal(partial.policySnapshot.version, 4);
    assert.ok(partial.files.some(file => file.type === "LIVENESS_AUDIT_1"));
    assert.equal(vmxCalls.length, 0);
    const bills = await BillingEvent.find({ clientId: "1", websiteUsernameId: "partial-ocr" }).lean();
    assert.equal(bills.length, 1);
    assert.equal(bills[0].providerExecution.policyVersion, 4);
    assert.deepEqual(bills[0].providerExecution.steps.map(step => [step.service, step.status]), [
        ["face_liveness", "accepted"], ["ine_ocr_front", "accepted"], ["ine_ocr_back", "uncertain"]
    ]);
    const replay = await completeAwsIdentity(partial, { policy: changedPolicy }, { aws: clients });
    assert.equal(replay.status, "review");
    assert.equal(calls, 2);
    assert.equal(await BillingEvent.countDocuments({ websiteUsernameId: "partial-ocr" }), 1);
});

test("El portal prepara, autoriza una vez con STS y completa AWS sólo para el retiro vinculado", async t => {
    const memory = makeModelsMemory();
    t.after(() => memory.restore());
    withAwsEnv(t);
    const policy = {
        version: 4, primaryProvider: "aws", officialComplement: "verificamex", fallbackEnabled: true,
        providers: { aws: { enabled: true, timeoutSeconds: 15 }, verificamex: { enabled: true, timeoutSeconds: 15 } }
    };
    const aws = makeAwsClients();
    let createCount = 0, authorizationCount = 0;
    const original = aws.livenessClient.send;
    aws.livenessClient.send = command => {
        if (command.constructor.name === "CreateFaceLivenessSessionCommand") createCount++;
        return original(command);
    };
    aws.stsClient = { send: async command => {
        authorizationCount++;
        assert.equal(command.constructor.name, "AssumeRoleCommand");
        assert.equal(command.input.RoleArn, SYNTHETIC_ROLE_ARN);
        assert.equal(command.input.DurationSeconds, 900);
        assert.deepEqual(JSON.parse(command.input.Policy).Statement, [
            { Effect: "Allow", Action: "rekognition:StartFaceLivenessSession", Resource: "*",
                Condition: { StringEquals: { "aws:RequestedRegion": "us-east-1" } } }
        ]);
        return { Credentials: { AccessKeyId: "synthetic-stream-only", SecretAccessKey: "synthetic-stream-secret",
            SessionToken: "synthetic-stream-token", Expiration: new Date(Date.now() + 900000) } };
    } };
    const withdrawalSessionId = randomUUID();
    const request = { clientId: "1", websiteUsernameId: "streaming-portal-fixture", customerName: "ANA MARIA LOPEZ PEREZ",
        withdrawalSessionId, idempotencyKey: "streaming-portal-key", body: { biometricConsent: true, consentVersion },
        requestId: "fixture", identityPolicy: policy, awsDeps: aws };
    const send = makeVerificamexSend();
    const { row } = await startIdentity(request, send);
    assert.equal(row.status, "open");
    assert.equal(row.providerStatus, "PREPARED");
    assert.equal(row.awsWithdrawalSessionId, withdrawalSessionId);
    assert.equal(row.awsLivenessSessionId, undefined);
    assert.equal(createCount, 0);
    await assert.rejects(completeAwsIdentity(row, { frontImage: {}, backImage: {}, policy }, { aws, send }),
        { code: "AWS_LIVENESS_CAPTURE_REQUIRED" });
    await assert.rejects(openDeferredAwsIdentity(row, { withdrawalSessionId: randomUUID() }, { aws }), { code: "PLD_SESSION_NOT_FOUND" });
    await assert.rejects(startIdentity({ ...request, withdrawalSessionId: randomUUID(), idempotencyKey: "different-withdrawal-key" }, send),
        { code: "PLD_IDENTITY_CONFLICT" });
    const results = await Promise.allSettled([
        openDeferredAwsIdentity(row, { withdrawalSessionId }, { aws, send }),
        openDeferredAwsIdentity(row, { withdrawalSessionId }, { aws, send })
    ]);
    const opened = results.find(result => result.status === "fulfilled")?.value;
    assert.ok(opened);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(results.find(result => result.status === "rejected").reason.code, "AWS_LIVENESS_CAPTURE_ALREADY_STARTED");
    assert.equal(createCount, 1);
    assert.equal(authorizationCount, 1);
    assert.ok(opened.awsLiveness.sessionId);
    assert.equal(opened.awsLiveness.region, "us-east-1");
    let persisted = await PldIdentitySession.findById(row._id).lean();
    assert.equal(persisted.awsLivenessSessionId, opened.awsLiveness.sessionId);
    assert.ok(persisted.awsCredentialsIssuedAt);
    assert.ok(!JSON.stringify(persisted).includes("synthetic-stream-secret"));
    assert.ok(!JSON.stringify(persisted).includes("synthetic-stream-token"));
    assert.equal(presentIdentitySession(persisted).awsLiveness, undefined);
    await assert.rejects(openDeferredAwsIdentity(persisted, { withdrawalSessionId }, { aws, send }), { code: "AWS_LIVENESS_CAPTURE_ALREADY_STARTED" });
    const completed = await completeAwsIdentity(persisted, {
        frontImage: { mimeType: "image/jpeg", base64: SYNTHETIC_JPEG_B64 },
        backImage: { mimeType: "image/jpeg", base64: SYNTHETIC_JPEG_B64 }, policy
    }, { aws, send, storeEvidenceBytes: makeStoreEvidenceStub() });
    assert.equal(completed.status, "verified");
    assert.equal(await BillingEvent.countDocuments({ websiteUsernameId: request.websiteUsernameId }), 1);
    assert.ok(!completed.files.some(file => file.type === "VIDEO"));
});

test("Expiración local no acredita una prueba de vida ni un costo cero; el intento abierto no se reemite", async t => {
    const memory = makeModelsMemory();
    t.after(() => memory.restore());
    withAwsEnv(t);
    const policy = { primaryProvider: "aws", officialComplement: "verificamex", fallbackEnabled: false,
        providers: { aws: { enabled: true, timeoutSeconds: 15 }, verificamex: { enabled: true, timeoutSeconds: 15 } } };
    const withdrawalSessionId = randomUUID();
    const aws = makeAwsClients();
    aws.stsClient = { send: async () => ({ Credentials: { AccessKeyId: "fixture", SecretAccessKey: "fixture",
        SessionToken: "fixture", Expiration: new Date(Date.now() + 900000) } }) };
    const request = { clientId: "1", websiteUsernameId: "expired-portal-fixture", customerName: "ANA MARIA LOPEZ PEREZ",
        withdrawalSessionId, idempotencyKey: "expired-portal-001", body: { biometricConsent: true, consentVersion },
        requestId: "fixture", identityPolicy: policy, awsDeps: aws };
    const send = makeVerificamexSend();
    const { row } = await startIdentity(request, send);
    await openDeferredAwsIdentity(row, { withdrawalSessionId }, { aws, send });
    await PldIdentitySession.updateOne({ _id: row._id }, { $set: { awsLivenessExpiresAt: new Date(Date.now() - 1000) } });
    const expired = await refreshIdentity(await PldIdentitySession.findById(row._id).lean(), { localOnly: true });
    assert.equal(expired.status, "unavailable");
    assert.equal(expired.reason, "LIVENESS_EXPIRED");
    assert.equal(expired.providerStatus, "LOCAL_EXPIRY_UNCONFIRMED");
    assert.ok(expired.providerSteps.some(step => step.status === "uncertain"));
    assert.equal(expired.activeKey, undefined);
    assert.equal(await BillingEvent.countDocuments({ websiteUsernameId: request.websiteUsernameId }), 0);
    const replay = await startIdentity(request, send);
    assert.equal(replay.row.sessionId, row.sessionId);
    assert.equal(replay.row.status, "unavailable");
    await assert.rejects(openDeferredAwsIdentity(expired, { withdrawalSessionId }, { aws, send }), { code: "LIVENESS_EXPIRED" });
    const fresh = await startIdentity({ ...request, idempotencyKey: "expired-portal-new-consent" }, send);
    assert.notEqual(fresh.row.sessionId, row.sessionId);
    assert.equal(fresh.row.providerStatus, "PREPARED");
});

test("Un fallo STS previo a Create permite respaldo integral, un timeout de Create jamás activa otro proveedor", async t => {
    const memory = makeModelsMemory();
    t.after(() => memory.restore());
    withAwsEnv(t);
    const policy = { primaryProvider: "aws", officialComplement: "verificamex", fallbackEnabled: true,
        providers: { aws: { enabled: true, timeoutSeconds: 15 }, verificamex: { enabled: true, timeoutSeconds: 15 } } };
    const calls = [];
    const send = makeVerificamexSend({ calls });
    for (const [index, uncertain] of [false, true].entries()) {
        const aws = makeAwsClients({ createError: uncertain ? Object.assign(new Error("fixture"), { name: "TimeoutError" }) : null });
        aws.stsClient = { send: async () => {
            if (!uncertain) throw new Error("fixture STS unavailable");
            return { Credentials: { AccessKeyId: "fixture", SecretAccessKey: "fixture",
                SessionToken: "fixture", Expiration: new Date(Date.now() + 900000) } };
        } };
        const withdrawalSessionId = randomUUID();
        const { row } = await startIdentity({ clientId: "1", websiteUsernameId: "stream-fail-" + index, customerName: "ANA MARIA LOPEZ PEREZ",
            withdrawalSessionId, idempotencyKey: "stream-fail-key-" + index, body: { biometricConsent: true, consentVersion },
            requestId: "fixture", identityPolicy: policy, awsDeps: aws }, send);
        if (!uncertain) {
            const opened = await openDeferredAwsIdentity(row, { withdrawalSessionId }, { aws, send });
            assert.equal(opened.identity.providerMode, "verificamex_v3");
            assert.equal(opened.identity.sessionId, row.sessionId);
            assert.equal(opened.identity.fallbackUsed, true);
            assert.equal(opened.credentials, undefined);
        } else {
            await assert.rejects(openDeferredAwsIdentity(row, { withdrawalSessionId }, { aws, send }), { code: "AWS_TIMEOUT" });
            const persisted = await PldIdentitySession.findById(row._id).lean();
            assert.equal(persisted.providerMode, "aws_verificamex_hybrid");
            assert.equal(persisted.reason, "RECONCILIATION_PENDING");
            assert.ok(persisted.activeKey);
            assert.ok(persisted.providerSteps.some(step => step.status === "uncertain"));
        }
    }
    assert.equal(calls.filter(url => url.includes("v3/identity/sessions")).length, 1);
    assert.equal(await BillingEvent.countDocuments({}), 0);
});
