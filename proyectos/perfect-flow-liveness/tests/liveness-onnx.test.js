import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { createLivenessServer } from "../src/app.js";
import { OnnxFaceLivenessEngine } from "../src/onnxEngine.js";
import {
    ARCFACE_TEMPLATE_112,
    computeAntiSpoofCropBox,
    estimateSimilarityTransform5pt,
    warpFaceRgb
} from "../src/faceAlign.js";
import {
    computeFacePoseMetrics,
    cosineSimilarity,
    cosineToPercent,
    verifyActiveLivenessChallenge
} from "../src/challengeVerifier.js";

async function makeSyntheticJpeg(width = 320, height = 320, r = 120, g = 140, b = 160) {
    return sharp({
        create: { width, height, channels: 3, background: { r, g, b } }
    }).jpeg({ quality: 85 }).toBuffer();
}

function makeUnitEmbedding(seed = 1) {
    const vec = new Float32Array(512);
    let normSq = 0;
    for (let i = 0; i < 512; i++) {
        const v = Math.sin((i + 1) * seed * 0.17) + Math.cos((i + 3) * seed * 0.11);
        vec[i] = v;
        normSq += v * v;
    }
    const norm = Math.sqrt(normSq);
    for (let i = 0; i < 512; i++) vec[i] /= norm;
    return vec;
}

function makeLandmarks({ cx = 240, cy = 240, iod = 90, yawShift = 0, pitchShift = 0, rollRad = 0 } = {}) {
    const base = [
        [-iod / 2, -iod * 0.2],
        [iod / 2, -iod * 0.2],
        [yawShift * iod, iod * 0.18 + pitchShift * iod],
        [-iod * 0.36, iod * 0.56],
        [iod * 0.36, iod * 0.56]
    ];
    const cos = Math.cos(rollRad);
    const sin = Math.sin(rollRad);
    return base.map(([x, y]) => [
        cx + x * cos - y * sin,
        cy + x * sin + y * cos
    ]);
}

function makeFrameAnalysis({
    step,
    sha256,
    capturedAtMs,
    yawShift = 0,
    pitchShift = 0,
    iod = 90,
    eyeOpenness = 26,
    realScore = 0.93,
    embedding = makeUnitEmbedding(1),
    faceCount = 1,
    width = 480,
    height = 480
}) {
    const bboxW = iod * 1.9;
    const bboxH = iod * 2.3;
    const detection = {
        score: 0.96,
        bbox: { x: 240 - bboxW / 2, y: 240 - bboxH / 2, width: bboxW, height: bboxH },
        landmarks: makeLandmarks({ iod, yawShift, pitchShift })
    };
    return {
        step,
        sha256,
        capturedAtMs,
        imageSize: { width, height },
        faceCount,
        detection: faceCount === 1 ? detection : null,
        pose: faceCount === 1 ? computeFacePoseMetrics(detection, width, height, eyeOpenness) : null,
        antiSpoof: faceCount === 1 ? { realScore, spoof2dScore: 1 - realScore, spoofOtherScore: 0, predictedClass: realScore >= 0.5 ? "real" : "spoof" } : null,
        embedding: faceCount === 1 ? embedding : null
    };
}

test("Umeyama 5-point similarity alignment recovers exact rotation, scale, translation and warps 112x112 RGB", () => {
    const angle = 0.25;
    const scale = 2.4;
    const tx = 140;
    const ty = 85;
    const cos = Math.cos(angle) * scale;
    const sin = Math.sin(angle) * scale;
    const src = ARCFACE_TEMPLATE_112.map(([x, y]) => [
        cos * x - sin * y + tx,
        sin * x + cos * y + ty
    ]);
    const tf = estimateSimilarityTransform5pt(src, ARCFACE_TEMPLATE_112);
    for (let i = 0; i < 5; i++) {
        const px = tf.forward.a * src[i][0] - tf.forward.b * src[i][1] + tf.forward.tx;
        const py = tf.forward.b * src[i][0] + tf.forward.a * src[i][1] + tf.forward.ty;
        assert.ok(Math.abs(px - ARCFACE_TEMPLATE_112[i][0]) < 1e-4);
        assert.ok(Math.abs(py - ARCFACE_TEMPLATE_112[i][1]) < 1e-4);
    }

    const rawRgb = new Uint8Array(480 * 480 * 3).fill(180);
    const warped = warpFaceRgb(rawRgb, 480, 480, makeLandmarks({ cx: 240, cy: 240, iod: 90 }), 112);
    assert.equal(warped.length, 112 * 112 * 3);
    assert.equal(warped[(56 * 112 + 56) * 3], 180);

    const crop = computeAntiSpoofCropBox({ x: 180, y: 150, width: 120, height: 150 }, 480, 480, 2.7);
    assert.ok(crop.left >= 0 && crop.top >= 0);
    assert.ok(crop.left + crop.width <= 480 && crop.top + crop.height <= 480);
    assert.ok(crop.width >= 300 && crop.height >= 350);
});

