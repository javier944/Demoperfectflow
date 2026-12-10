/**
 * Web Worker de detección facial en tiempo real con YuNet ONNX (face_detection_yunet_2023mar.onnx).
 * Replica exactamente el preprocesamiento, postprocesamiento y geometría facial del servidor
 * para guiar la auto-captura sin botones, manteniendo la verificación definitiva en el servidor.
 */
/* global importScripts, ort */

const YUNET_INPUT_SIZE = 640;
const YUNET_STRIDES = [8, 16, 32];
const PLANE_SIZE = YUNET_INPUT_SIZE * YUNET_INPUT_SIZE;

let session = null;
let inputName = "input";
let inputBuffer = null;

function clamp01(value) {
    return value < 0 ? 0 : (value > 1 ? 1 : value);
}

function iou(a, b) {
    const x1 = Math.max(a.x, b.x);
    const y1 = Math.max(a.y, b.y);
    const x2 = Math.min(a.x + a.width, b.x + b.width);
    const y2 = Math.min(a.y + a.height, b.y + b.height);
    const interW = Math.max(0, x2 - x1);
    const interH = Math.max(0, y2 - y1);
    const inter = interW * interH;
    if (inter <= 0) return 0;
    const areaA = Math.max(0, a.width) * Math.max(0, a.height);
    const areaB = Math.max(0, b.width) * Math.max(0, b.height);
    const union = areaA + areaB - inter;
    return union > 0 ? inter / union : 0;
}

function applyNms(detections, nmsThreshold = 0.3, topK = 10) {
    const sorted = detections.slice().sort((a, b) => b.score - a.score);
    const kept = [];
    for (let i = 0; i < sorted.length; i++) {
        const candidate = sorted[i];
        let suppressed = false;
        for (let j = 0; j < kept.length; j++) {
            if (iou(candidate.bbox, kept[j].bbox) > nmsThreshold) {
                suppressed = true;
                break;
            }
        }
        if (!suppressed) {
            kept.push(candidate);
            if (kept.length >= topK) break;
        }
    }
    return kept;
}

function canonicalize5Landmarks(landmarks) {
    const e0 = landmarks[0];
    const e1 = landmarks[1];
    const nose = landmarks[2];
    const m0 = landmarks[3];
    const m1 = landmarks[4];
    const eyes = e0[0] <= e1[0] ? [e0, e1] : [e1, e0];
    const mouth = m0[0] <= m1[0] ? [m0, m1] : [m1, m0];
    return [eyes[0], eyes[1], nose, mouth[0], mouth[1]];
}

function computePose(detection, width, height) {
    const ordered = canonicalize5Landmarks(detection.landmarks);
    const eyeLeft = ordered[0];
    const eyeRight = ordered[1];
    const nose = ordered[2];
    const mouthLeft = ordered[3];
    const mouthRight = ordered[4];

    const eyeMidX = (eyeLeft[0] + eyeRight[0]) / 2;
    const eyeMidY = (eyeLeft[1] + eyeRight[1]) / 2;
    const mouthMidX = (mouthLeft[0] + mouthRight[0]) / 2;
    const mouthMidY = (mouthLeft[1] + mouthRight[1]) / 2;
    const interOcular = Math.hypot(eyeRight[0] - eyeLeft[0], eyeRight[1] - eyeLeft[1]);
    const eyeToMouth = Math.hypot(mouthMidX - eyeMidX, mouthMidY - eyeMidY);

    const yawRatio = interOcular > 1 ? (nose[0] - eyeMidX) / interOcular : 0;
    const pitchRatio = eyeToMouth > 1 ? (nose[1] - eyeMidY) / eyeToMouth : 0.5;
    const rollDeg = Math.atan2(eyeRight[1] - eyeLeft[1], eyeRight[0] - eyeLeft[0]) * (180 / Math.PI);

    const bboxCenterX = (detection.bbox.x + detection.bbox.width / 2) / Math.max(1, width);
    const bboxCenterY = (detection.bbox.y + detection.bbox.height / 2) / Math.max(1, height);
    const faceWidthRatio = detection.bbox.width / Math.max(1, width);
    const faceAreaRatio = (detection.bbox.width * detection.bbox.height) / Math.max(1, width * height);
    const interOcularRatio = interOcular / Math.max(1, width);

    return {
        yawRatio: Number(yawRatio.toFixed(4)),
        pitchRatio: Number(pitchRatio.toFixed(4)),
        rollDeg: Number(rollDeg.toFixed(2)),
        bboxCenterX: Number(bboxCenterX.toFixed(4)),
        bboxCenterY: Number(bboxCenterY.toFixed(4)),
        faceWidthRatio: Number(faceWidthRatio.toFixed(4)),
        faceAreaRatio: Number(faceAreaRatio.toFixed(4)),
        interOcularRatio: Number(interOcularRatio.toFixed(4)),
    };
}

