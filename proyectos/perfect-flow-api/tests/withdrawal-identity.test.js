import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { generarRfc } from "../src/services/rfc.service.js";
import { sealEvidence, evidenceKey } from "../src/services/pldEvidence.service.js";
import {
    withdrawalIdentityThreshold, evaluateWithdrawalDocument, getWithdrawalIdentityStatus,
    requireWithdrawalIdentity, submitWithdrawalIdentityDocument, startWithdrawalIdentityLiveness, completeWithdrawalIdentityLiveness
} from "../src/services/withdrawalIdentity.service.js";

const img = { mimeType: "image/png", base64: Buffer.from("89504e470d0a1a0a", "hex").toString("base64") };
const fields = { nombres: "LUIS", primer_apellido: "PEREZ", segundo_apellido: "LOPEZ",
    fecha_nacimiento: "1990-01-01", curp: "PELL900101HDFRPS09", vigencia: String(new Date().getUTCFullYear() + 1) };
const rfc = generarRfc({ nombres: fields.nombres, apellidoPaterno: fields.primer_apellido, apellidoMaterno: fields.segundo_apellido, fechaNacimiento: fields.fecha_nacimiento }).rfc;
const env = { IDENTITY_SERVICE_EVIDENCE_KEY: "a".repeat(64), PLD_EVIDENCE_KEY:"b".repeat(64) };
const session = { clientId: "1", websiteUsernameId: "fake-user", sessionId: randomUUID(), createdAt: new Date(), withdrawalAmount: 250, currency: "MXN" };
const bankRow = { _id: "1".repeat(24), verifiedBeneficiaryName: "LUIS PEREZ LOPEZ", taxId: rfc, source:"manual", bankProvider:"verificamex", bankEvidenceConfirmed:true };
const profile = { clientId: session.clientId, websiteUsernameId: session.websiteUsernameId,
    customerName: "LUIS PEREZ LOPEZ", webSiteKycStatus: "verified", kycReferenceId: "registered",
    fiscalIdentity: { nombres: fields.nombres, apellidoPaterno: fields.primer_apellido, apellidoMaterno: fields.segundo_apellido, fechaNacimiento: fields.fecha_nacimiento, rfc } };
const account = { accountVerificationId: bankRow._id, beneficiaryName: bankRow.verifiedBeneficiaryName, clabe: "1".repeat(18) };
const copy = row => structuredClone(row);
const equal = (left, right) => Array.isArray(left) ? left.includes(right) : right === null ? left == null : left === right;
const matches = (row, filter) => Object.entries(filter).every(([key, value]) =>
    value && typeof value === "object" && !(value instanceof Date) ?
        Object.entries(value).every(([operator, operand]) => operator === "$ne" ? !equal(row[key], operand) :
            operator === "$in" ? operand.some(item => equal(row[key], item)) : operator === "$gte" ? row[key] >= operand : operator === "$lte" ? row[key] <= operand : false)
        : equal(row[key], value));
