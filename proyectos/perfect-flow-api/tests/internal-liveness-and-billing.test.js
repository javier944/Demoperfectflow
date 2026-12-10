import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createLivenessServer } from "../../perfect-flow-liveness/src/app.js";
import {
    STANDALONE_IDENTITY_SERVICES,
    standaloneIdentityConfiguration,
    normalizeStandaloneIdentityServices
} from "../src/services/standaloneIdentityPolicy.service.js";
import { StandaloneLivenessService } from "../src/services/standaloneLiveness.service.js";
import { runStandaloneIdentityOperation } from "../src/services/standaloneIdentityOperation.service.js";
import { BILLING_EVENT_TYPES } from "../src/config/billingEvents.js";
import WithdrawalIdentityCheckFlow from "../public/withdrawal/WithdrawalIdentityCheckFlow.js";

const TEST_KEY = "a".repeat(64);
const TINY_JPEG_1 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0frame-one-data"), Buffer.from([0xff, 0xd9])]);
const TINY_JPEG_2 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0frame-two-data"), Buffer.from([0xff, 0xd9])]);
const TINY_JPEG_3 = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from("JFIF\0\x01\x01\0\0\x01\0\x01\0\0frame-three-data"), Buffer.from([0xff, 0xd9])]);

function makeFakeUnitEmbedding(seed = 1) {
    const v = new Float32Array(512);
    let n = 0;
    for (let i = 0; i < 512; i++) {
        v[i] = Math.sin((i + 1) * seed * 0.13);
        n += v[i] * v[i];
    }
    const norm = Math.sqrt(n);
    for (let i = 0; i < 512; i++) v[i] /= norm;
    return v;
}

function makeFakeFrame(step, sha256, capturedAtMs, yawShift, iod, emb) {
    const bboxW = iod * 1.9;
    const bboxH = iod * 2.3;
    return {
        step,
        sha256,
        capturedAtMs,
        imageSize: { width: 480, height: 480 },
        faceCount: 1,
        detection: {
            score: 0.96,
            bbox: { x: 240 - bboxW / 2, y: 240 - bboxH / 2, width: bboxW, height: bboxH },
            landmarks: [
                [240 - iod / 2, 240 - iod * 0.2],
                [240 + iod / 2, 240 - iod * 0.2],
                [240 + yawShift * iod, 240 + iod * 0.18],
                [240 - iod * 0.36, 240 + iod * 0.56],
                [240 + iod * 0.36, 240 + iod * 0.56]
            ]
        },
        pose: {
            yawRatio: yawShift,
            pitchRatio: 0.5,
            rollDeg: 0,
            bboxCenterX: 0.5,
            bboxCenterY: 0.5,
            faceWidthRatio: bboxW / 480,
            faceAreaRatio: (bboxW * bboxH) / (480 * 480),
            interOcularRatio: iod / 480
        },
        antiSpoof: { realScore: 0.94, spoof2dScore: 0.04, spoofOtherScore: 0.02, predictedClass: "real" },
        embedding: emb
    };
}

function createMemoryLivenessStore() {
    const docs = [];
    const matches = (doc, filter = {}) => Object.entries(filter).every(([k, v]) => {
        if (k === "$or") return v.some(sub => matches(doc, sub));
        if (v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date)) {
            if ("$gt" in v && !(new Date(doc[k]) > new Date(v.$gt))) return false;
            if ("$gte" in v && !(new Date(doc[k]) >= new Date(v.$gte))) return false;
            if ("$lte" in v && !(new Date(doc[k]) <= new Date(v.$lte))) return false;
            if ("$exists" in v && ((doc[k] !== undefined) !== v.$exists)) return false;
            return true;
        }
        return doc[k] === v;
    });
    const applyUpdate = (doc, update) => {
        if (update.$set) Object.assign(doc, update.$set);
        if (update.$unset) for (const k of Object.keys(update.$unset)) delete doc[k];
    };
    const wrap = doc => ({ select: () => ({ lean: async () => (doc ? { ...doc } : null) }), lean: async () => (doc ? { ...doc } : null) });
    return {
        docs,
        findOne: filter => wrap(docs.find(d => matches(d, filter)) || null),
        countDocuments: async filter => docs.filter(d => matches(d, filter)).length,
        create: async row => { const copy = { ...row, createdAt: new Date() }; docs.push(copy); return copy; },
        findOneAndUpdate: (filter, update) => {
            const doc = docs.find(d => matches(d, filter));
            if (doc) applyUpdate(doc, update);
            return wrap(doc || null);
        },
        updateOne: async (filter, update) => {
            const doc = docs.find(d => matches(d, filter));
            if (!doc) return { matchedCount: 0 };
            applyUpdate(doc, update);
            return { matchedCount: 1 };
        }
    };
}