function computeFaceQuality(rgba, width, height, bbox) {
    const x0 = Math.max(1, Math.round(bbox.x));
    const y0 = Math.max(1, Math.round(bbox.y));
    const x1 = Math.min(width - 2, Math.round(bbox.x + bbox.width));
    const y1 = Math.min(height - 2, Math.round(bbox.y + bbox.height));
    const span = Math.max(x1 - x0, y1 - y0);
    if (span < 6) {
        return { brightness: 0, sharpness: 0 };
    }
    const step = Math.max(1, Math.floor(span / 56));
    let lumSum = 0;
    let lapSum = 0;
    let lapSqSum = 0;
    let count = 0;

    const lumAt = (x, y) => {
        const idx = (y * width + x) * 4;
        return 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
    };

    for (let y = y0; y <= y1; y += step) {
        for (let x = x0; x <= x1; x += step) {
            const center = lumAt(x, y);
            const lap = -4 * center + lumAt(x - 1, y) + lumAt(x + 1, y) + lumAt(x, y - 1) + lumAt(x, y + 1);
            lumSum += center;
            lapSum += lap;
            lapSqSum += lap * lap;
            count++;
        }
    }
    if (!count) return { brightness: 0, sharpness: 0 };
    const brightness = lumSum / count;
    const meanLap = lapSum / count;
    const sharpness = Math.max(0, lapSqSum / count - meanLap * meanLap);
    return {
        brightness: Number(brightness.toFixed(1)),
        sharpness: Number(sharpness.toFixed(1)),
    };
}

function computeFrameBrightness(rgba, width, height) {
    const step = Math.max(4, Math.floor(Math.max(width, height) / 48));
    let sum = 0;
    let count = 0;
    for (let y = 0; y < height; y += step) {
        for (let x = 0; x < width; x += step) {
            const idx = (y * width + x) * 4;
            sum += 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
            count++;
        }
    }
    return count ? Number((sum / count).toFixed(1)) : 0;
}

async function initDetector(assetBase) {
    const base = new URL(assetBase || "/shared/liveness/", self.location.origin).href;
    importScripts(base + "ort.wasm.min.js");
    ort.env.wasm.wasmPaths = base;
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;

    const response = await fetch(base + "face_detection_yunet_2023mar.onnx", {
        cache: "force-cache",
        credentials: "omit",
    });
    if (!response.ok) {
        throw new Error("No se pudo cargar el modelo local de detección facial.");
    }
    const modelBuffer = await response.arrayBuffer();
    session = await ort.InferenceSession.create(modelBuffer, {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
    });
    inputName = session.inputNames[0] || "input";
    inputBuffer = new Float32Array(3 * PLANE_SIZE);
}