function memoryStore() {
    const rows = [];
    return {
        rows,
        findOne(filter) {
            const query = { select: () => query, sort: () => query, session: () => query,
                lean: async () => copy(rows.find(row => matches(row, filter))) };
            return query;
        },
        async create(row) {
            if (rows.some(previous => previous.checkId === row.checkId)) throw Object.assign(new Error("duplicate"), { code: 11000 });
            rows.push(copy(row));
        },
        async updateOne(filter, update) {
            const row = rows.find(row => matches(row, filter));
            if (!row) return { matchedCount: 0 };
            Object.assign(row, copy(update.$set || {}));
            for (const key of Object.keys(update.$unset || {})) delete row[key];
            return { matchedCount: 1 };
        }
    };
}
function fixture(ids = ["ine_ocr_front"], opts = {}) {
    const store = memoryStore(), operations = [], alerts = [];
    const policy = { withdrawalIdentityEnabled: true, withdrawalIdentityServices: Object.fromEntries(ids.map(id => [id, true])),
        withdrawalIdentityNumber: 1, withdrawalIdentityAccumulatedAmount: 0, withdrawalIdentityValidityDays: 0 };
    const deps = {
        env, store, settings: async () => policy,
        contracts: async () => ({ policy: { services: Object.fromEntries(ids.map(id => [id, { enabled: true, primaryProvider: "aws" }])) },
            configured: Object.fromEntries(ids.map(id => [id, { aws: true }])) }),
        bank: { findOne: () => ({ select: () => ({ lean: async () => copy(bankRow) }) }) },
        alerts: { updateOne: async (filter, change) => { alerts.push({ filter, ...change.$setOnInsert }); } },
        reusablePld: async () => false,
        operationModel: {
            find(filter) {
                assert.equal(filter.clientId, session.clientId);
                assert.equal(filter.websiteUsernameId, session.websiteUsernameId);
                assert(filter.$or.length <= ids.length);
                const query = { select: projection => { assert.equal(projection, "serviceId provider status -_id"); return query; },
                    lean: async () => operations.filter(row => row.clientId === filter.clientId && row.websiteUsernameId === filter.websiteUsernameId &&
                        filter.$or.some(item => item.serviceId === row.serviceId && item.idempotencyKey === row.idempotencyKey))
                        .map(({serviceId, provider, status}) => ({ serviceId, provider, status })) };
                return query;
            }
        },
        evidenceAvailable: async (row, selected) => selected.every(id => row.completed.includes(id)) && opts.evidence !== false,
        async runOperation(request) {
            assert.equal(request.clientId, session.clientId);
            assert.equal(request.body.websiteUsernameId, session.websiteUsernameId);
            assert.equal(request.body.consent, true);
            assert(!operations.some(row => row.idempotencyKey === request.idempotencyKey));
            const data = request.serviceId === "ine_ocr_front" ? { fields: opts.frontFields || fields } :
                request.serviceId === "ine_ocr_back" ? { fields: { cic: "123456789", id_ciudadano: "987654321" },
                    ...(opts.backConsistency ? { documentConsistency: opts.backConsistency } : {}) } :
                    request.serviceId === "face_comparison" ? { match: opts.noFaceMatch !== true } : { checked: true, valid: opts.notOfficial !== true };
            const result = { operationId: randomUUID(), websiteUsernameId: session.websiteUsernameId,
                serviceId: request.serviceId, status: "completed", provider: opts.provider || "aws", result: data };
            operations.push({ ...request, ...result });
            return result;
        },
        getOperation: async (clientId, id) => operations.find(row => clientId === row.clientId && id === row.operationId)
    };
    return { deps, policy, operations, alerts, store };
}
const doc = (side = "front") => ({ side, image: img, consent: true });
const status = (deps, owner = session, person = profile, destination = account) => getWithdrawalIdentityStatus(owner, person, destination, null, deps);

test("original documental opcional se conserva cifrado sin otra consulta OCR", async () => {
    const f = fixture();
    const originalImage = { mimeType: "image/png", base64: Buffer.from("89504e470d0a1a0a00", "hex").toString("base64") };
    await assert.rejects(submitWithdrawalIdentityDocument(session, profile, account, { ...doc(), originalImage: null }, f.deps), { code: "INVALID_IDENTITY_IMAGE" });
    assert.equal(f.operations.length, 0);
    const result = await submitWithdrawalIdentityDocument(session, profile, account, { ...doc(), originalImage }, f.deps);
    assert.equal(result.ready, true);
    assert.equal(f.operations.length, 1);
    assert.deepEqual(f.operations[0].body.image, img);
    assert.equal(f.operations[0].body.originalImage, undefined);
    const stored = f.store.rows[0];
    assert.ok(stored.frontOriginalEvidence);
    assert.notEqual(stored.frontOriginalEvidence, originalImage.base64);
    assert.notEqual(stored.frontOriginalEvidence, stored.frontEvidence);
    assert.equal(result.frontOriginalEvidence, undefined);
    await submitWithdrawalIdentityDocument(session, profile, account, { ...doc(), originalImage }, f.deps);
    assert.equal(f.operations.length, 1);
    const withoutDuplicate = fixture();
    await submitWithdrawalIdentityDocument(session, profile, account, { ...doc(), originalImage: img }, withoutDuplicate.deps);
    assert.equal(withoutDuplicate.store.rows[0].frontOriginalEvidence, undefined);
});

