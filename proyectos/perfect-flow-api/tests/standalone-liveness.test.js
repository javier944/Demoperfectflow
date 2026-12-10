import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import StandaloneLivenessSession from "../src/models/StandaloneLivenessSession.js";
import BillingEvent from "../src/models/BillingEvent.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { StandaloneLivenessService } from "../src/services/standaloneLiveness.service.js";
import { openEvidence, evidenceKey } from "../src/services/pldEvidence.service.js";

const key = "a".repeat(64);
const syntheticImage = Buffer.from([255, 216, 255, 224, 0, 4, 255, 217]);
const providerId = "e2444f81-4943-4c29-a017-f6e93e36dc2c";
const startTime = Date.UTC(2026, 0, 15, 12);
const env = { IDENTITY_SERVICE_EVIDENCE_KEY: key, AWS_REKOGNITION_LIVENESS_REGION: "us-east-1" };

async function scenario(handler) {
    const db = installMemoryDatabase([StandaloneLivenessSession, BillingEvent]);
    let instant = startTime;
    let creates = 0, sts = 0, gets = 0;
    let policyEnabled = true;
    let providerResult = { status: "SUCCEEDED", confidence: 98, passed: true, referenceImageBytes: syntheticImage, auditImages: [syntheticImage] };
    let createError = false, getError = false;
    const service = new StandaloneLivenessService({
        env, now: () => new Date(instant),
        policy: async (clientId, serviceId) => {
            assert.equal(serviceId, "face_liveness");
            if (!policyEnabled) throw Object.assign(new Error("disabled"), { code: "IDENTITY_SERVICE_DISABLED", status: 403 });
            return { clientId, serviceId, version: 2, primaryProvider: "aws", fallbackProvider: null, timeoutSeconds: 15 };
        },
        credentials: async ({ region }) => {
            sts++;
            assert.equal(region, "us-east-1");
            return { accessKeyId: "LOCAL_TEST", secretAccessKey: "LOCAL_TEST", sessionToken: "LOCAL_TEST", expiration: new Date(instant + 900000).toISOString() };
        },
        createSession: async ({ clientRequestToken }) => {
            creates++;
            assert.match(clientRequestToken, /^[a-f0-9-]{36}$/i);
            if (createError) throw new Error("local simulated uncertainty");
            return { livenessSessionId: providerId, region: "us-east-1" };
        },
        getResult: async ({ livenessSessionId }) => {
            gets++;
            assert.equal(livenessSessionId, providerId);
            if (getError) throw new Error("local simulated uncertainty");
            return providerResult;
        }
    });
    const create = (clientId = "1", username = "local-test-person", idempotencyKey = "local-key-01") =>
        service.create({ clientId, body: { websiteUsernameId: username }, idempotencyKey, baseUrl: "http://localhost:4100" });
    const tokenOf = response => new URLSearchParams(new URL(response.portalUrl).hash.slice(1)).get("token");
    try {
        await handler({ db, service, create, tokenOf, calls: () => ({ creates, sts, gets }), advance: ms => { instant += ms; },
            setResult: value => { providerResult = value; }, failCreate: () => { createError = true; },
            failGet: value => { getError = value; }, disable: () => { policyEnabled = false; } });
    } finally { db.restore(); }
}

test("la captura independiente no requiere perfil PLD ni INE y el enlace se repite sin generar otra sesión", async () => scenario(async ({ service, create, tokenOf, calls }) => {
    const first = await create();
    const replay = await create();
    assert.equal(first.sessionId, replay.sessionId);
    assert.equal(first.portalUrl, replay.portalUrl);
    assert.equal(first.status, "prepared");
    assert.equal(calls().creates, 0);
    const rows = await StandaloneLivenessSession.find().lean();
    assert.equal(rows.length, 1);
    assert.notEqual(rows[0].tokenHash, tokenOf(first));
    assert(!JSON.stringify(rows[0]).includes(tokenOf(first)));
    await assert.rejects(() => create("1", "otro-usuario"), { code: "IDEMPOTENCY_CONFLICT" });
    await assert.rejects(() => create("1", "local-test-person", "local-key-02"), { code: "LIVENESS_SESSION_ACTIVE" });
    await assert.rejects(() => service.status("2", first.sessionId), { code: "LIVENESS_SESSION_NOT_FOUND" });
    await assert.rejects(() => service.state(first.sessionId, "b".repeat(64)), { code: "LIVENESS_SESSION_NOT_FOUND" });
    await assert.rejects(() => service.create({ clientId: "1", body: { websiteUsernameId: "x", frontImage: "abc" }, idempotencyKey: "local-key-03" }), { code: "LIVENESS_INVALID_BODY" });
    assert.equal(await BillingEvent.countDocuments({}), 0);
}));

