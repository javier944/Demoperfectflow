import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readStandaloneIdentityPolicy, saveStandaloneIdentityPolicy, defaultStandaloneIdentityServices, normalizeStandaloneIdentityServices,
    resolveStandaloneIdentityService, standaloneIdentityConfiguration } from "../src/services/standaloneIdentityPolicy.service.js";
import { runStandaloneIdentityOperation, getStandaloneIdentityOperation } from "../src/services/standaloneIdentityOperation.service.js";
import { executeStandaloneIdentityProvider, standaloneIdentityInput } from "../src/services/standaloneIdentityProvider.service.js";

const env = { AWS_PROFILE: "synthetic-test", AWS_REGION: "us-east-1", VERIFICAMEX_API_KEY: "synthetic-key-not-real",
    IDENTITY_SERVICE_EVIDENCE_KEY: "a".repeat(64), PLD_IDENTITY_ENABLED: "false" };
const img = { mimeType: "image/png", base64: Buffer.from("89504e470d0a1a0a", "hex").toString("base64") };
const body = { websiteUsernameId: "synthetic-user", consent: true, image: img };
const json = data => ({ ok: true, json: async () => data });
const copy = row => structuredClone(row);
const match = (row, filter) => Object.entries(filter).every(([key, value]) => row[key] === value);
function memoryStore(keys) {
    const rows = [];
    return {
        rows,
        findOne(filter) {
            let sorted = false;
            const query = { sort() { sorted = true; return query; }, select() { return query; }, async lean() {
                const result = rows.filter(row => match(row, filter));
                return copy(sorted ? result.sort((a, b) => b.version - a.version)[0] : result[0]);
            } };
            return query;
        },
        async create(row) {
            if (keys.some(fields => rows.some(existing => fields.every(field => existing[field] === row[field])))) throw Object.assign(new Error("duplicate"), { code: 11000 });
            rows.push(copy(row));
            return copy(row);
        },
        async updateOne(filter, update) {
            const row = rows.find(row => match(row, filter));
            if (row) Object.assign(row, copy(update.$set));
            return { matchedCount: row ? 1 : 0 };
        }
    };
}

test("OCR AWS independiente conserva geometría y confianza antes de interpretar nombre", async () => {
    const line = (Text, Top, Left = 0.24, Confidence = 99) => ({
        BlockType: "LINE", Text, Confidence, Geometry: { BoundingBox: { Top, Left, Width: 0.14, Height: 0.02 } }
    });
    const blocks = [line("ANA MARÍA", 0.19), line("DOMICILIO", 0.23), line("PÉREZ", 0.155),
        line("NOMBRE: LÓPEZ", 0.12), line("CURP LOPA900105MDFRZN09", 0.45), line("SEXO", 0.16, 0.72)];
    let calls = 0;
    const textractClient = { async send() { calls++; return { Blocks: blocks }; } };
    const input = standaloneIdentityInput("ine_ocr_front", body);
    const result = await executeStandaloneIdentityProvider({ serviceId: "ine_ocr_front", provider: "aws", input,
        timeoutSeconds: 15 }, { env, textractClient });
    assert.equal(result.fields.primer_apellido, "LÓPEZ");
    assert.equal(result.fields.segundo_apellido, "PÉREZ");
    assert.equal(result.fields.nombres, "ANA MARÍA");
    assert.equal(result.fields.fecha_nacimiento, "1990-01-05");
    assert.equal(result.linesDetected, blocks.length);
    assert.equal(result.officialValidation, false);
    assert.equal(calls, 1);
    blocks[2].Confidence = 40;
    const uncertain = await executeStandaloneIdentityProvider({ serviceId: "ine_ocr_front", provider: "aws", input,
        timeoutSeconds: 15 }, { env, textractClient });
    assert.equal(uncertain.fields.nombres, "");
    assert.equal(uncertain.fields.primer_apellido, "");
    assert.equal(calls, 2);
});