test("política desactivada no consulta contratados, bancos ni proveedores y no bloquea PLD", async () => {
    const f = fixture();
    f.policy.withdrawalIdentityEnabled = false;
    f.deps.contracts = async () => { throw new Error("no consulta"); };
    assert.equal((await status(f.deps)).status, "not_required");
    assert.equal((await requireWithdrawalIdentity(session, null, null, null, f.deps)).ready, true);
    assert.equal(f.operations.length, 0);
});
test("umbrales por número o acumulado incluyen el retiro actual y no mezclan moneda", async () => {
    let count = 0, history = [];
    const transactions = { countDocuments: async () => count, aggregate: async () => history };
    const policy = { withdrawalIdentityNumber: 2, withdrawalIdentityAccumulatedAmount: 1000, currency: "MXN" };
    assert.equal(await withdrawalIdentityThreshold(session, policy, null, { transactions }), false);
    count = 1;
    assert.equal(await withdrawalIdentityThreshold(session, policy, null, { transactions }), true);
    count = 0; history = [{ _id: "MXN", total: 75000, missing: 0 }];
    assert.equal(await withdrawalIdentityThreshold(session, policy, null, { transactions }), true);
    history = [{ _id: "USD", total: 1, missing: 0 }];
    assert.equal(await withdrawalIdentityThreshold(session, policy, null, { transactions }), true);
});
test("match servidor exige nombre de perfil y titular, nacimiento, RFC identidad, CURP y vigencia", () => {
    assert.equal(evaluateWithdrawalDocument(fields, profile, bankRow).match, true);
    assert.deepEqual(evaluateWithdrawalDocument({ ...fields, nombres: "", primer_apellido: "", segundo_apellido: "" }, profile, bankRow), { match: false, reason: "DOCUMENT_NAME_UNREADABLE" });
    assert.deepEqual(evaluateWithdrawalDocument({ ...fields, primer_apellido: "" }, profile, bankRow), { match: false, reason: "DOCUMENT_NAME_UNREADABLE" });
    assert.equal(evaluateWithdrawalDocument(fields, profile, { ...bankRow, verifiedBeneficiaryName: "OTRO TITULAR" }).match, false);
    assert.equal(evaluateWithdrawalDocument({ ...fields, fecha_nacimiento: "1990-01-02" }, profile, bankRow).match, false);
    assert.equal(evaluateWithdrawalDocument({ ...fields, vigencia: "1999" }, profile, bankRow).match, false);
    assert.equal(evaluateWithdrawalDocument({ ...fields, curp: "PELL900102HDFRPS09" }, profile, bankRow).match, false);
    assert.equal(evaluateWithdrawalDocument(fields, { ...profile, fiscalIdentity: { ...profile.fiscalIdentity, rfc: "AAAA900101AA1" } }, bankRow).match, false);
});
test("servicio no contratado o sin cuenta verificada no autoriza", async () => {
    const f = fixture();
    await assert.rejects(requireWithdrawalIdentity(session, profile, null, null, f.deps), { code: "WITHDRAWAL_IDENTITY_REQUIRED" });
    f.deps.contracts = async () => ({ policy: { services: {} }, configured: {} });
    assert.equal((await status(f.deps)).status, "unavailable");
    await assert.rejects(requireWithdrawalIdentity(session, profile, account, null, f.deps), { code: "WITHDRAWAL_IDENTITY_REQUIRED" });
});
test("OCR independiente conserva evidencia cifrada, concurre y no factura dos veces la misma comprobación", async () => {
    const f = fixture();
    await assert.rejects(requireWithdrawalIdentity(session, profile, account, null, f.deps), { code: "WITHDRAWAL_IDENTITY_REQUIRED" });
    await assert.rejects(submitWithdrawalIdentityDocument(session, profile, account, { ...doc(), clientId: "2" }, f.deps), { code: "WITHDRAWAL_IDENTITY_INVALID_BODY" });
    await Promise.all([1, 2, 3].map(() => submitWithdrawalIdentityDocument(session, profile, account, doc(), f.deps)));
    const result = await status(f.deps);
    assert.equal(result.ready, true);
    assert.equal(f.operations.length, 1);
    assert.equal(f.store.rows.length, 1);
    assert(!JSON.stringify(f.store.rows).includes(img.base64));
    assert(!JSON.stringify(result).includes(fields.curp));
    assert.equal((await submitWithdrawalIdentityDocument(session, profile, account, doc(), f.deps)).ready, true);
    assert.equal(f.operations.length, 1);
    assert.equal((await status(f.deps, { ...session, sessionId: randomUUID() })).ready, false);
});
test("mismatch crea alerta idempotente y no aprueba ni repite cobros", async () => {
    const f = fixture(["ine_ocr_front"], { frontFields: { ...fields, nombres: "OTRO" } });
    const result = await submitWithdrawalIdentityDocument(session, profile, account, doc(), f.deps);
    assert.equal(result.status, "review");
    assert.equal(result.ready, false);
    assert.equal(f.alerts.length, 1);
    assert(!JSON.stringify(f.alerts).includes(fields.curp));
    assert(!JSON.stringify(f.alerts).includes(account.clabe));
    assert.equal((await submitWithdrawalIdentityDocument(session, profile, account, doc(), f.deps)).status, "review");
    assert.equal(f.operations.length, 1);
    await assert.rejects(requireWithdrawalIdentity(session, profile, account, null, f.deps), { code: "WITHDRAWAL_IDENTITY_REQUIRED" });
});
test("resultado de Amazon recibido pero no validado: informa revisión sin cargar ni ejecutar el reverso", async () => {
    const f = fixture(["ine_ocr_front", "ine_ocr_back"], { frontFields: { ...fields, nombres: "OTRO" } });
    const initial = await status(f.deps);
    assert.deepEqual(initial.serviceProgress, [
        { serviceId:"ine_ocr_front", state:"waiting", provider:null },
        { serviceId:"ine_ocr_back", state:"waiting", provider:null }
    ]);
    assert.equal(initial.processing, false);
    const state = await submitWithdrawalIdentityDocument(session, profile, account, doc(), f.deps);
    assert.equal(state.status, "review");
    assert.equal(state.processing, false);
    assert.equal(state.reviewReason, "NAME_REVIEW");
    assert.deepEqual(state.serviceProgress, [
        { serviceId:"ine_ocr_front", state:"received", provider:"aws" },
        { serviceId:"ine_ocr_back", state:"waiting", provider:null }
    ]);
    assert.equal(state.completed.length, 0);
    assert.equal(f.operations.length, 1);
    assert(!JSON.stringify(state).includes(f.operations[0].operationId));
    assert(!JSON.stringify(state).includes(f.operations[0].idempotencyKey));
    assert(!JSON.stringify(state).includes(fields.curp));
    const repeated = await submitWithdrawalIdentityDocument(session, profile, account, doc(), f.deps);
    assert.deepEqual(repeated.serviceProgress, state.serviceProgress);
    assert.equal(f.operations.length, 1);
    f.store.rows[0].reason = "private-provider-diagnostic";
    assert.equal((await status(f.deps)).reviewReason, null);
});