test("Active challenge verifier approves genuine sequence and blocks spoofs, replay, wrong pose, and face swap", () => {
    const embSame = makeUnitEmbedding(3);
    const embOther = makeUnitEmbedding(19);
    assert.ok(cosineSimilarity(embSame, embSame) > 0.999);
    assert.ok(cosineSimilarity(embSame, embOther) < 0.25);
    assert.ok(cosineToPercent(0.60, 0.36) >= 90);
    assert.ok(cosineToPercent(0.15, 0.36) < 40);

    const t0 = 1700000000000;
    const validFrames = [
        makeFrameAnalysis({ step: "center", sha256: "h1", capturedAtMs: t0, yawShift: 0.0, iod: 90, realScore: 0.91, embedding: embSame }),
        makeFrameAnalysis({ step: "turn_left", sha256: "h2", capturedAtMs: t0 + 1800, yawShift: 0.24, iod: 92, realScore: 0.89, embedding: embSame }),
        makeFrameAnalysis({ step: "closer", sha256: "h3", capturedAtMs: t0 + 3600, yawShift: 0.02, iod: 118, realScore: 0.94, embedding: embSame })
    ];
    const ok = verifyActiveLivenessChallenge({
        challengeSteps: ["center", "turn_left", "closer"],
        analyzedFrames: validFrames,
        mirrored: false
    });
    assert.equal(ok.passed, true);
    assert.equal(ok.challengeVerified, true);
    assert.ok(ok.confidence >= 82);
    assert.equal(ok.referenceFrameIndex, 0);

    // Anti-spoof pasivo rechaza pantalla/foto impresa aunque cumpla pose
    const spoofed = validFrames.map(f => ({ ...f, antiSpoof: { ...f.antiSpoof, realScore: 0.14 } }));
    const spoofVerdict = verifyActiveLivenessChallenge({
        challengeSteps: ["center", "turn_left", "closer"],
        analyzedFrames: spoofed
    });
    assert.equal(spoofVerdict.passed, false);
    assert.ok(spoofVerdict.reasons.includes("PASSIVE_ANTISPOOF_REJECTED"));
    assert.ok(spoofVerdict.confidence < 80);

    // Replay de fotograma duplicado
    const replayed = [validFrames[0], { ...validFrames[1], sha256: "h1" }, validFrames[2]];
    const replayVerdict = verifyActiveLivenessChallenge({
        challengeSteps: ["center", "turn_left", "closer"],
        analyzedFrames: replayed
    });
    assert.equal(replayVerdict.passed, false);
    assert.ok(replayVerdict.reasons.includes("DUPLICATE_FRAME_DETECTED"));

    // Giro en direccion equivocada
    const wrongTurn = [
        validFrames[0],
        makeFrameAnalysis({ step: "turn_left", sha256: "h2", capturedAtMs: t0 + 1800, yawShift: -0.24, iod: 92, realScore: 0.92, embedding: embSame }),
        validFrames[2]
    ];
    const wrongTurnVerdict = verifyActiveLivenessChallenge({
        challengeSteps: ["center", "turn_left", "closer"],
        analyzedFrames: wrongTurn,
        mirrored: false
    });
    assert.equal(wrongTurnVerdict.passed, false);
    assert.ok(wrongTurnVerdict.reasons.some(r => r.includes("HEAD_TURN_NOT_CONFIRMED")));

    // Intercambio de persona a mitad del reto
    const swapped = [
        validFrames[0],
        { ...validFrames[1], embedding: embOther },
        validFrames[2]
    ];
    const swapVerdict = verifyActiveLivenessChallenge({
        challengeSteps: ["center", "turn_left", "closer"],
        analyzedFrames: swapped
    });
    assert.equal(swapVerdict.passed, false);
    assert.ok(swapVerdict.reasons.includes("CROSS_FRAME_IDENTITY_MISMATCH"));

    // Verificacion de parpadeo (blink)
    const blinkOk = verifyActiveLivenessChallenge({
        challengeSteps: ["center", "blink"],
        analyzedFrames: [
            makeFrameAnalysis({ step: "center", sha256: "b1", capturedAtMs: t0, eyeOpenness: 30, realScore: 0.92, embedding: embSame }),
            makeFrameAnalysis({ step: "blink", sha256: "b2", capturedAtMs: t0 + 1400, eyeOpenness: 16, realScore: 0.90, embedding: embSame })
        ]
    });
    assert.equal(blinkOk.passed, true);
});