test("OCR AWS de reverso usa los bloques originales y conserva consistencia interna", async () => {
    const line = (Text, Top, Left = 0.1, Confidence = 99) => ({
        BlockType: "LINE", Text, Confidence, Geometry: { BoundingBox: { Top, Left, Width: Text.length * 0.024, Height: 0.03 } }
    });
    const blocks = [line("<<1234987654321", 0.78, 0.462), line("9001158M3012316MEX<01<<12345<5", 0.817),
        line("IDMEX1234567897", 0.78)];
    let calls = 0;
    const textractClient = { async send() { calls++; return { Blocks: blocks }; } };
    const input = standaloneIdentityInput("ine_ocr_back", body);
    const run = () => executeStandaloneIdentityProvider({ serviceId: "ine_ocr_back", provider: "aws", input,
        timeoutSeconds: 15 }, { env, textractClient });
    const result = await run();
    assert.deepEqual(result.fields, { cic: "123456789", id_ciudadano: "987654321", mrzDetected: true });
    assert.equal(result.documentConsistency.birthDateYYMMDD, "900115");
    assert.equal(result.officialValidation, false);
    assert.equal(result.linesDetected, blocks.length);
    blocks[0].Confidence = 60;
    const uncertain = await run();
    assert.equal(uncertain.fields.id_ciudadano, null);
    assert.equal(uncertain.documentConsistency.birthDateYYMMDD, null);
    assert.equal(calls, 2);
});

test("OCR no depende del rol de captura ni de la activacion de expediente PLD", () => {
    const data = standaloneIdentityConfiguration(env);
    assert.equal(data.ine_ocr_front.aws, true);
    assert.equal(data.face_liveness.aws, false);
    assert.equal(data.ine_nominal.aws, false);
    const ready = { ...env, AWS_LIVENESS_CAPTURE_ENABLED: "true", AWS_REKOGNITION_LIVENESS_REGION: "us-east-1", AWS_LIVENESS_STREAM_ROLE_ARN: "arn:aws:iam::123456789012:role/SyntheticTest" };
    assert.equal(standaloneIdentityConfiguration(ready).face_liveness.aws, true);
});

test("configuracion independiente, por comercio, versionada y desactivada inicialmente", async () => {
    const store = memoryStore([["clientId", "version"], ["clientId", "changeId"]]);
    const initial = await readStandaloneIdentityPolicy("test-1", env, store);
    assert.equal(initial.policy.version, 0);
    assert.equal(Object.values(initial.policy.services).every(item => !item.enabled), true);
    await assert.rejects(resolveStandaloneIdentityService("test-1", "ine_ocr_front", env, store), { code: "IDENTITY_SERVICE_DISABLED" });
    const services = defaultStandaloneIdentityServices();
    services.ine_ocr_front = { enabled: true, primaryProvider: "aws", fallbackProvider: "verificamex", timeoutSeconds: 15 };
    const config = { expectedVersion: 0, changeId: randomUUID(), reason: "Prueba sintetica independiente", services };
    const actor = { role: "admin", userId: "test", username: "test" };
    const saved = await saveStandaloneIdentityPolicy("test-1", config, actor, {}, env, store);
    assert.equal(saved.policy.version, 1);
    const replay = await saveStandaloneIdentityPolicy("test-1", config, actor, {}, env, store);
    assert.equal(replay.policy.version, 1);
    const another = await readStandaloneIdentityPolicy("test-2", env, store);
    assert.equal(another.policy.services.ine_ocr_front.enabled, false);
    const resolved = await resolveStandaloneIdentityService("test-1", "ine_ocr_front", env, store);
    assert.equal(resolved.fallbackProvider, "verificamex");
    await assert.rejects(saveStandaloneIdentityPolicy("test-1", { ...config, changeId: randomUUID() }, actor, {}, env, store), { code: "IDENTITY_SERVICE_VERSION_CONFLICT" });
    await assert.rejects(saveStandaloneIdentityPolicy("test-1", config, { ...actor, role: "operator" }, {}, env, store), { code: "PROVIDER_ADMIN_REQUIRED" });
    await assert.rejects(readStandaloneIdentityPolicy("test-2", { ...env, PERFECT_FLOW_DEPLOYMENT_CLIENT_ID: "test-1" }, store), { code: "DEPLOYMENT_CLIENT_FORBIDDEN" });
    services.face_liveness = { enabled: false, primaryProvider: "verificamex" };
    assert.throws(() => normalizeStandaloneIdentityServices(services, env), { code: "INVALID_IDENTITY_SERVICE_POLICY" });
});