test("progreso durante solicitud en curso usa proveedor observado, no proveedor principal, y una reclamación antigua no carga", async () => {
    const f = fixture(["ine_ocr_front", "ine_ocr_back"]);
    let started, finish;
    const begun = new Promise(resolve => { started = resolve; });
    const gate = new Promise(resolve => { finish = resolve; });
    f.deps.runOperation = async request => {
        const operation = { ...request, websiteUsernameId: request.body.websiteUsernameId,
            operationId: randomUUID(), provider:"verificamex", status:"pending" };
        f.operations.push(operation);
        started();
        await gate;
        operation.status = "completed";
        operation.result = { fields };
        return operation;
    };
    const submitting = submitWithdrawalIdentityDocument(session, profile, account, doc(), f.deps);
    await begun;
    try {
        const active = await status(f.deps);
        assert.equal(active.processing, true);
        assert.deepEqual(active.serviceProgress, [
            { serviceId:"ine_ocr_front", state:"processing", provider:"verificamex" },
            { serviceId:"ine_ocr_back", state:"waiting", provider:null }
        ]);
        f.store.rows[0].processingSince = new Date(Date.now() - 301000);
        const stale = await status(f.deps);
        assert.equal(stale.status, "unavailable");
        assert.equal(stale.processing, false);
        assert.deepEqual(stale.serviceProgress[0], { serviceId:"ine_ocr_front", state:"unavailable", provider:"verificamex" });
        assert.equal(stale.serviceProgress[1].state, "waiting");
    } finally { finish(); }
    const completed = await submitting;
    assert.equal(completed.serviceProgress[0].state, "completed");
    assert.equal(completed.serviceProgress[0].provider, "verificamex");
    assert.equal(completed.serviceProgress[1].state, "waiting");
    assert.equal(f.operations.length, 1);
});