function createMemoryOperationStore() {
    const docs = [];
    const matches = (doc, filter) => Object.entries(filter).every(([k, v]) => doc[k] === v);
    return {
        docs,
        findOne: filter => ({
            select: () => ({ lean: async () => { const d = docs.find(x => matches(x, filter)); return d ? { ...d } : null; } })
        }),
        create: async row => { docs.push({ ...row }); return row; },
        updateOne: async (filter, update) => {
            const doc = docs.find(x => matches(x, filter));
            if (!doc) return { matchedCount: 0 };
            if (update.$set) Object.assign(doc, update.$set);
            return { matchedCount: 1 };
        }
    };
}

test("Billing events and Enterprise standalone identity policy include perfect_flow_liveness", () => {
    assert.ok(BILLING_EVENT_TYPES.includes("identity_face_liveness_internal"));
    assert.ok(BILLING_EVENT_TYPES.includes("identity_face_comparison_internal"));
    assert.ok(BILLING_EVENT_TYPES.includes("identity_face_liveness_aws"));
    assert.ok(BILLING_EVENT_TYPES.includes("identity_face_comparison_aws"));
    assert.ok(STANDALONE_IDENTITY_SERVICES.face_liveness.includes("perfect_flow_liveness"));
    assert.ok(STANDALONE_IDENTITY_SERVICES.face_comparison.includes("perfect_flow_liveness"));

    const env = {
        IDENTITY_SERVICE_EVIDENCE_KEY: TEST_KEY,
        PERFECT_FLOW_LIVENESS_URL: "http://127.0.0.1:4022"
    };
    const configured = standaloneIdentityConfiguration(env);
    assert.equal(configured.face_liveness.perfect_flow_liveness, true);
    assert.equal(configured.face_comparison.perfect_flow_liveness, true);

    const normalized = normalizeStandaloneIdentityServices({
        ine_ocr_front: { enabled: false, primaryProvider: "aws", fallbackProvider: null, timeoutSeconds: 20 },
        ine_ocr_back: { enabled: false, primaryProvider: "aws", fallbackProvider: null, timeoutSeconds: 20 },
        face_comparison: { enabled: true, primaryProvider: "perfect_flow_liveness", fallbackProvider: null, timeoutSeconds: 20 },
        face_liveness: { enabled: true, primaryProvider: "perfect_flow_liveness", fallbackProvider: null, timeoutSeconds: 20 },
        ine_nominal: { enabled: false, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 },
        curp_renapo: { enabled: false, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 },
        fiscal_rfc_validation: { enabled: false, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 }
    }, env);
    assert.equal(normalized.face_liveness.primaryProvider, "perfect_flow_liveness");
    assert.equal(normalized.face_comparison.primaryProvider, "perfect_flow_liveness");
});