test("AWS OCR hace una lectura y devuelve solamente la cara solicitada; comparar fotos no es prueba de vida", async () => {
    const sent = [];
    const textractClient = { send: async command => { sent.push(command); return { Blocks: [{ BlockType: "LINE", Text: "NOMBRE" }] }; } };
    const front = await executeStandaloneIdentityProvider({ serviceId: "ine_ocr_front", provider: "aws", input: standaloneIdentityInput("ine_ocr_front", body), timeoutSeconds: 5 }, { env, textractClient });
    assert.equal(front.side, "front");
    assert.equal(front.officialValidation, false);
    assert.equal(sent.length, 1);
    assert.ok(Buffer.isBuffer(sent[0].input.Document.Bytes));
    const rekognitionClient = { send: async () => ({ FaceMatches: [{ Similarity: 97.1 }] }) };
    const result = await executeStandaloneIdentityProvider({ serviceId: "face_comparison", provider: "aws", input: standaloneIdentityInput("face_comparison", { ...body, sourceImage: img, targetImage: img }), timeoutSeconds: 5 }, { env, rekognitionClient });
    assert.deepEqual(result, { match: true, similarity: 97.1, threshold: 90, livenessValidated: false });
});

test("Verificamex usa endpoints independientes documentados y no acepta resultados ambiguos", async () => {
    const calls = [];
    const send = async (url, options) => { calls.push({ url, body: JSON.parse(options.body) }); return json({ data: { object: "obverse_ocr_readings", parse_ocr: [{ type: "Name", source: "OCR", value: "synthetic" }] } }); };
    const result = await executeStandaloneIdentityProvider({ serviceId: "ine_ocr_front", provider: "verificamex", input: standaloneIdentityInput("ine_ocr_front", body), timeoutSeconds: 5 }, { env, send });
    assert.equal(result.fields.nombres, "SYNTHETIC");
    assert.ok(calls[0].url.endsWith("/v1/ocr/obverse"));
    assert.ok(calls[0].body.ine_front.startsWith("data:image/png;base64,"));
    const compare = await executeStandaloneIdentityProvider({ serviceId: "face_comparison", provider: "verificamex", input: standaloneIdentityInput("face_comparison", { ...body, sourceImage: img, targetImage: img }), timeoutSeconds: 5 }, {
        env, send: async () => json({ data: { object: "compare_face", isMatch: false } })
    });
    assert.equal(compare.match, false);
    assert.equal(compare.livenessValidated, false);
    await assert.rejects(executeStandaloneIdentityProvider({ serviceId: "face_comparison", provider: "verificamex", input: standaloneIdentityInput("face_comparison", { ...body, sourceImage: img, targetImage: img }), timeoutSeconds: 5 }, {
        env, send: async () => json({ data: { object: "compare_face", isMatch: "false" } })
    }), { code: "IDENTITY_PROVIDER_RESPONSE_INVALID" });
});

function fixture(execute) {
    const store = memoryStore([["clientId", "serviceId", "idempotencyKey"]]);
    const billing = [];
    const deps = { env, store, execute, resolve: async () => ({ version: 1, primaryProvider: "aws", fallbackProvider: "verificamex", timeoutSeconds: 5 }),
        transaction: op => op({ synthetic: true }), bill: async values => billing.push(copy(values)) };
    const request = { clientId: "test-1", serviceId: "ine_ocr_front", idempotencyKey: "test-request", body };
    return { store, billing, deps, request };
}
test("el respaldo confirmado factura una sola vez y no almacena imagen en claro ni expediente", async () => {
    const calls = [];
    const { store, billing, deps, request } = fixture(async ({ provider }) => {
        calls.push(provider);
        if (provider === "aws") throw Object.assign(new Error("unreachable"), { requestNotSentConfirmed: true });
        return { side: "front", fields: { nombres: "SYNTHETIC" } };
    });
    const result = await runStandaloneIdentityOperation(request, deps);
    assert.equal(result.provider, "verificamex");
    assert.equal(result.fallbackUsed, true);
    assert.deepEqual(calls, ["aws", "verificamex"]);
    assert.deepEqual(result.steps.map(item => item.status), ["not_sent", "accepted"]);
    assert.equal(billing.length, 1);
    assert.equal(billing[0].eventType, "identity_ocr_front");
    assert.equal(billing[0].verificationSource, "verificamex");
    assert.equal(billing[0].providerExecution.steps[0].status, "not_sent");
    assert.ok(!JSON.stringify(store.rows).includes("SYNTHETIC"));
    assert.ok(!JSON.stringify(store.rows).includes(img.base64));
    const replay = await runStandaloneIdentityOperation(request, deps);
    assert.deepEqual(replay.result, result.result);
    assert.equal(billing.length, 1);
    await assert.rejects(runStandaloneIdentityOperation({ ...request, body: { ...body, websiteUsernameId: "different" } }, deps), { code: "IDENTITY_SERVICE_IDEMPOTENCY_CONFLICT" });
    await assert.rejects(getStandaloneIdentityOperation("test-2", result.operationId, deps), { code: "IDENTITY_OPERATION_NOT_FOUND" });
    assert.deepEqual((await getStandaloneIdentityOperation("test-1", result.operationId, deps)).result, result.result);
});