test("si el proveedor no confirma el resultado no inventa una respuesta ni intenta el siguiente paso", async () => {
    const f = fixture(["ine_ocr_front", "ine_ocr_back"]);
    f.deps.runOperation = async request => {
        f.operations.push({ ...request, websiteUsernameId: request.body.websiteUsernameId, provider:"aws", status:"unavailable" });
        throw Object.assign(new Error("fallo sintético"), { code:"SYNTHETIC" });
    };
    const result = await submitWithdrawalIdentityDocument(session, profile, account, doc(), f.deps);
    assert.equal(result.status, "unavailable");
    assert.equal(result.processing, false);
    assert.equal(result.reviewReason, "PROVIDER_RESULT_UNCERTAIN");
    assert.deepEqual(result.serviceProgress, [
        { serviceId:"ine_ocr_front", state:"unavailable", provider:"aws" },
        { serviceId:"ine_ocr_back", state:"waiting", provider:null }
    ]);
    assert.equal(f.operations.length, 1);
});
test("frente/reverso: nacimiento observado incompatible queda en revision sin consultar otros servicios", async () => {
    const ids = ["ine_ocr_front", "ine_ocr_back", "ine_nominal", "curp_renapo"];
    const f = fixture(ids, { backConsistency: { birthDateYYMMDD: "900102" } });
    assert.equal((await submitWithdrawalIdentityDocument(session, profile, account, doc(), f.deps)).status, "pending");
    const result = await submitWithdrawalIdentityDocument(session, profile, account, doc("back"), f.deps);
    assert.equal(result.status, "review");
    assert.equal(result.ready, false);
    assert.equal(result.reviewReason, "DOCUMENT_SIDES_REVIEW");
    assert.deepEqual(result.completed, ["ine_ocr_front"]);
    assert.deepEqual(f.operations.map(x => x.serviceId), ids.slice(0, 2));
    assert.equal(f.alerts.length, 1);
    assert.equal(JSON.stringify(result).includes("900102"), false);
    await submitWithdrawalIdentityDocument(session, profile, account, doc("back"), f.deps);
    assert.equal(f.operations.length, 2);
});
test("segunda linea MRZ observada pero incoherente no consulta padrones ni autoriza", async () => {
    const f = fixture(["ine_ocr_front", "ine_ocr_back", "ine_nominal"], { backConsistency: { birthDateYYMMDD: null, reason: "MRZ_SECOND_LINE_INCONSISTENT" } });
    await submitWithdrawalIdentityDocument(session, profile, account, doc(), f.deps);
    const result = await submitWithdrawalIdentityDocument(session, profile, account, doc("back"), f.deps);
    assert.equal(result.ready, false);
    assert.equal(result.reviewReason, "DOCUMENT_BACK_REVIEW");
    assert.equal(f.operations.length, 2);
});
test("frente/reverso: fecha consistente conserva los pasos oficiales contratados", async () => {
    const ids = ["ine_ocr_front", "ine_ocr_back", "ine_nominal"];
    const f = fixture(ids, { backConsistency: { birthDateYYMMDD: "900101" } });
    await submitWithdrawalIdentityDocument(session, profile, account, doc(), f.deps);
    const result = await submitWithdrawalIdentityDocument(session, profile, account, doc("back"), f.deps);
    assert.equal(result.ready, true);
    assert.deepEqual(f.operations.map(x => x.serviceId), ids);
});
test("nominal y CURP usan exclusivamente resultados OCR de operaciones confirmadas", async () => {
    const f = fixture(["ine_ocr_front", "ine_ocr_back", "ine_nominal", "curp_renapo"]);
    await assert.rejects(submitWithdrawalIdentityDocument(session, profile, account, doc("back"), f.deps), { code: "WITHDRAWAL_IDENTITY_STAGE_REQUIRED" });
    assert.equal((await submitWithdrawalIdentityDocument(session, profile, account, doc(), f.deps)).ready, false);
    const state = await submitWithdrawalIdentityDocument(session, profile, account, doc("back"), f.deps);
    assert.equal(state.ready, true);
    assert.deepEqual(f.operations.map(row => row.serviceId), ["ine_ocr_front", "ine_ocr_back", "ine_nominal", "curp_renapo"]);
    assert.equal(f.operations[2].body.cic, "123456789");
    assert.equal(f.operations[3].body.curp, fields.curp);
});
test("liveness inline sólo usa referencia real del proveedor, sin foto enviada para comparación", async () => {
    const f = fixture(["ine_ocr_front", "face_liveness", "face_comparison"]);
    const captureId = randomUUID(), owner = { clientId: session.clientId, websiteUsernameId: session.websiteUsernameId };
    let livenessState = "capturing", starts = 0;
    f.deps.liveness = {
        create: async request => ({ ...owner, sessionId: captureId, portalUrl: "/identity-liveness/" + captureId + "#token=" + "f".repeat(64) }),
        start: async (id, token, body) => { starts++; assert.equal(id, captureId); assert.equal(body.consent, true);
            return { awsLiveness: { sessionId: randomUUID() }, credentials: { sessionToken: "short-lived" } }; },
        status: async () => ({ ...owner, status: livenessState })
    };
    const sealedEvidence = sealEvidence(Buffer.from(JSON.stringify({ referenceImage: img.base64, confidence: 99, auditImages: [] })),
        JSON.stringify([owner.clientId, owner.websiteUsernameId, captureId, "capture"]), evidenceKey(env.IDENTITY_SERVICE_EVIDENCE_KEY)).toString("base64");
    f.deps.livenessModel = { findOne: filter => ({ select: () => ({ lean: async () => ({ ...owner, sessionId: captureId,
        sealedEvidence, billingRecordedAt: new Date(), evidenceCount: 1 }) }) }) };
    assert.equal((await submitWithdrawalIdentityDocument(session, profile, account, doc(), f.deps)).nextStep, "liveness");
    const opened = await startWithdrawalIdentityLiveness(session, profile, account, { consent: true }, f.deps);
    assert(opened.awsLiveness && opened.credentials);
    assert.equal(opened.livenessStarted, true);
    assert(!JSON.stringify(opened).includes("f".repeat(64)));
    await startWithdrawalIdentityLiveness(session, profile, account, { consent: true }, f.deps);
    assert.equal(starts, 1);
    await assert.rejects(completeWithdrawalIdentityLiveness(session, profile, account, { verified: true, image: img }, f.deps), { code: "WITHDRAWAL_IDENTITY_INVALID_BODY" });
    assert.equal((await completeWithdrawalIdentityLiveness(session, profile, account, {}, f.deps)).ready, false);
    livenessState = "verified";
    const final = await completeWithdrawalIdentityLiveness(session, profile, account, {}, f.deps);
    assert.equal(final.ready, true);
    assert.deepEqual(f.operations.map(row => row.serviceId), ["ine_ocr_front", "face_comparison"]);
    assert.deepEqual(f.operations[1].body.targetImage, img);
});
test("vigencia sólo reutiliza evidencia de mismo comerciante, perfil y cuenta; PLD equivalente no repite", async () => {
    const f = fixture();
    f.policy.withdrawalIdentityValidityDays = 30;
    await submitWithdrawalIdentityDocument(session, profile, account, doc(), f.deps);
    const other = { ...session, sessionId: randomUUID() };
    assert.equal((await status(f.deps, other)).reused, true);
    assert.equal((await status(f.deps, other, { ...profile, kycReferenceId: "changed" })).ready, false);
    assert.equal((await status(f.deps, other, profile, { ...account, clabe: "2".repeat(18) })).ready, false);
    f.store.rows[0].verifiedAt = new Date(Date.now() - 31 * 86400000);
    assert.equal((await status(f.deps, other)).ready, false);
    f.deps.reusablePld = async () => true;
    const plD = await status(f.deps, other);
    assert.equal(plD.source, "pld");
    assert.equal(plD.ready, true);
    assert.equal(f.operations.length, 1);
});
test("PLD integral real archivado de la misma sesión evita segunda consulta y verifica también después de aprobar", async () => {
    const ids = ["ine_ocr_front", "ine_ocr_back", "face_liveness", "face_comparison", "ine_nominal", "curp_renapo"];
    const f = fixture(ids);
    delete f.deps.reusablePld;
    const pldId = randomUUID(), now = new Date();
    const owner = { clientId: session.clientId, websiteUsernameId: session.websiteUsernameId, sessionId: pldId };
    const identity = { nombres: fields.nombres, apellidoPaterno: fields.primer_apellido, apellidoMaterno: fields.segundo_apellido,
        fechaNacimiento: fields.fecha_nacimiento, curp: fields.curp, expiryYear: Number(fields.vigencia) };
    const encrypted = sealEvidence(Buffer.from(JSON.stringify(identity)), JSON.stringify([owner.clientId, owner.websiteUsernameId, pldId, "identity"]),
        evidenceKey(env.PLD_EVIDENCE_KEY)).toString("base64");
    const dossier = { identitySessionId: pldId, identityVerifiedAt: now };
    const row = { ...owner, identity: encrypted, evidenceStatus: "complete", providerValidated:true, result:100, faceMatch:95,
        providerStatus:"FINISHED", providerId:profile.kycReferenceId, providerMode:"verificamex_v3",
        files:["INE_FRONT","INE_BACK","VIDEO"].map(type => ({ type, storageId:"synthetic", digest:"synthetic" })) };
    const query = data => ({ select:() => ({ lean:async () => copy(data) }) });
    f.deps.pldCases = { findOne: () => query(dossier) };
    f.deps.pldSessions = { findOne: () => query(row) };
    const bound = { ...session, pendingPldAccount:{ identitySessionId:pldId } };
    assert.equal((await status(f.deps,bound)).source,"pld");
    assert.equal((await status(f.deps,{ ...session, withdrawalIdentityPldSessionId:pldId })).ready,true);
    assert.equal(f.operations.length,0);
    assert.equal((await status(f.deps,{ ...session, sessionId:randomUUID() })).ready,false);
    row.evidenceStatus = "pending";
    assert.equal((await status(f.deps,bound)).ready,false);
});
test("portal autorizado muestra sólo lectura documental enmascarada y no concede autorización", async () => {
    const customFields = { ...fields, vigencia: "", domicilio: "NO_DEBE_SALIR", raw: "RAW_NO_DEBE_SALIR" };
    const f = fixture(["ine_ocr_front"], { frontFields: customFields });
    const deps = { ...f.deps, includeDocumentReadings: true };
    const response = await submitWithdrawalIdentityDocument(session, profile, account, doc(), deps);
    assert.equal(response.ready, false);
    assert.equal(response.reviewReason, "DOCUMENT_EXPIRY_REVIEW");
    assert.deepEqual(response.documentReadings, {
        status: "read_not_confirmed",
        front: { nombres: fields.nombres, apellidoPaterno: fields.primer_apellido, apellidoMaterno: fields.segundo_apellido,
            fechaNacimiento: fields.fecha_nacimiento, vigencia: null, curp: "•••• " + fields.curp.slice(-4) }
    });
    const serialized = JSON.stringify(response);
    assert(!serialized.includes(fields.curp));
    assert(!serialized.includes("NO_DEBE_SALIR"));
    assert(!serialized.includes(f.operations[0].operationId));
    assert.deepEqual((await status(deps)).documentReadings, response.documentReadings);
    assert.equal((await status(f.deps)).documentReadings, undefined);
    assert.equal((await status(deps, { ...session, sessionId: randomUUID() })).documentReadings, undefined);
    f.operations[0].websiteUsernameId = "otro-titular";
    assert.equal((await status(deps)).documentReadings, undefined);
    assert.equal(f.operations.length, 1);
});