test("el usuario debe consentir y la configuración se comprueba otra vez antes de abrir la cámara", async () => scenario(async ({ service, create, tokenOf, calls, disable }) => {
    const session = await create();
    const token = tokenOf(session);
    await assert.rejects(() => service.start(session.sessionId, token, { consent: false }), { code: "LIVENESS_CONSENT_REQUIRED" });
    await assert.rejects(() => service.start(session.sessionId, token, { consent: true, image: "abc" }), { code: "LIVENESS_CONSENT_REQUIRED" });
    disable();
    await assert.rejects(() => service.start(session.sessionId, token, { consent: true }), { code: "IDENTITY_SERVICE_DISABLED" });
    assert.deepEqual(calls(), { sts: 0, creates: 0, gets: 0 });
}));

test("captura en vivo abre una sola sesión, consulta resultado AWS en servidor y factura una vez con evidencia cifrada", async () => scenario(async ({ service, create, tokenOf, calls }) => {
    const session = await create();
    const token = tokenOf(session);
    const attempts = await Promise.allSettled([
        service.start(session.sessionId, token, { consent: true }),
        service.start(session.sessionId, token, { consent: true })
    ]);
    const fulfilled = attempts.filter(value => value.status === "fulfilled");
    assert.equal(fulfilled.length, 1);
    const opened = fulfilled[0].value;
    assert.equal(opened.awsLiveness.sessionId, providerId);
    assert.equal(opened.awsLiveness.region, "us-east-1");
    assert.equal(opened.credentials.sessionToken, "LOCAL_TEST");
    assert.equal(calls().creates, 1);
    assert.equal(calls().sts, 1);
    const raw = await StandaloneLivenessSession.findOne({ sessionId: session.sessionId }).lean();
    assert(raw.consentAt instanceof Date);
    assert.equal(raw.consentVersion, "standalone-liveness-v1");
    assert(!JSON.stringify(raw).includes("LOCAL_TEST"));
    assert.equal((await service.state(session.sessionId, token)).credentials, undefined);
    await assert.rejects(() => service.result(session.sessionId, token, { passed: true }), { code: "LIVENESS_INVALID_BODY" });
    const states = await Promise.all([
        service.result(session.sessionId, token, {}),
        service.status("1", session.sessionId)
    ]);
    assert(states.some(state => state.status === "verified"));
    assert.equal((await service.status("1", session.sessionId)).verified, true);
    assert.equal(calls().gets, 1);
    assert.equal(await BillingEvent.countDocuments({ eventType: "identity_face_liveness" }), 1);
    const billing = await BillingEvent.findOne({ eventType: "identity_face_liveness" }).lean();
    assert.equal(billing.referenceType, "standalone_identity_session");
    assert.equal(billing.referenceId, session.sessionId);
    assert.equal(billing.providerExecution.steps[0].service, "face_liveness");
    assert.equal(billing.providerExecution.steps[0].provider, "aws");
    assert.equal(billing.quantity, 1);
    const final = await StandaloneLivenessSession.findOne({ sessionId: session.sessionId }).lean();
    assert.equal(final.evidenceCount, 2);
    const decoded = JSON.parse(openEvidence(Buffer.from(final.sealedEvidence, "base64"),
        JSON.stringify(["1", "local-test-person", session.sessionId, "capture"]), evidenceKey(key)));
    assert.equal(decoded.referenceImage, syntheticImage.toString("base64"));
    assert(!JSON.stringify(final).includes(syntheticImage.toString("base64")));
    const state = await service.state(session.sessionId, token);
    assert.equal(state.evidenceCount, 2);
    assert.equal(state.providerSessionId, undefined);
    assert.equal(state.sealedEvidence, undefined);
    assert.equal(state.confidence, undefined);
}));

test("resultado negativo no se convierte en aprobado ni activa otro proveedor", async () => scenario(async ({ service, create, tokenOf, calls, setResult }) => {
    const session = await create();
    const token = tokenOf(session);
    await service.start(session.sessionId, token, { consent: true });
    setResult({ status: "SUCCEEDED", confidence: 40, passed: false, referenceImageBytes: syntheticImage, auditImages: [] });
    const result = await service.result(session.sessionId, token, {});
    assert.equal(result.status, "rejected");
    assert.equal(result.verified, false);
    assert.equal(calls().creates, 1);
    const event = await BillingEvent.findOne({}).lean();
    assert.equal(event.providerExecution.steps[0].status, "accepted");
    assert.equal(event.providerExecution.fallbackUsed, false);
}));

test("falta de evidencia definitiva marca revisión y no afirma verificación", async () => scenario(async ({ service, create, tokenOf, setResult }) => {
    const session = await create();
    const token = tokenOf(session);
    await service.start(session.sessionId, token, { consent: true });
    setResult({ status: "SUCCEEDED", confidence: 99, passed: true, referenceImageBytes: null, auditImages: [] });
    const result = await service.result(session.sessionId, token, {});
    assert.equal(result.status, "review");
    assert.equal(result.verified, false);
    assert.equal(await BillingEvent.countDocuments({}), 1);
}));

