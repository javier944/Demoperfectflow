/** Chromium real: motor local Tesseract, recursos, CSP y cancelación. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PF_PLAYWRIGHT_MODULE || "playwright");
const region = process.env.AWS_REKOGNITION_LIVENESS_REGION;
delete process.env.AWS_REKOGNITION_LIVENESS_REGION;
const entry = process.argv.includes("--build") ? "../build/app.js" : "../src/app.js";
const { default: app } = await import(entry);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve, reject) => server.once("listening", resolve).once("error", reject));
const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox"]
});

try {
    const base = "http://127.0.0.1:" + server.address().port;
    const pageCsp = (await fetch(base + "/withdrawal/fixture")).headers.get("content-security-policy");
    assert.match(pageCsp, /worker-src 'self'/);
    assert.doesNotMatch(pageCsp, /script-src[^;]*'unsafe-eval'/);
    const workerResponse = await fetch(base + "/shared/ocr/worker.min.js", { method: "HEAD" });
    assert.equal(workerResponse.status, 200);
    const workerCsp = workerResponse.headers.get("content-security-policy");
    assert.match(workerCsp, /script-src 'self' 'wasm-unsafe-eval'/);
    assert.match(workerCsp, /connect-src 'self'/);
    assert.match(workerCsp, /worker-src 'none'/);
    assert.doesNotMatch(workerCsp, /script-src[^;]*'unsafe-eval'|https?:/);
    assert.match(workerResponse.headers.get("content-type"), /javascript/);
    assert.match(workerResponse.headers.get("cache-control"), /max-age=86400/);
    assert.ok(workerResponse.headers.get("etag"));
    const lang = await fetch(base + "/shared/ocr/spa.traineddata.gz", { method: "HEAD" });
    assert.equal(lang.status, 200);
    assert.equal(lang.headers.get("content-encoding"), null);

    const context = await browser.newContext();
    const requests = [], blocked = [], errors = [];
    context.on("request", request => requests.push(request.url()));
    await context.route("**/*", route => {
        if (!route.request().url().startsWith(base + "/")) {
            blocked.push(route.request().url());
            return route.abort();
        }
        return route.continue();
    });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
        if (message.type() === "error") errors.push(message.text());
    });
    await page.route(base + "/ocr-assets-fixture", route => route.fulfill({
        contentType: "text/html",
        headers: { "Content-Security-Policy": pageCsp },
        body: "<!doctype html><meta charset=utf-8><title>OCR sintético</title>"
    }));
    await page.goto(base + "/ocr-assets-fixture");
    const result = await page.evaluate(async () => {
        const cspViolations = [];
        document.addEventListener("securitypolicyviolation", event => cspViolations.push(event.violatedDirective));
        const { createDocumentOcrWorker } = await import("/shared/DocumentLocalOcrLoader.js");
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 20000);
        let worker;
        try {
            worker = await createDocumentOcrWorker({ signal: controller.signal });
            const canvas = document.createElement("canvas");
            canvas.width = 980;
            canvas.height = 340;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, 980, 340);
            ctx.fillStyle = "#111111";
            ctx.font = "42px Arial";
            ["PRUEBA DE LECTURA LOCAL", "DOCUMENTO SINTETICO SIN DATOS", "ESTA IMAGEN NO ES UNA CREDENCIAL"].forEach((line, index) => ctx.fillText(line, 30, 65 + 105 * index));
            const { data } = await worker.recognize(canvas.toDataURL("image/jpeg", .95), {}, { text: true, blocks: true });
            return { found: /LECTURA/i.test(data.text || ""), blocks: data.blocks?.length || 0, cspViolations };
        } finally {
            clearTimeout(timeout);
            await worker?.terminate();
        }
    });
    assert.equal(result.found, true);
    assert.ok(result.blocks >= 1);
    assert.deepEqual(result.cspViolations, []);
    assert.equal(page.workers().length, 0);
    const aborted = await page.evaluate(async () => {
        const { createDocumentOcrWorker } = await import("/shared/DocumentLocalOcrLoader.js");
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 20);
        try {
            const worker = await createDocumentOcrWorker({ signal: controller.signal });
            await worker.terminate();
            return false;
        } catch {
            return true;
        }
    });
    assert.equal(aborted, true);
    await page.waitForFunction(() => window.PerfectFlowDocumentOcr !== undefined);
    assert.equal(page.workers().length, 0);
    assert.deepEqual(blocked, []);
    assert.deepEqual(errors, []);
    assert.ok(requests.some(url => url.endsWith("/shared/ocr/spa.traineddata.gz")));
    assert.ok(requests.some(url => /\/shared\/ocr\/tesseract-core[^/]+\.wasm\.js$/.test(url)));
    assert.ok(requests.every(url => url.startsWith(base + "/")));
    await context.close();
    console.log("OCR local y CSP válidos, sin red externa ni workers pendientes:", entry);
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
    if (region === undefined) delete process.env.AWS_REKOGNITION_LIVENESS_REGION;
    else process.env.AWS_REKOGNITION_LIVENESS_REGION = region;
}