test("portal sólo muestra identificadores parciales en la lectura del reverso", async () => {
    const f = fixture(["ine_ocr_front", "ine_ocr_back"]);
    const deps = { ...f.deps, includeDocumentReadings: true };
    await submitWithdrawalIdentityDocument(session, profile, account, doc(), deps);
    const response = await submitWithdrawalIdentityDocument(session, profile, account, doc("back"), deps);
    assert.deepEqual(response.documentReadings.back, { cic: "•••• 6789", idCiudadano: "•••• 4321" });
    const serialized = JSON.stringify(response);
    assert(!serialized.includes("123456789"));
    assert(!serialized.includes("987654321"));
});

function nominalReviewFixture(simulated = false, completeEnrollment = false) {
    const ids = ["ine_ocr_front", "ine_ocr_back"];
    const f = fixture(completeEnrollment ? [...ids, "ine_nominal", "curp_renapo", "face_liveness", "face_comparison"] : ids);
    f.policy.withdrawalIdentityServices = Object.fromEntries(ids.map(id => [id, true]));
    f.policy.identityMatchMode = "balanced";
    const reviewSession = { ...session, status: "pending", pendingNameReview: { verificationId: account.accountVerificationId, clabe: account.clabe } };
    const person = { ...profile, customerName: "LUIS PEREZ LOPE", kycProvider: simulated ? "demo_simulation" : "kyc_real",
        fiscalIdentity: { ...profile.fiscalIdentity, apellidoMaterno: "LOPE" } };
    const contracts = { policy: { services: Object.fromEntries(ids.map(id => [id, { enabled: true, primaryProvider: "aws" }])) },
        configured: Object.fromEntries(ids.map(id => [id, { aws: true }])) };
    f.deps.contracts = async () => contracts;
    f.deps.nameReviewOnly = true;
    f.deps.nameReviewCandidate = async () => ({ account });
    const enableOfficial = () => {
        for (const id of ["ine_nominal", "curp_renapo"]) {
            contracts.policy.services[id] = { enabled: true, primaryProvider: "verificamex" };
            contracts.configured[id] = { verificamex: true };
        }
    };
    if (completeEnrollment) {
        enableOfficial();
        for (const id of ["face_liveness", "face_comparison"]) {
            contracts.policy.services[id] = { enabled: true, primaryProvider: "aws" };
            contracts.configured[id] = { aws: true };
        }
        f.deps.bank = { findOne: () => ({ select: () => ({ lean: async () => ({
            ...copy(bankRow), clientId: session.clientId, websiteUsernameId: session.websiteUsernameId,
            clabe: account.clabe, status: "review", bankDataMatchesClabe: true, trackingCode: "synthetic-tracking-reference"
        }) }) }) };
    }
    const get = () => status(f.deps, reviewSession, person);
    const submit = side => submitWithdrawalIdentityDocument(reviewSession, person, account, doc(side), f.deps);
    return { ...f, enableOfficial, contracts, get, submit };
}