async function detectFrame(rgbaBuffer, width, height, scoreThreshold = 0.6) {
    if (!session || !inputBuffer) {
        throw new Error("El detector facial aún no está inicializado.");
    }
    const rgba = new Uint8ClampedArray(rgbaBuffer);
    const scaledW = Math.min(YUNET_INPUT_SIZE, Math.max(1, width));
    const scaledH = Math.min(YUNET_INPUT_SIZE, Math.max(1, height));

    inputBuffer.fill(0);
    for (let y = 0; y < scaledH; y++) {
        const dstRow = y * YUNET_INPUT_SIZE;
        const srcRow = y * width;
        for (let x = 0; x < scaledW; x++) {
            const srcIdx = (srcRow + x) * 4;
            const dstIdx = dstRow + x;
            // YuNet espera canales BGR [0..255] en formato NCHW.
            inputBuffer[dstIdx] = rgba[srcIdx + 2];
            inputBuffer[PLANE_SIZE + dstIdx] = rgba[srcIdx + 1];
            inputBuffer[2 * PLANE_SIZE + dstIdx] = rgba[srcIdx];
        }
    }

    const tensor = new ort.Tensor("float32", inputBuffer, [1, 3, YUNET_INPUT_SIZE, YUNET_INPUT_SIZE]);
    const outputs = await session.run({ [inputName]: tensor });

    const rawDetections = [];
    for (let s = 0; s < YUNET_STRIDES.length; s++) {
        const stride = YUNET_STRIDES[s];
        const cols = YUNET_INPUT_SIZE / stride;
        const rows = YUNET_INPUT_SIZE / stride;
        const cls = outputs["cls_" + stride].data;
        const obj = outputs["obj_" + stride].data;
        const bbox = outputs["bbox_" + stride].data;
        const kps = outputs["kps_" + stride].data;

        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const idx = r * cols + c;
                const score = Math.sqrt(clamp01(cls[idx]) * clamp01(obj[idx]));
                if (score < scoreThreshold) continue;

                const cx = (c + bbox[idx * 4 + 0]) * stride;
                const cy = (r + bbox[idx * 4 + 1]) * stride;
                const w = Math.exp(bbox[idx * 4 + 2]) * stride;
                const h = Math.exp(bbox[idx * 4 + 3]) * stride;
                const x1 = Math.max(0, cx - w / 2);
                const y1 = Math.max(0, cy - h / 2);

                const landmarks = [];
                for (let n = 0; n < 5; n++) {
                    const lx = (kps[idx * 10 + 2 * n] + c) * stride;
                    const ly = (kps[idx * 10 + 2 * n + 1] + r) * stride;
                    landmarks.push([
                        Math.max(0, Math.min(scaledW - 1, lx)),
                        Math.max(0, Math.min(scaledH - 1, ly)),
                    ]);
                }

                rawDetections.push({
                    score,
                    bbox: {
                        x: x1,
                        y: y1,
                        width: Math.max(1, Math.min(scaledW - x1, w)),
                        height: Math.max(1, Math.min(scaledH - y1, h)),
                    },
                    landmarks,
                });
            }
        }
    }

    const detections = applyNms(rawDetections, 0.3, 10);
    if (detections.length === 0) {
        return {
            faceCount: 0,
            score: 0,
            pose: null,
            quality: { brightness: computeFrameBrightness(rgba, scaledW, scaledH), sharpness: 0 },
        };
    }

    const primary = detections[0];
    const pose = computePose(primary, scaledW, scaledH);
    const quality = computeFaceQuality(rgba, scaledW, scaledH, primary.bbox);

    return {
        faceCount: detections.length,
        score: Number(primary.score.toFixed(4)),
        pose,
        quality,
    };
}

self.onmessage = async (event) => {
    const msg = event.data || {};
    if (msg.type === "init") {
        try {
            await initDetector(msg.assetBase);
            self.postMessage({ type: "ready" });
        } catch (error) {
            self.postMessage({
                type: "error",
                message: error?.message || "No se pudo iniciar la detección facial local.",
            });
        }
        return;
    }

    if (msg.type === "detect") {
        try {
            const result = await detectFrame(msg.rgba, msg.width, msg.height, msg.scoreThreshold);
            self.postMessage({ type: "result", id: msg.id, ...result });
        } catch (error) {
            self.postMessage({
                type: "detect-error",
                id: msg.id,
                message: error?.message || "Error al analizar el fotograma.",
            });
        }
        return;
    }

    if (msg.type === "dispose") {
        const current = session;
        session = null;
        inputBuffer = null;
        if (current && typeof current.release === "function") {
            try {
                await current.release();
            } catch {
                // Ignora errores de liberación al cerrar el worker.
            }
        }
        self.close();
    }
};
