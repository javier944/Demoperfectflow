import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LivenessAutoEvaluator } from "../public/shared/LivenessAutoEvaluator.js";
import { InternalLivenessCapture } from "../public/shared/InternalLivenessCapture.js";
import app from "../src/app.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");

function makePose(overrides = {}) {
    return {
        yawRatio: 0,
        pitchRatio: 0.5,
        rollDeg: 0,
        bboxCenterX: 0.5,
        bboxCenterY: 0.5,
        faceWidthRatio: 0.36,
        faceAreaRatio: 0.18,
        interOcularRatio: 0.16,
        ...overrides,
    };
}

function makeSample(poseOverrides = {}, sampleOverrides = {}) {
    return {
        faceCount: 1,
        score: 0.94,
        pose: makePose(poseOverrides),
        quality: { brightness: 135, sharpness: 65 },
        ...sampleOverrides,
    };
}

function createFakeDom() {
    const createNode = (tag) => ({
        tagName: String(tag).toUpperCase(),
        className: "",
        textContent: "",
        dataset: {},
        attributes: {},
        children: [],
        autoplay: false,
        playsInline: false,
        muted: false,
        srcObject: null,
        videoWidth: 640,
        videoHeight: 480,
        async play() {},
        setAttribute(k, v) { this.attributes[k] = String(v); },
        appendChild(child) { this.children.push(child); return child; },
        append(...nodes) { this.children.push(...nodes); },
        replaceChildren(...nodes) { this.children = [...nodes]; },
    });
    return {
        createElement: createNode,
        createElementNS: (_ns, tag) => createNode(tag),
    };
}

function collectTags(node, out = []) {
    if (!node) return out;
    if (node.tagName) out.push(node.tagName);
    for (const child of node.children || []) collectTags(child, out);
    return out;
}

test("LivenessAutoEvaluator valida calidad, dirección de giro, acercamiento y estabilidad", () => {
    const ev = new LivenessAutoEvaluator(["center", "turn_left", "closer"], {
        minHoldMsCenter: 400,
        minHoldMsMotion: 250,
        minCaptureGapMs: 500,
    });

    // Sin rostro y con poca luz
    let res = ev.evaluate({ faceCount: 0, score: 0, pose: null, quality: { brightness: 20, sharpness: 0 } }, 1000);
    assert.equal(res.readyToCapture, false);
    assert.equal(res.code, "LOW_LIGHT");

    // Múltiples rostros
    res = ev.evaluate(makeSample({}, { faceCount: 2 }), 1100);
    assert.equal(res.readyToCapture, false);
    assert.equal(res.code, "MULTIPLE_FACES");

    // Borroso (movimiento rápido)
    res = ev.evaluate(makeSample({}, { quality: { brightness: 130, sharpness: 3 } }), 1200);
    assert.equal(res.readyToCapture, false);
    assert.equal(res.code, "MOTION_BLUR");

    // Paso 1 (center): estable durante 400 ms -> dispara captura
    res = ev.evaluate(makeSample(), 2000);
    assert.equal(res.readyToCapture, false);
    assert.equal(res.code, "HOLDING");
    res = ev.evaluate(makeSample(), 2420);
    assert.equal(res.readyToCapture, true);
    assert.equal(res.code, "READY");
    ev.recordCapture(makePose(), 2420);
    assert.equal(ev.currentStep, "turn_left");

    // Paso 2 (turn_left): giro al lado equivocado -> indica girar al otro lado
    res = ev.evaluate(makeSample({ yawRatio: -0.18 }), 3100);
    assert.equal(res.readyToCapture, false);
    assert.equal(res.code, "WRONG_DIRECTION");

    // Giro insuficiente -> progreso parcial
    res = ev.evaluate(makeSample({ yawRatio: 0.08 }), 3200);
    assert.equal(res.readyToCapture, false);
    assert.equal(res.code, "TURN_MORE");
    assert.ok(res.progress > 0 && res.progress < 1);

    // Giro correcto (mirrored: false => +deltaYaw >= 0.15) mantenido 250 ms
    res = ev.evaluate(makeSample({ yawRatio: 0.2 }), 3300);
    assert.equal(res.readyToCapture, false);
    res = ev.evaluate(makeSample({ yawRatio: 0.21 }), 3580);
    assert.equal(res.readyToCapture, true);
    ev.recordCapture(makePose({ yawRatio: 0.21 }), 3580);
    assert.equal(ev.currentStep, "closer");

    // Paso 3 (closer): aún lejos -> pide acercarse
    res = ev.evaluate(makeSample({ interOcularRatio: 0.17, faceAreaRatio: 0.19 }), 4200);
    assert.equal(res.readyToCapture, false);
    assert.equal(res.code, "MOVE_CLOSER");

    // Más cerca (>= 1.18x IOD / >= 1.32x área) y estable 250 ms -> dispara captura
    res = ev.evaluate(makeSample({ interOcularRatio: 0.2, faceAreaRatio: 0.27, faceWidthRatio: 0.48 }), 4300);
    assert.equal(res.readyToCapture, false);
    res = ev.evaluate(makeSample({ interOcularRatio: 0.2, faceAreaRatio: 0.27, faceWidthRatio: 0.48 }), 4580);
    assert.equal(res.readyToCapture, true);
    ev.recordCapture(makePose({ interOcularRatio: 0.2, faceAreaRatio: 0.27 }), 4580);
    assert.equal(ev.completed, true);
});