test("revisión nominal: simulación no se promueve a identidad real aunque haya servicios oficiales contratados", async () => {
    const f = nominalReviewFixture(true);
    f.enableOfficial();
    const initial = await f.get();
    assert.equal(initial.officialChecksIncluded, false);
    assert.deepEqual(initial.pending, ["ine_ocr_front", "ine_ocr_back"]);
    assert.equal((await f.submit("front")).status, "pending");
    const result = await f.submit("back");
    assert.equal(result.status, "review");
    assert.equal(result.ready, false);
    assert.equal(result.reviewReason, "DEMO_SIMULATION_NOT_ELIGIBLE");
    assert.equal(result.nextAction, "COMPLETE_REAL_IDENTITY");
    assert.equal(f.operations.length, 2);
});

test("perfil histórico: plan real completo visible antes del consentimiento; OCR y padrones no omiten biometría", async () => {
    const f = nominalReviewFixture(true, true);
    const initial = await f.get();
    assert.equal(initial.realEnrollmentRequired, true);
    assert.equal(initial.realEnrollmentIncluded, true);
    assert.equal(initial.officialChecksIncluded, true);
    assert.deepEqual(initial.pending, ["ine_ocr_front", "ine_ocr_back", "ine_nominal", "curp_renapo", "face_liveness", "face_comparison"]);
    assert.equal(initial.ready, false);
    assert.equal(f.operations.length, 0);
    await f.submit("front");
    const result = await f.submit("back");
    assert.equal(result.status, "pending");
    assert.equal(result.nextStep, "liveness");
    assert.equal(result.ready, false);
    assert.equal(f.operations.length, 4);
    assert.deepEqual(result.pending, ["face_liveness", "face_comparison"]);
    assert.equal((await f.get()).realEnrollmentIncluded, true);
});