test("Real ONNX Runtime C++ engine loads YuNet, MiniFASNetV2, and MobileFaceNet (w600k_mbf) and runs live inference", async () => {
    const engine = new OnnxFaceLivenessEngine();
    const available = await engine.checkModelsAvailable();
    assert.equal(available.allReady, true, "Los 3 archivos .onnx deben existir en models/");
    await engine.ensureLoaded();

    const blankJpeg = await makeSyntheticJpeg(320, 320, 120, 125, 130);
    const frameResult = await engine.analyzeLivenessFrame(blankJpeg, { step: "center", sha256: "blank1", capturedAtMs: Date.now() });
    assert.equal(frameResult.faceCount, 0, "YuNet no debe producir falsos positivos en una imagen lisa");

    // Verificar directamente inferencia ONNX de MiniFASNetV2 y MobileFaceNet sobre RGB sintetico
    const rgb = Buffer.alloc(320 * 320 * 3, 128);
    const spoof = await engine.evaluateAntiSpoofFromRgb(rgb, 320, 320, { x: 100, y: 100, width: 100, height: 120 });
    assert.ok(Number.isFinite(spoof.realScore) && spoof.realScore >= 0 && spoof.realScore <= 1);
    assert.equal(spoof.predictedClass, "spoof", "Superficie uniforme plana debe clasificarse como spoof por MiniFASNetV2");

    const emb = await engine.extractEmbeddingFromRgb(rgb, 320, 320, makeLandmarks({ cx: 160, cy: 160, iod: 60 }));
    assert.equal(emb.length, 512);
    const norm = Math.sqrt(emb.reduce((acc, v) => acc + v * v, 0));
    assert.ok(Math.abs(norm - 1) < 1e-3, "El embedding debe estar normalizado L2");
});