test("End-to-end internal liveness and face comparison over real HTTP microservice record dedicated internal billing events", async () => {
    const emb = makeFakeUnitEmbedding(4);
    const secret = "internal-liveness-e2e-secret";
    const server = createLivenessServer({
        env: { PERFECT_FLOW_LIVENESS_SECRET: secret },
        engine: {
            checkModelsAvailable: async () => ({ detector: true, antiSpoof: true, recognizer: true, allReady: true }),
            analyzeLivenessFrame: async (_bytes, meta) => {
                const yaw = meta.step === "turn_left" ? 0.24 : (meta.step === "turn_right" ? -0.24 : 0);
                const iod = meta.step === "closer" ? 120 : 90;
                return makeFakeFrame(meta.step, meta.sha256, meta.capturedAtMs, yaw, iod, emb);
            },
            compareFaces: async () => ({
                match: true,
                similarity: 95.4,
                threshold: 85,
                cosineSimilarity: 0.65,
                cosineThreshold: 0.36,
                facesDetected: { source: 1, target: 1 },
                reason: "FACE_MATCH_CONFIRMED"
            })
        }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const env = {
        IDENTITY_SERVICE_EVIDENCE_KEY: TEST_KEY,
        PERFECT_FLOW_LIVENESS_URL: `http://127.0.0.1:${port}`,
        PERFECT_FLOW_LIVENESS_SECRET: secret
    };

    try {
        const livenessStore = createMemoryLivenessStore();
        const billingRecords = [];
        const billingMock = {
            updateOne: async (_filter, update) => {
                billingRecords.push(update.$setOnInsert);
                return { upsertedCount: 1 };
            }
        };
        const productPolicyStore = {
            findOne: () => ({ sort: () => ({ lean: async () => null }) })
        };
        const service = new StandaloneLivenessService({
            model: livenessStore,
            billing: billingMock,
            policy: async () => ({
                clientId: "1",
                serviceId: "face_liveness",
                version: 3,
                primaryProvider: "perfect_flow_liveness",
                fallbackProvider: null,
                timeoutSeconds: 20
            }),
            transaction: async fn => fn(null),
            env,
            productPolicyStore,
            profileStore: { findOne: () => ({ select: () => ({ lean: async () => ({ identityVersion: 1 }) }) }) }
        });

        const created = await service.create({
            clientId: "1",
            body: { websiteUsernameId: "player-internal-live" },
            idempotencyKey: "live-internal-001",
            baseUrl: "https://api.local"
        });
        assert.equal(created.provider, "perfect_flow_liveness");
        assert.equal(created.status, "prepared");
        const portalToken = created.portalUrl.split("#token=")[1];

        const opened = await service.start(created.sessionId, portalToken, { consent: true });
        assert.ok(opened.internalLiveness);
        assert.equal(opened.awsLiveness, undefined);
        assert.equal(opened.credentials, undefined);
        assert.equal(opened.internalLiveness.steps.length, 3);
        const stepIds = opened.internalLiveness.steps.map(s => s.id);

        // Rechaza intento de falsificacion sin challengeToken valido
        await assert.rejects(
            () => service.result(created.sessionId, portalToken, { passed: true, confidence: 99 }),
            error => error.status === 400 && error.code === "LIVENESS_INVALID_CHALLENGE_PAYLOAD"
        );

        const t0 = Date.now();
        const completed = await service.result(created.sessionId, portalToken, {
            challengeToken: opened.internalLiveness.challengeToken,
            mirrored: false,
            frames: [
                { step: stepIds[0], mimeType: "image/jpeg", base64: TINY_JPEG_1.toString("base64"), capturedAt: new Date(t0).toISOString() },
                { step: stepIds[1], mimeType: "image/jpeg", base64: TINY_JPEG_2.toString("base64"), capturedAt: new Date(t0 + 1400).toISOString() },
                { step: stepIds[2], mimeType: "image/jpeg", base64: TINY_JPEG_3.toString("base64"), capturedAt: new Date(t0 + 2800).toISOString() }
            ]
        });
        assert.equal(completed.status, "verified");
        assert.equal(completed.verified, true);
        assert.equal(completed.evidenceCount, 3);
        assert.equal(completed.billingEventType, "identity_face_liveness_internal");

        assert.equal(billingRecords.length, 1);
        assert.equal(billingRecords[0].eventType, "identity_face_liveness_internal");
        assert.equal(billingRecords[0].verificationSource, "perfect_flow_liveness");
        assert.equal(billingRecords[0].providerExecution.steps[0].provider, "perfect_flow_liveness");
        assert.equal(billingRecords[0].providerExecution.steps[0].engine, "perfect_flow_liveness");

        // Comparacion facial 1:1 usando perfect_flow_liveness y evento propio identity_face_comparison_internal
        const opStore = createMemoryOperationStore();
        const opBillEvents = [];
        const comparison = await runStandaloneIdentityOperation({
            clientId: "1",
            serviceId: "face_comparison",
            idempotencyKey: "cmp-internal-001",
            body: {
                websiteUsernameId: "player-internal-live",
                consent: true,
                sourceImage: { mimeType: "image/jpeg", base64: TINY_JPEG_1.toString("base64") },
                targetImage: { mimeType: "image/jpeg", base64: TINY_JPEG_2.toString("base64") }
            }
        }, {
            env,
            store: opStore,
            resolve: async () => ({
                clientId: "1",
                serviceId: "face_comparison",
                version: 3,
                primaryProvider: "perfect_flow_liveness",
                fallbackProvider: null,
                timeoutSeconds: 15
            }),
            transaction: async fn => fn(null),
            bill: async payload => { opBillEvents.push(payload); }
        });

        assert.equal(comparison.status, "completed");
        assert.equal(comparison.provider, "perfect_flow_liveness");
        assert.equal(comparison.billingEventType, "identity_face_comparison_internal");
        assert.equal(comparison.result.match, true);
        assert.equal(comparison.result.similarity, 95.4);
        assert.equal(opBillEvents.length, 1);
        assert.equal(opBillEvents[0].eventType, "identity_face_comparison_internal");
        assert.equal(opBillEvents[0].verificationSource, "perfect_flow_liveness");
        assert.equal(opBillEvents[0].providerExecution.steps[0].engine, "perfect_flow_liveness");
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});

test("Face comparison internal fallback to AWS records separate fallback_triggered ($0) and billable AWS events", async () => {
    const opStore = createMemoryOperationStore();
    const opBillEvents = [];
    const env = {
        IDENTITY_SERVICE_EVIDENCE_KEY: TEST_KEY,
        PERFECT_FLOW_LIVENESS_URL: "http://127.0.0.1:1",
        AWS_IDENTITY_ENABLED: "true",
        AWS_REGION: "us-east-1",
        AWS_ACCESS_KEY_ID: "AKIAFAKEKEY000000001",
        AWS_SECRET_ACCESS_KEY: "fake-secret-key-for-local-unit-test-only"
    };
    const res = await runStandaloneIdentityOperation({
        clientId: "1",
        serviceId: "face_comparison",
        idempotencyKey: "cmp-fallback-001",
        body: {
            websiteUsernameId: "player-fb",
            consent: true,
            sourceImage: { mimeType: "image/jpeg", base64: TINY_JPEG_1.toString("base64") },
            targetImage: { mimeType: "image/jpeg", base64: TINY_JPEG_2.toString("base64") }
        }
    }, {
        env,
        store: opStore,
        resolve: async () => ({
            clientId: "1",
            serviceId: "face_comparison",
            version: 4,
            primaryProvider: "perfect_flow_liveness",
            fallbackProvider: "aws",
            timeoutSeconds: 10
        }),
        providerDeps: {
            fetchImpl: async () => { throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }); },
            rekognitionClient: {
                send: async () => ({ FaceMatches: [{ Similarity: 96.5 }] }),
                destroy: () => {}
            }
        },
        transaction: async fn => fn(null),
        bill: async payload => { opBillEvents.push(payload); }
    });

    assert.equal(res.provider, "aws");
    assert.equal(res.fallbackUsed, true);
    assert.equal(res.billingEventType, "identity_face_comparison_aws");
    assert.equal(opBillEvents.length, 2);
    assert.equal(opBillEvents[0].eventType, "identity_face_comparison_internal");
    assert.equal(opBillEvents[0].status, "fallback_triggered");
    assert.equal(opBillEvents[0].verificationSource, "perfect_flow_liveness");
    assert.equal(opBillEvents[1].eventType, "identity_face_comparison_aws");
    assert.equal(opBillEvents[1].verificationSource, "aws");
});

test("WithdrawalIdentityCheckFlow runs guided internal liveness without loading AWS SDK and submits challenge frames", async () => {
    const createEl = tag => ({
        tagName: tag.toUpperCase(),
        textContent: "",
        className: "",
        dataset: {},
        children: [],
        attributes: {},
        classList: { add() {}, remove() {} },
        setAttribute(k, v) { this.attributes[k] = v; },
        append(...nodes) { this.children.push(...nodes); },
        replaceChildren(...nodes) { this.children = [...nodes]; }
    });
    const prevDoc = globalThis.document;
    globalThis.document = { createElement: createEl };

    try {
        let awsDetectorLoaded = false;
        let mountedOptions = null;
        const sent = [];
        const challengeToken = randomBytes(32).toString("hex");
        const livenessSessionId = "11111111-2222-4333-8444-555555555555";
        const container = createEl("section");
        let readyClabe = null;

        const flow = new WithdrawalIdentityCheckFlow({
            sessionId: "sess-guided-1",
            container,
            cameraSupported: () => true,
            loadDetector: async () => { awsDetectorLoaded = true; return { mount: () => () => {} }; },
            mountInternalLiveness: (_host, opts) => { mountedOptions = opts; return () => {}; },
            onReady: async clabe => { readyClabe = clabe; },
            send: async (url, opts) => {
                const body = opts?.body ? JSON.parse(opts.body) : undefined;
                sent.push({ url, body });
                if (url.endsWith("/state")) {
                    return {
                        ok: true,
                        status: 200,
                        json: async () => ({
                            success: true,
                            data: {
                                status: "pending",
                                ready: false,
                                nextStep: "liveness",
                                livenessMode: "guided",
                                pending: ["face_liveness"],
                                completed: []
                            }
                        })
                    };
                }
                if (url.endsWith("/liveness/start")) {
                    return {
                        ok: true,
                        status: 200,
                        json: async () => ({
                            success: true,
                            data: {
                                status: "pending",
                                ready: false,
                                livenessMode: "guided",
                                pending: ["face_liveness"],
                                completed: [],
                                internalLiveness: {
                                    sessionId: livenessSessionId,
                                    expiresAt: new Date(Date.now() + 120000).toISOString(),
                                    challengeToken,
                                    steps: [{ id: "center" }, { id: "turn_left" }, { id: "closer" }]
                                }
                            }
                        })
                    };
                }
                if (url.endsWith("/liveness/result")) {
                    return {
                        ok: true,
                        status: 200,
                        json: async () => ({
                            success: true,
                            data: {
                                status: "verified",
                                ready: true,
                                pending: [],
                                completed: ["face_liveness"]
                            }
                        })
                    };
                }
                throw new Error("Unexpected URL: " + url);
            }
        });

        await flow.start({ clabe: "014180140430065410", identityCheck: {} });
        const findNode = (node, pred) => {
            if (pred(node)) return node;
            for (const child of node.children || []) {
                const found = findNode(child, pred);
                if (found) return found;
            }
            return null;
        };
        const checkbox = findNode(container, n => n.tagName === "INPUT" && n.type === "checkbox");
        const startBtn = findNode(container, n => n.tagName === "BUTTON" && n.textContent === "Iniciar prueba de vida");
        assert.ok(checkbox && startBtn);
        checkbox.checked = true;
        checkbox.onchange();
        await startBtn.onclick();

        assert.equal(awsDetectorLoaded, false, "Modo guiado no debe descargar ni cargar el SDK de AWS");
        assert.ok(mountedOptions);
        assert.equal(mountedOptions.challengeToken, challengeToken);

        await mountedOptions.onComplete({
            challengeToken,
            mirrored: false,
            frames: [{ step: "center", mimeType: "image/jpeg", base64: TINY_JPEG_1.toString("base64") }]
        });
        await new Promise(resolve => setTimeout(resolve, 20));
        const resultCall = sent.find(item => item.url.endsWith("/liveness/result"));
        assert.ok(resultCall);
        assert.equal(resultCall.body.challengeToken, challengeToken);
        assert.equal(readyClabe, "014180140430065410");
        flow.cancel();
    } finally {
        globalThis.document = prevDoc;
    }
});