test("perfil histórico: un depósito declarado sin banco independiente no amplía el plan ni dispara cargos oficiales o biométricos", async () => {
    const f = nominalReviewFixture(true, true);
    f.deps.bank = { findOne: () => ({ select: () => ({ lean: async () => ({
        ...copy(bankRow), clientId: session.clientId, websiteUsernameId: session.websiteUsernameId,
        clabe: account.clabe, status: "review", source: "payment_processor", bankEvidenceConfirmed: false
    }) }) }) };
    const initial = await f.get();
    assert.equal(initial.realBankConfirmationRequired, true);
    assert.equal(initial.realEnrollmentIncluded, false);
    assert.deepEqual(initial.pending, ["ine_ocr_front", "ine_ocr_back"]);
    assert.equal(f.operations.length, 0);
    await f.submit("front");
    const final = await f.submit("back");
    assert.equal(final.ready, false);
    assert.equal(final.realBankConfirmationRequired, true);
    assert.equal(f.operations.length, 2);
});

test("revisión nominal: habilitar padrones después del consentimiento no amplía el plan ni duplica lectura", async () => {
    const f = nominalReviewFixture();
    assert.equal((await f.get()).officialChecksIncluded, false);
    assert.equal((await f.submit("front")).status, "pending");
    f.enableOfficial();
    assert.equal((await f.get()).officialChecksIncluded, false);
    const complete = await f.submit("back");
    assert.equal(complete.status, "review");
    assert.equal(complete.ready, false);
    assert.equal(complete.reviewReason, "OFFICIAL_VALIDATION_REQUIRED");
    assert.equal(complete.nextAction, "VERIFY_OFFICIAL_IDENTITY");
    assert.equal(f.operations.length, 2);
    assert.equal((await f.submit("back")).status, "review");
    assert.equal(f.operations.length, 2);
});

test("revisión nominal: un proveedor deshabilitado después del inicio conserva el estado sin reintento", async () => {
    const f = nominalReviewFixture();
    assert.equal((await f.submit("front")).status, "pending");
    f.contracts.policy.services.ine_ocr_back.enabled = false;
    const result = await f.submit("back");
    assert.equal(result.status, "unavailable");
    assert.equal(result.reviewReason, "IDENTITY_REVIEW_PLAN_CHANGED");
    assert.equal(result.nextAction, "MERCHANT_REVIEW");
    assert.deepEqual(result.completed, ["ine_ocr_front"]);
    assert.equal(f.operations.length, 1);
});
