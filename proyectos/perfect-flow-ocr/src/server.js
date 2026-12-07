import { createInternalOcrApp } from "./app.js";

const port = Number(process.env.PERFECT_FLOW_OCR_PORT) || 4105;
const host = process.env.PERFECT_FLOW_OCR_HOST || "127.0.0.1";
const app = createInternalOcrApp();

app.listen(port, host, () => {
    console.log(`perfect-flow-ocr activo en http://${host}:${port}`);
});
