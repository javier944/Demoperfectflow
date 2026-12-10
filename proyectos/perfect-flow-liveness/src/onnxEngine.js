/**
 * Motor de inferencia facial nativo en Node.js con onnxruntime-node + sharp.
 * Ejecuta tres modelos ONNX estandar sobre CPU (mismo motor C++ de ONNX Runtime):
 *   1. YuNet (face_detection_yunet_2023mar.onnx): deteccion facial + 5 puntos de referencia.
 *   2. MiniFASNetV2 (2.7_80x80_MiniFASNetV2.onnx): anti-spoofing pasivo (foto impresa / pantalla).
 *   3. MobileFaceNet / ArcFace (w600k_mbf.onnx): embeddings L2 de 512 dimensiones sobre rostro alineado 112x112.
 */
import { stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ort from "onnxruntime-node";
import sharp from "sharp";
import {
    computeAntiSpoofCropBox,
    computeEyeOpennessMetric,
    computeFaceSharpness,
    warpFaceRgb
} from "./faceAlign.js";
import { computeFacePoseMetrics, cosineSimilarity, cosineToPercent } from "./challengeVerifier.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MODELS_DIR = path.resolve(__dirname, "..", "models");

const YUNET_INPUT_SIZE = 640;
const YUNET_STRIDES = [8, 16, 32];
const ANTISPOOF_INPUT_SIZE = 80;
const ARCFACE_INPUT_SIZE = 112;

function clamp01(v) {
    return v < 0 ? 0 : (v > 1 ? 1 : v);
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

function applyNms(detections, nmsThreshold = 0.3, topK = 50) {
    const sorted = [...detections].sort((a, b) => b.score - a.score);
    const kept = [];
    for (const candidate of sorted) {
        let suppressed = false;
        for (const existing of kept) {
            if (iou(candidate.bbox, existing.bbox) > nmsThreshold) {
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

function softmax3(logits) {
    const maxVal = Math.max(logits[0], logits[1], logits[2]);
    const e0 = Math.exp(logits[0] - maxVal);
    const e1 = Math.exp(logits[1] - maxVal);
    const e2 = Math.exp(logits[2] - maxVal);
    const sum = e0 + e1 + e2;
    return [e0 / sum, e1 / sum, e2 / sum];
}

function l2Normalize(vec) {
    let normSq = 0;
    for (let i = 0; i < vec.length; i++) normSq += vec[i] * vec[i];
    const norm = Math.sqrt(normSq);
    const out = new Float32Array(vec.length);
    if (norm < 1e-12) return out;
    for (let i = 0; i < vec.length; i++) out[i] = vec[i] / norm;
    return out;
}

/**
 * Decodifica JPEG/PNG con auto-rotacion EXIF a RGB crudo limitando el lado mayor
 * para mantener inferencia rapida y consumo de memoria acotado.
 */
export async function decodeImageToRgb(bytes, maxDim = 960) {
    const base = sharp(bytes, { failOn: "error" }).rotate();
    const meta = await base.metadata();
    const origW = meta.width || 0;
    const origH = meta.height || 0;
    if (origW < 48 || origH < 48) {
        throw Object.assign(new Error("Imagen demasiado pequena para analisis facial."), {
            status: 400,
            code: "IMAGE_TOO_SMALL"
        });
    }
    const resizeOpts = Math.max(origW, origH) > maxDim
        ? { width: maxDim, height: maxDim, fit: "inside", withoutEnlargement: true }
        : null;
    const pipeline = resizeOpts ? base.resize(resizeOpts) : base;
    const { data, info } = await pipeline
        .removeAlpha()
        .toColorspace("srgb")
        .raw()
        .toBuffer({ resolveWithObject: true });
    return {
        rawRgb: data,
        width: info.width,
        height: info.height
    };
}

export class OnnxFaceLivenessEngine {
    constructor(options = {}) {
        this.modelsDir = options.modelsDir || process.env.PERFECT_FLOW_LIVENESS_MODELS_DIR || DEFAULT_MODELS_DIR;
        this.detectorPath = path.join(this.modelsDir, options.detectorFile || "face_detection_yunet_2023mar.onnx");
        this.antiSpoofPath = path.join(this.modelsDir, options.antiSpoofFile || "2.7_80x80_MiniFASNetV2.onnx");
        this.recognizerPath = path.join(this.modelsDir, options.recognizerFile || "w600k_mbf.onnx");
        this.sessions = { detector: null, antiSpoof: null, recognizer: null };
        this.loading = null;
        this.compareCosineThreshold = Number(options.compareCosineThreshold || process.env.PERFECT_FLOW_FACE_COMPARE_COSINE_THRESHOLD || 0.36);
    }

    async checkModelsAvailable() {
        const check = async filePath => {
            try {
                const info = await stat(filePath);
                return info.size > 10000;
            } catch {
                return false;
            }
        };
        const [detector, antiSpoof, recognizer] = await Promise.all([
            check(this.detectorPath),
            check(this.antiSpoofPath),
            check(this.recognizerPath)
        ]);
        return {
            detector,
            antiSpoof,
            recognizer,
            allReady: detector && antiSpoof && recognizer,
            loaded: {
                detector: Boolean(this.sessions.detector),
                antiSpoof: Boolean(this.sessions.antiSpoof),
                recognizer: Boolean(this.sessions.recognizer)
            }
        };
    }

    async ensureLoaded() {
        if (this.sessions.detector && this.sessions.antiSpoof && this.sessions.recognizer) {
            return this.sessions;
        }
        if (this.loading) return this.loading;
        this.loading = (async () => {
            const sessionOpts = {
                executionProviders: ["cpu"],
                graphOptimizationLevel: "all",
                intraOpNumThreads: Math.max(1, Math.min(4, Number(process.env.PERFECT_FLOW_LIVENESS_THREADS) || 2))
            };
            const [detector, antiSpoof, recognizer] = await Promise.all([
                ort.InferenceSession.create(this.detectorPath, sessionOpts),
                ort.InferenceSession.create(this.antiSpoofPath, sessionOpts),
                ort.InferenceSession.create(this.recognizerPath, sessionOpts)
            ]);
            this.sessions = { detector, antiSpoof, recognizer };
            return this.sessions;
        })();
        try {
            return await this.loading;
        } finally {
            this.loading = null;
        }
    }

    /**
     * Detecta rostros y 5 landmarks usando YuNet (640x640 BGR float32 [0..255] con letterbox superior-izquierdo).
     * Replica exactamente FaceDetectorYNImpl::postProcess de OpenCV 4.x.
     */
    async detectFacesFromRgb(rawRgb, width, height, { scoreThreshold = 0.60, nmsThreshold = 0.30 } = {}) {
        const { detector } = await this.ensureLoaded();
        const scale = Math.min(YUNET_INPUT_SIZE / width, YUNET_INPUT_SIZE / height);
        const scaledW = Math.max(1, Math.round(width * scale));
        const scaledH = Math.max(1, Math.round(height * scale));

        const resized = await sharp(rawRgb, { raw: { width, height, channels: 3 } })
            .resize(scaledW, scaledH, { fit: "fill" })
            .raw()
            .toBuffer();

        // Construir tensor NCHW [1, 3, 640, 640] en orden BGR [0..255] con relleno negro a derecha y abajo
        const planeSize = YUNET_INPUT_SIZE * YUNET_INPUT_SIZE;
        const inputData = new Float32Array(3 * planeSize);
        for (let y = 0; y < scaledH; y++) {
            const dstRow = y * YUNET_INPUT_SIZE;
            const srcRow = y * scaledW;
            for (let x = 0; x < scaledW; x++) {
                const srcIdx = (srcRow + x) * 3;
                const dstIdx = dstRow + x;
                // BGR order: B=raw[+2], G=raw[+1], R=raw[+0]
                inputData[dstIdx] = resized[srcIdx + 2];
                inputData[planeSize + dstIdx] = resized[srcIdx + 1];
                inputData[2 * planeSize + dstIdx] = resized[srcIdx];
            }
        }

        const inputName = detector.inputNames[0];
        const outputs = await detector.run({
            [inputName]: new ort.Tensor("float32", inputData, [1, 3, YUNET_INPUT_SIZE, YUNET_INPUT_SIZE])
        });

        const rawDetections = [];
        for (const stride of YUNET_STRIDES) {
            const cols = YUNET_INPUT_SIZE / stride;
            const rows = YUNET_INPUT_SIZE / stride;
            const cls = outputs[`cls_${stride}`].data;
            const obj = outputs[`obj_${stride}`].data;
            const bbox = outputs[`bbox_${stride}`].data;
            const kps = outputs[`kps_${stride}`].data;

            for (let r = 0; r < rows; r++) {
                for (let c = 0; c < cols; c++) {
                    const idx = r * cols + c;
                    const score = Math.sqrt(clamp01(cls[idx]) * clamp01(obj[idx]));
                    if (score < scoreThreshold) continue;

                    const cx = (c + bbox[idx * 4 + 0]) * stride;
                    const cy = (r + bbox[idx * 4 + 1]) * stride;
                    const w = Math.exp(bbox[idx * 4 + 2]) * stride;
                    const h = Math.exp(bbox[idx * 4 + 3]) * stride;
                    const x1 = (cx - w / 2) / scale;
                    const y1 = (cy - h / 2) / scale;
                    const origW = w / scale;
                    const origH = h / scale;

                    const landmarks = [];
                    for (let n = 0; n < 5; n++) {
                        const lx = ((kps[idx * 10 + 2 * n] + c) * stride) / scale;
                        const ly = ((kps[idx * 10 + 2 * n + 1] + r) * stride) / scale;
                        landmarks.push([
                            Math.max(0, Math.min(width - 1, lx)),
                            Math.max(0, Math.min(height - 1, ly))
                        ]);
                    }

                    rawDetections.push({
                        score,
                        bbox: {
                            x: Math.max(0, x1),
                            y: Math.max(0, y1),
                            width: Math.max(1, Math.min(width - Math.max(0, x1), origW)),
                            height: Math.max(1, Math.min(height - Math.max(0, y1), origH))
                        },
                        landmarks
                    });
                }
            }
        }

        const nms = applyNms(rawDetections, nmsThreshold, 20);
        // Ordenar priorizando rostros grandes y confiables
        return nms.sort((a, b) => (b.bbox.width * b.bbox.height * b.score) - (a.bbox.width * a.bbox.height * a.score));
    }

    /**
     * Evalua anti-spoofing pasivo con MiniFASNetV2 (Silent-Face-Anti-Spoofing 2.7_80x80).
     * Entrada exacta del entrenamiento upstream: recorte 2.7x -> 80x80 -> BGR float32 [0..255] NCHW.
     * Clases: [0: spoof_3d/otro, 1: rostro_real, 2: spoof_2d_impresion_pantalla].
     */
    async evaluateAntiSpoofFromRgb(rawRgb, width, height, bbox) {
        const { antiSpoof } = await this.ensureLoaded();
        const crop = computeAntiSpoofCropBox(bbox, width, height, 2.7);
        const cropped = await sharp(rawRgb, { raw: { width, height, channels: 3 } })
            .extract(crop)
            .resize(ANTISPOOF_INPUT_SIZE, ANTISPOOF_INPUT_SIZE, { fit: "fill" })
            .raw()
            .toBuffer();

        const planeSize = ANTISPOOF_INPUT_SIZE * ANTISPOOF_INPUT_SIZE;
        const inputData = new Float32Array(3 * planeSize);
        for (let i = 0; i < planeSize; i++) {
            const srcIdx = i * 3;
            // BGR float32 [0..255] exacto al entrenamiento de Minivision functional.py
            inputData[i] = cropped[srcIdx + 2];
            inputData[planeSize + i] = cropped[srcIdx + 1];
            inputData[2 * planeSize + i] = cropped[srcIdx];
        }

        const inputName = antiSpoof.inputNames[0];
        const outputName = antiSpoof.outputNames[0];
        const outputs = await antiSpoof.run({
            [inputName]: new ort.Tensor("float32", inputData, [1, 3, ANTISPOOF_INPUT_SIZE, ANTISPOOF_INPUT_SIZE])
        });
        const logits = Array.from(outputs[outputName].data);
        const probs = softmax3(logits);
        return {
            realScore: probs[1],
            spoof2dScore: probs[2],
            spoofOtherScore: probs[0],
            predictedClass: probs[1] >= probs[0] && probs[1] >= probs[2] ? "real" : "spoof"
        };
    }

    /**
     * Extrae embedding L2-normalizado de 512 dimensiones con MobileFaceNet / ArcFace (w600k_mbf.onnx).
     * Entrada: rostro alineado 112x112 por 5 landmarks -> RGB float32 normalizado (x - 127.5) / 127.5 NCHW.
     */
    async extractEmbeddingFromRgb(rawRgb, width, height, landmarks) {
        const { recognizer } = await this.ensureLoaded();
        const alignedRgb = warpFaceRgb(rawRgb, width, height, landmarks, ARCFACE_INPUT_SIZE);
        const planeSize = ARCFACE_INPUT_SIZE * ARCFACE_INPUT_SIZE;
        const inputData = new Float32Array(3 * planeSize);
        for (let i = 0; i < planeSize; i++) {
            const srcIdx = i * 3;
            inputData[i] = (alignedRgb[srcIdx] - 127.5) / 127.5;
            inputData[planeSize + i] = (alignedRgb[srcIdx + 1] - 127.5) / 127.5;
            inputData[2 * planeSize + i] = (alignedRgb[srcIdx + 2] - 127.5) / 127.5;
        }
        const inputName = recognizer.inputNames[0];
        const outputName = recognizer.outputNames[0];
        const outputs = await recognizer.run({
            [inputName]: new ort.Tensor("float32", inputData, [1, 3, ARCFACE_INPUT_SIZE, ARCFACE_INPUT_SIZE])
        });
        return l2Normalize(outputs[outputName].data);
    }

    /** Analiza un fotograma completo de prueba de vida (YuNet + pose + ojos + MiniFASNetV2 + ArcFace). */
    async analyzeLivenessFrame(frameBytes, { step = null, sha256 = null, capturedAtMs = null } = {}) {
        const { rawRgb, width, height } = await decodeImageToRgb(frameBytes, 960);
        const detections = await this.detectFacesFromRgb(rawRgb, width, height, { scoreThreshold: 0.60 });
        // Filtrar rostros secundarios insignificantes de fondo (<18% del area del rostro principal)
        const significant = detections.length > 1
            ? detections.filter((det, idx) => {
                if (idx === 0) return true;
                const mainArea = detections[0].bbox.width * detections[0].bbox.height;
                const area = det.bbox.width * det.bbox.height;
                return area >= mainArea * 0.18 && det.score >= 0.68;
            })
            : detections;

        if (significant.length !== 1) {
            return {
                step,
                sha256,
                capturedAtMs,
                imageSize: { width, height },
                faceCount: significant.length,
                detection: null,
                pose: null,
                antiSpoof: null,
                embedding: null,
                sharpness: 0
            };
        }

        const primary = significant[0];
        const eyeOpenness = computeEyeOpennessMetric(rawRgb, width, height, primary.landmarks);
        const sharpness = computeFaceSharpness(rawRgb, width, height, primary.bbox);
        const pose = computeFacePoseMetrics(primary, width, height, eyeOpenness);
        const [antiSpoof, embedding] = await Promise.all([
            this.evaluateAntiSpoofFromRgb(rawRgb, width, height, primary.bbox),
            this.extractEmbeddingFromRgb(rawRgb, width, height, primary.landmarks)
        ]);

        return {
            step,
            sha256,
            capturedAtMs,
            imageSize: { width, height },
            faceCount: 1,
            detection: primary,
            pose,
            antiSpoof,
            embedding,
            sharpness
        };
    }

    /** Compara 1:1 el rostro del INE (`sourceBytes`) contra el rostro en vivo (`targetBytes`). */
    async compareFaces(sourceBytes, targetBytes) {
        const [sourceImg, targetImg] = await Promise.all([
            decodeImageToRgb(sourceBytes, 1280),
            decodeImageToRgb(targetBytes, 960)
        ]);
        // En el INE el rostro puede ser mas pequeno y con holograma: umbral levemente mas sensible (0.50)
        const [sourceFaces, targetFaces] = await Promise.all([
            this.detectFacesFromRgb(sourceImg.rawRgb, sourceImg.width, sourceImg.height, { scoreThreshold: 0.50 }),
            this.detectFacesFromRgb(targetImg.rawRgb, targetImg.width, targetImg.height, { scoreThreshold: 0.60 })
        ]);
        if (!sourceFaces.length || !targetFaces.length) {
            return {
                match: false,
                similarity: 0,
                threshold: 85,
                cosineSimilarity: 0,
                cosineThreshold: this.compareCosineThreshold,
                facesDetected: { source: sourceFaces.length, target: targetFaces.length },
                reason: !sourceFaces.length ? "SOURCE_FACE_NOT_FOUND" : "TARGET_FACE_NOT_FOUND"
            };
        }
        // En el INE puede aparecer la microfoto fantasma: tomar el rostro mas grande y nitido (indice 0 ya ordenado por area*score)
        const sourcePrimary = sourceFaces[0];
        const targetPrimary = targetFaces[0];
        const [sourceEmb, targetEmb] = await Promise.all([
            this.extractEmbeddingFromRgb(sourceImg.rawRgb, sourceImg.width, sourceImg.height, sourcePrimary.landmarks),
            this.extractEmbeddingFromRgb(targetImg.rawRgb, targetImg.width, targetImg.height, targetPrimary.landmarks)
        ]);
        const cosine = cosineSimilarity(sourceEmb, targetEmb);
        const similarity = cosineToPercent(cosine, this.compareCosineThreshold);
        const match = cosine >= this.compareCosineThreshold;

        return {
            match,
            similarity,
            threshold: 85,
            cosineSimilarity: Number(cosine.toFixed(4)),
            cosineThreshold: this.compareCosineThreshold,
            facesDetected: { source: sourceFaces.length, target: targetFaces.length },
            reason: match ? "FACE_MATCH_CONFIRMED" : "FACE_MISMATCH"
        };
    }
}