test("consulta pendiente o fallida puede reconciliarse sin volver a crear la captura", async () => scenario(async ({ service, create, tokenOf, calls, advance, setResult, failGet }) => {
    const session = await create();
    const token = tokenOf(session);
    await service.start(session.sessionId, token, { consent: true });
    setResult({ status: "IN_PROGRESS" });
    assert.equal((await service.result(session.sessionId, token, {})).status, "capturing");
    assert.equal(await BillingEvent.countDocuments({}), 0);
    assert.equal((await service.result(session.sessionId, token, {})).status, "capturing");
    assert.equal(calls().gets, 1);
    advance(4000);
    failGet(true);
    await assert.rejects(() => service.result(session.sessionId, token, {}), { code: "LIVENESS_RESULT_UNAVAILABLE" });
    failGet(false);
    advance(4000);
    setResult({ status: "FAILED", confidence: null, passed: false, referenceImageBytes: null, auditImages: [] });
    assert.equal((await service.status("1", session.sessionId)).status, "rejected");
    assert.equal(calls().creates, 1);
    assert.equal(await BillingEvent.countDocuments({}), 1);
}));

test("creación incierta no se reenvía y nunca produce cargo de éxito presunto", async () => scenario(async ({ service, create, tokenOf, calls, failCreate }) => {
    const session = await create();
    const token = tokenOf(session);
    failCreate();
    await assert.rejects(() => service.start(session.sessionId, token, { consent: true }), { code: "LIVENESS_CAPTURE_UNAVAILABLE" });
    assert.equal((await service.status("1", session.sessionId)).status, "reconciliation");
    await assert.rejects(() => service.start(session.sessionId, token, { consent: true }), { code: "LIVENESS_ALREADY_STARTED" });
    assert.equal(calls().creates, 1);
    assert.equal(await BillingEvent.countDocuments({}), 0);
}));

test("expiración protege el portal y las capturas abiertas se marcan inciertas", async () => scenario(async ({ service, create, tokenOf, calls, advance }) => {
    const session = await create();
    const token = tokenOf(session);
    await service.start(session.sessionId, token, { consent: true });
    advance(180001);
    assert.equal((await service.status("1", session.sessionId)).status, "reconciliation");
    assert.equal(await BillingEvent.countDocuments({}), 0);
    assert.equal(calls().gets, 0);
    advance(600000);
    await assert.rejects(() => service.state(session.sessionId, token), { code: "LIVENESS_SESSION_NOT_FOUND" });
    const prepared = await create("1", "otro-usuario", randomUUID());
    advance(600001);
    assert.equal((await service.status("1", prepared.sessionId)).status, "expired");
}));

test("close cancela borradores prepared sin cargo, libera activeKey y conserva capturas ya iniciadas", async () => scenario(async ({ service, create, tokenOf }) => {
    const first = await create("1", "local-test-person", "local-close-01");
    await assert.rejects(
        () => create("1", "local-test-person", "local-close-02"),
        error => error?.code === "LIVENESS_SESSION_ACTIVE" && error?.data?.sessionId === first.sessionId && error?.data?.status === "prepared"
    );
    await assert.rejects(
        () => service.close("1", first.sessionId, { websiteUsernameId: "otro-usuario" }),
        { code: "LIVENESS_SESSION_NOT_FOUND" }
    );
    const closed = await service.close("1", first.sessionId, { websiteUsernameId: "local-test-person" });
    assert.equal(closed.status, "cancelled");
    assert.equal(closed.closed, true);
    assert.equal(await BillingEvent.countDocuments({}), 0);

    // Cerrar y reabrir borradores sin abrir cámara no bloquea al usuario por el límite de 5 capturas/hora.
    let latest;
    for (let i = 0; i < 6; i += 1) {
        latest = await create("1", "local-test-person", `local-reopen-${i}-${randomUUID().slice(0, 8)}`);
        const res = await service.close("1", latest.sessionId, { websiteUsernameId: "local-test-person" });
        assert.equal(res.closed, true);
    }

    // Una captura ya iniciada no se cancela al cerrar el modal.
    const started = await create("1", "local-test-person", "local-started-01");
    await service.start(started.sessionId, tokenOf(started), { consent: true });
    const keepActive = await service.close("1", started.sessionId, { websiteUsernameId: "local-test-person" });
    assert.equal(keepActive.status, "capturing");
    assert.equal(keepActive.closed, false);
    await assert.rejects(
        () => create("1", "local-test-person", "local-started-02"),
        error => error?.code === "LIVENESS_SESSION_ACTIVE" && error?.data?.sessionId === started.sessionId && error?.data?.status === "capturing"
    );
}));
