import path from "node:path";
import { fileURLToPath } from "node:url";
import ort from "onnxruntime-node";
import sharp from "sharp";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const modelsDir = path.resolve(__dirname, "..", "models");

console.log("sharp versions:", sharp.versions);

for (const file of [
    "face_detection_yunet_2023mar.onnx",
    "2.7_80x80_MiniFASNetV2.onnx",
    "w600k_mbf.onnx"
]) {
    const full = path.join(modelsDir, file);
    const session = await ort.InferenceSession.create(full, { executionProviders: ["cpu"] });
    console.log("\n=== MODEL:", file, "===");
    console.log("inputNames:", session.inputNames);
    console.log("inputMetadata:", JSON.stringify(session.inputMetadata));
    console.log("outputNames:", session.outputNames);
    console.log("outputMetadata:", JSON.stringify(session.outputMetadata));
}