test("HTTP server enforces X-Internal-Liveness-Secret, validates media, and serves /health, /internal/liveness/verify, /internal/face/compare", async () => {
    const emb = makeUnitEmbedding(7);
    const stubEngine = {
        checkModelsAvailable: async () => ({ detector: true, antiSpoof: true, recognizer: true, allReady: true }),
        analyzeLivenessFrame: async (_bytes, meta) => {
            const idx = meta.step === "center" ? 0 : (meta.step === "turn_right" ? 1 : 2);
            return makeFrameAnalysis({
                step: meta.step,
                sha256: meta.sha256,
                capturedAtMs: meta.capturedAtMs,
                yawShift: idx === 1 ? -0.24 : 0,
                iod: idx === 2 ? 120 : 90,
                realScore: 0.94,
                embedding: emb
            });
        },
        compareFaces: async () => ({
            match: true,
            similarity: 94.2,
            threshold: 85,
            cosineSimilarity: 0.62,
            cosineThreshold: 0.36,
            facesDetected: { source: 1, target: 1 },
            reason: "FACE_MATCH_CONFIRMED"
        })
    };

    const server = createLivenessServer({
        env: { PERFECT_FLOW_LIVENESS_SECRET: "secret-liveness-test-123" },
        engine: stubEngine
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    try {
        const health = await fetch(`${base}/health`).then(r => r.json());
        assert.equal(health.ok, true);
        assert.equal(health.engine, "perfect_flow_liveness_onnx");

        const unauth = await fetch(`${base}/internal/face/compare`, { method: "POST", body: "{}" });
        assert.equal(unauth.status, 401);

        const f1 = (await makeSyntheticJpeg(200, 200, 100, 100, 100)).toString("base64");
        const f2 = (await makeSyntheticJpeg(200, 200, 110, 100, 100)).toString("base64");
        const f3 = (await makeSyntheticJpeg(200, 200, 120, 100, 100)).toString("base64");

        const t0 = Date.now();
        const livenessRes = await fetch(`${base}/internal/liveness/verify`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Internal-Liveness-Secret": "secret-liveness-test-123"
            },
            body: JSON.stringify({
                challengeSteps: ["center", "turn_right", "closer"],
                mirrored: false,
                frames: [
                    { step: "center", mimeType: "image/jpeg", base64: f1, capturedAt: new Date(t0).toISOString() },
                    { step: "turn_right", mimeType: "image/jpeg", base64: f2, capturedAt: new Date(t0 + 1500).toISOString() },
                    { step: "closer", mimeType: "image/jpeg", base64: f3, capturedAt: new Date(t0 + 3000).toISOString() }
                ]
            })
        }).then(r => r.json());

        assert.equal(livenessRes.success, true);
        assert.equal(livenessRes.passed, true);
        assert.equal(livenessRes.status, "SUCCEEDED");
        assert.ok(livenessRes.confidence >= 82);
        assert.equal(livenessRes.referenceFrameIndex, 0);

        const compareRes = await fetch(`${base}/internal/face/compare`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Internal-Liveness-Secret": "secret-liveness-test-123"
            },
            body: JSON.stringify({
                sourceImage: { mimeType: "image/jpeg", base64: f1 },
                targetImage: { mimeType: "image/jpeg", base64: f2 }
            })
        }).then(r => r.json());
        assert.equal(compareRes.success, true);
        assert.equal(compareRes.match, true);
        assert.equal(compareRes.similarity, 94.2);

        // Escenarios negativos y bordes HTTP:
        // 1. Secuencia de reto invalida -> 400 INVALID_CHALLENGE_STEPS
        const badSteps = await fetch(`${base}/internal/liveness/verify`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Internal-Liveness-Secret": "secret-liveness-test-123"
            },
            body: JSON.stringify({ challengeSteps: ["center"], frames: [] })
        });
        assert.equal(badSteps.status, 400);
        assert.equal((await badSteps.json()).code, "INVALID_CHALLENGE_STEPS");

        // 2. Cantidad de fotogramas distinta a challengeSteps -> 400 INVALID_LIVENESS_FRAMES
        const mismatchFrames = await fetch(`${base}/internal/liveness/verify`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Internal-Liveness-Secret": "secret-liveness-test-123"
            },
            body: JSON.stringify({
                challengeSteps: ["center", "turn_left"],
                frames: [{ step: "center", mimeType: "image/jpeg", base64: f1 }]
            })
        });
        assert.equal(mismatchFrames.status, 400);
        assert.equal((await mismatchFrames.json()).code, "INVALID_LIVENESS_FRAMES");

        // 3. Bytes corruptos (no JPEG ni PNG) -> 400 INVALID_LIVENESS_IMAGE
        const corruptImg = await fetch(`${base}/internal/face/compare`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Internal-Liveness-Secret": "secret-liveness-test-123"
            },
            body: JSON.stringify({
                sourceImage: { mimeType: "image/jpeg", base64: Buffer.from("not-a-jpeg").toString("base64") },
                targetImage: { mimeType: "image/jpeg", base64: f2 }
            })
        });
        assert.equal(corruptImg.status, 400);
        assert.equal((await corruptImg.json()).code, "INVALID_LIVENESS_IMAGE");

        // 4. JSON mal formado -> 400 INVALID_JSON y ruta inexistente -> 404
        const badJson = await fetch(`${base}/internal/face/compare`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Internal-Liveness-Secret": "secret-liveness-test-123"
            },
            body: "{bad json"
        });
        assert.equal(badJson.status, 400);
        assert.equal((await badJson.json()).code, "INVALID_JSON");

        const notFound = await fetch(`${base}/internal/unknown`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Internal-Liveness-Secret": "secret-liveness-test-123"
            },
            body: "{}"
        });
        assert.equal(notFound.status, 404);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});

test("HTTP /health responds 503 when ONNX models are missing and mirrored challenge verifier handles mirrored frames", async () => {
    const emb = makeUnitEmbedding(11);
    const t0 = 1700001000000;
    const mirroredOk = verifyActiveLivenessChallenge({
        challengeSteps: ["center", "turn_left", "turn_right"],
        mirrored: true,
        analyzedFrames: [
            makeFrameAnalysis({ step: "center", sha256: "m1", capturedAtMs: t0, yawShift: 0.0, realScore: 0.92, embedding: emb }),
            makeFrameAnalysis({ step: "turn_left", sha256: "m2", capturedAtMs: t0 + 1500, yawShift: -0.24, realScore: 0.91, embedding: emb }),
            makeFrameAnalysis({ step: "turn_right", sha256: "m3", capturedAtMs: t0 + 3000, yawShift: 0.24, realScore: 0.93, embedding: emb })
        ]
    });
    assert.equal(mirroredOk.passed, true);

    const degradedServer = createLivenessServer({
        env: {},
        engine: {
            checkModelsAvailable: async () => ({ detector: false, antiSpoof: true, recognizer: true, allReady: false })
        }
    });
    await new Promise((resolve) => degradedServer.listen(0, "127.0.0.1", resolve));
    const { port } = degradedServer.address();
    try {
        const res = await fetch(`http://127.0.0.1:${port}/health`);
        assert.equal(res.status, 503);
        const json = await res.json();
        assert.equal(json.ok, false);
    } finally {
        await new Promise((resolve) => degradedServer.close(resolve));
    }
});