test("InternalLivenessCapture completa los 3 pasos automáticamente sin botones y libera cámara y worker", async () => {
    const prevDoc = globalThis.document;
    globalThis.document = createFakeDom();

    let clock = 10000;
    let trackStopped = false;
    let detectorDestroyed = false;
    let completedPayload = null;
    const stepSamples = [
        makeSample(),
        makeSample(),
        makeSample({ yawRatio: 0.22 }),
        makeSample({ yawRatio: 0.23 }),
        makeSample({ interOcularRatio: 0.21, faceAreaRatio: 0.28, faceWidthRatio: 0.48 }),
        makeSample({ interOcularRatio: 0.21, faceAreaRatio: 0.28, faceWidthRatio: 0.48 }),
    ];
    let sampleIdx = 0;

    try {
        const host = globalThis.document.createElement("div");
        const done = new Promise((resolve, reject) => {
            const capture = new InternalLivenessCapture({
                challengeToken: "a".repeat(64),
                steps: [{ id: "center" }, { id: "turn_left" }, { id: "closer" }],
                expiresAt: clock + 120000,
                detectIntervalMs: 5,
                transitionDelayMs: 5,
                now: () => {
                    clock += 300;
                    return clock;
                },
                evaluatorConfig: { minHoldMsCenter: 200, minHoldMsMotion: 200, minCaptureGapMs: 100 },
                getUserMedia: async () => ({
                    getTracks: () => [{ stop() { trackStopped = true; } }],
                }),
                createDetector: () => ({
                    async init() {},
                    async detectVideoFrame() {
                        const s = stepSamples[Math.min(sampleIdx, stepSamples.length - 1)];
                        sampleIdx += 1;
                        return s;
                    },
                    destroy() { detectorDestroyed = true; },
                }),
                captureFrame: () => ({ mimeType: "image/jpeg", base64: "ZmFrZS1qcGVn" }),
                onComplete: (payload) => {
                    completedPayload = payload;
                    resolve();
                },
                onError: reject,
            });
            capture.render(host);
            const tags = collectTags(host);
            assert.equal(tags.includes("BUTTON"), false, "La captura automática no debe mostrar botones manuales");
        });

        await done;
        assert.ok(completedPayload);
        assert.equal(completedPayload.mirrored, false);
        assert.deepEqual(completedPayload.frames.map((f) => f.step), ["center", "turn_left", "closer"]);
        assert.equal(trackStopped, true);
        assert.equal(detectorDestroyed, true);
    } finally {
        globalThis.document = prevDoc;
    }
});

test("InternalLivenessCapture usa respaldo automático por tiempo si el detector WASM falla", async () => {
    const prevDoc = globalThis.document;
    globalThis.document = createFakeDom();

    let clock = 20000;
    let completedPayload = null;
    try {
        const host = globalThis.document.createElement("div");
        const done = new Promise((resolve, reject) => {
            const capture = new InternalLivenessCapture({
                challengeToken: "b".repeat(64),
                steps: [{ id: "center" }, { id: "turn_right" }],
                expiresAt: clock + 120000,
                fallbackStepDelayMs: 50,
                transitionDelayMs: 5,
                now: () => {
                    clock += 40;
                    return clock;
                },
                getUserMedia: async () => ({
                    getTracks: () => [{ stop() {} }],
                }),
                createDetector: () => ({
                    async init() { throw new Error("WASM bloqueado"); },
                    destroy() {},
                }),
                captureFrame: () => ({ mimeType: "image/jpeg", base64: "ZmFrZS1qcGVn" }),
                onComplete: (payload) => {
                    completedPayload = payload;
                    resolve();
                },
                onError: reject,
            });
            capture.render(host);
        });

        await done;
        assert.ok(completedPayload);
        assert.deepEqual(completedPayload.frames.map((f) => f.step), ["center", "turn_right"]);
    } finally {
        globalThis.document = prevDoc;
    }
});

test("Los recursos locales YuNet/WASM se empaquetan en public-build/shared/liveness y se sirven con CSP estricta", async (t) => {
    const outDir = path.join(rootDir, "public-build", "shared", "liveness");
    for (const file of [
        "worker.js",
        "ort.wasm.min.js",
        "ort-wasm-simd-threaded.mjs",
        "ort-wasm-simd-threaded.wasm",
        "face_detection_yunet_2023mar.onnx",
        "onnxruntime-NOTICE.txt",
    ]) {
        assert.equal(fs.existsSync(path.join(outDir, file)), true, `Falta recurso empaquetado ${file}`);
    }

    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const base = "http://127.0.0.1:" + server.address().port;

    const workerRes = await fetch(`${base}/shared/liveness/worker.js`);
    assert.equal(workerRes.status, 200);
    assert.match(workerRes.headers.get("content-type") || "", /javascript/i);
    assert.match(workerRes.headers.get("content-security-policy") || "", /'wasm-unsafe-eval'/);
    assert.match(workerRes.headers.get("content-security-policy") || "", /frame-ancestors 'none'/);

    const modelRes = await fetch(`${base}/shared/liveness/face_detection_yunet_2023mar.onnx`);
    assert.equal(modelRes.status, 200);
    const bytes = new Uint8Array(await modelRes.arrayBuffer());
    assert.ok(bytes.byteLength > 200000);
});
