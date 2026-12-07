/** Chromium real: OpenCV local en las rutas de la API, con la CSP del portal. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PF_PLAYWRIGHT_MODULE || "playwright");
const asset = "/shared/opencv-5.0.0.js";
const originalRegion = process.env.AWS_REKOGNITION_LIVENESS_REGION;
delete process.env.AWS_REKOGNITION_LIVENESS_REGION;
const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox"]
});

try {
    // Ejecutar ambas variantes en procesos distintos: los modelos de Mongoose no se redeclaran.
    for (const entry of [process.argv.includes("--build") ? "../build/app.js" : "../src/app.js"]) {
        const { default: app } = await import(entry);
        const server = app.listen(0, "127.0.0.1");
        await new Promise((resolve, reject) => server.once("listening", resolve).once("error", reject));
        try {
            const base = "http://127.0.0.1:" + server.address().port;
            const portal = await fetch(base + "/withdrawal/fixture");
            assert.equal(portal.status, 200);
            const csp = portal.headers.get("content-security-policy");
            assert.match(csp, /script-src 'self' 'wasm-unsafe-eval'/);
            assert.doesNotMatch(csp, /script-src[^;]*'unsafe-eval'|connect-src[^;]*[*]/);
            const ordinary = await fetch(base + asset, { headers: { "Accept-Encoding": "gzip" } });
            assert.equal(ordinary.status, 200);
            assert.match(ordinary.headers.get("content-type"), /javascript/);
            assert.equal(ordinary.headers.get("content-encoding"), "gzip");
            assert.match(ordinary.headers.get("vary"), /Accept-Encoding/i);
            assert.doesNotMatch(ordinary.headers.get("content-security-policy"), /wasm-unsafe-eval/);
            const decoded = await ordinary.text();
            assert.ok(decoded.includes("function craftInvokerFunction("));
            const plain = await fetch(base + asset, { headers: { "Accept-Encoding": "identity" } });
            assert.equal(plain.headers.get("content-encoding"), null);
            assert.equal(await plain.text(), decoded);

            const page = await browser.newPage();
            const failures = [];
            const requests = [];
            page.on("pageerror", error => failures.push(error.message));
            page.on("console", message => {
                if (message.type() === "error") failures.push(message.text());
            });
            page.on("request", request => requests.push(request.url()));
            await page.route(base + "/capture-test", route => route.fulfill({
                status: 200,
                headers: { "Content-Security-Policy": csp, "Content-Type": "text/html" },
                body: "<!DOCTYPE html><html><head><link rel='icon' href='data:,'></head><body></body></html>"
            }));
            await page.goto(base + "/capture-test");
            const result = await page.evaluate(async () => {
                window.cspViolations = [];
                document.addEventListener("securitypolicyviolation", event => window.cspViolations.push(event.violatedDirective));
                const { loadDocumentOpenCV } = await import("/shared/DocumentOpenCV.js");
                const pending = loadDocumentOpenCV();
                const samePromise = pending === loadDocumentOpenCV();
                const cv = await pending;
                const mats = [];
                const retain = mat => (mats.push(mat), mat);
                try {
                    const rgba = new ImageData(160, 100);
                    for (let y = 0; y < 100; y++) for (let x = 0; x < 160; x++) {
                        const pixel = (y * 160 + x) * 4;
                        const color = x >= 20 && x < 140 && y >= 20 && y < 80 ? 235 : 20;
                        rgba.data.set([color, color, color, 255], pixel);
                    }
                    const source = retain(cv.matFromImageData(rgba));
                    const gray = retain(new cv.Mat());
                    const edges = retain(new cv.Mat());
                    cv.cvtColor(source, gray, cv.COLOR_RGBA2GRAY);
                    cv.GaussianBlur(gray, gray, new cv.Size(3, 3), 0);
                    cv.Canny(gray, edges, 40, 100);
                    const contours = retain(new cv.MatVector());
                    const hierarchy = retain(new cv.Mat());
                    cv.findContours(edges, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
                    const count = contours.size();
                    const contour = retain(contours.get(0));
                    const approx = retain(new cv.Mat());
                    cv.approxPolyDP(contour, approx, 0.02 * cv.arcLength(contour, true), true);
                    const points = approx.rows;
                    const from = retain(cv.matFromArray(4, 1, cv.CV_32FC2, [20,20,139,20,139,79,20,79]));
                    const to = retain(cv.matFromArray(4, 1, cv.CV_32FC2, [0,0,119,0,119,59,0,59]));
                    const transform = retain(cv.getPerspectiveTransform(from, to));
                    const crop = retain(new cv.Mat());
                    cv.warpPerspective(source, crop, transform, new cv.Size(120, 60));
                    const center = crop.ucharPtr(30,60)[0];
                    return { samePromise, count, points, width: crop.cols, height: crop.rows, center, cspViolations: window.cspViolations };
                } finally {
                    [...mats].reverse().forEach(mat => mat.delete());
                }
            });
            assert.deepEqual(result, { samePromise: true, count: 1, points: 4, width: 120, height: 60, center: 235, cspViolations: [] });
            assert.deepEqual(failures, []);
            assert.equal(requests.filter(url => url.endsWith(asset)).length, 1);
            assert.ok(requests.every(url => url.startsWith(base + "/")), "OpenCV must use same origin exclusively");
            await page.close();
            console.log("OpenCV y CSP válidos:", entry);
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    }
} finally {
    if (originalRegion === undefined) delete process.env.AWS_REKOGNITION_LIVENESS_REGION;
    else process.env.AWS_REKOGNITION_LIVENESS_REGION = originalRegion;
    await browser.close();
}