test("timeout no provoca respaldo ni factura; la operacion queda incierta", async () => {
    let attempts = 0;
    const { store, billing, deps, request } = fixture(async () => { attempts++; throw new Error("timeout"); });
    await assert.rejects(runStandaloneIdentityOperation(request, deps), { code: "IDENTITY_SERVICE_UNAVAILABLE" });
    await assert.rejects(runStandaloneIdentityOperation(request, deps), { code: "IDENTITY_SERVICE_UNAVAILABLE" });
    assert.equal(attempts, 1);
    assert.equal(billing.length, 0);
    assert.equal(store.rows[0].providerSteps[0].status, "uncertain");
    assert.equal(store.rows[0].status, "unavailable");
});

test("se exige consentimiento y no se permite usar imagen como liveness", async () => {
    assert.throws(() => standaloneIdentityInput("ine_ocr_front", { ...body, consent: false }), { code: "IDENTITY_SERVICE_CONSENT_REQUIRED" });
    assert.throws(() => standaloneIdentityInput("face_liveness", body), { code: "IDENTITY_SERVICE_UNKNOWN" });
    const { deps, request } = fixture(async () => { throw new Error("must not call a provider"); });
    await assert.rejects(runStandaloneIdentityOperation({ ...request, serviceId: "face_liveness" }, deps), { code: "IDENTITY_SERVICE_UNKNOWN" });
});

test("reverso, Lista Nominal, CURP y SAT son operaciones aisladas", async () => {
    const run = (serviceId, fields, send, providerDeps = {}) => executeStandaloneIdentityProvider({
        serviceId, provider: "verificamex", input: standaloneIdentityInput(serviceId, { ...body, ...fields }), timeoutSeconds: 5
    }, { env, send, ...providerDeps });
    const back = await run("ine_ocr_back", {}, async (url, options) => {
        assert.ok(url.endsWith("/v1/ocr/reverse"));
        assert.ok(JSON.parse(options.body).ine_back);
        return json({ data: { object: "mrz_identifications", mrz: { doc_number: "000000001", first_optional: "<<000000002<<" } } });
    });
    assert.equal(back.fields.cic, "000000001");
    assert.equal(back.fields.id_ciudadano, "000000002");
    const full = await run("ine_ocr_back", {}, async () => json({ data: { object: "mrz_identifications",
        mrz: { doc_number: "000000001", first_optional: "<<0123000000002" } } }));
    assert.equal(full.fields.id_ciudadano, "000000002");
    const partial = await run("ine_ocr_back", {}, async () => json({ data: { object: "mrz_identifications",
        mrz: { doc_number: "000000001", first_optional: "<<0123000000" } } }));
    assert.equal(partial.fields.id_ciudadano, null);
    const ine = await run("ine_nominal", { cic: "000000001", idCiudadano: "000000002", model: "D" }, async (url, options) => {
        assert.ok(url.endsWith("/v1/scraping/ine"));
        assert.equal(JSON.parse(options.body).model, "D");
        return json({ data: { object: "ine_validations", status: false, ineNominalList: { status: false, maintenance: false } } });
    });
    assert.equal(ine.valid, false);
    await assert.rejects(run("ine_nominal", { cic: "000000001", idCiudadano: "000000002" }, async () =>
        json({ data: { object: "ine_validations", status: false, ineNominalList: { status: false, maintenance: true } } })), { code: "IDENTITY_PROVIDER_RESPONSE_INVALID" });
    const curp = "ZZZZ000101HZZZZZ00";
    const renapo = await run("curp_renapo", { curp }, async (url, options) => {
        assert.ok(url.endsWith("/v1/scraping/renapo"));
        assert.equal(JSON.parse(options.body).curp, curp);
        return json({ data: { object: "citizeninformations", citizen: { status: true, codigo: 0, registros: [{ curp, nombres: "TEST", primerApellido: "TEST" }] } } });
    });
    assert.equal(renapo.valid, true);
    const sat = await run("fiscal_rfc_validation", { rfc: "ZZZZ000101ZZ0" }, async () => { throw new Error("unexpected remote call"); }, {
        querySat: async value => { assert.equal(value, "ZZZZ000101ZZ0"); return { satValid: true, registeredName: "TEST" }; }
    });
    assert.deepEqual(sat, { checked: true, valid: true, registeredName: "TEST" });
});
