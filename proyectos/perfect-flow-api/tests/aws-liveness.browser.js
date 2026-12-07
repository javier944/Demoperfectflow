/** Chromium local: flujo de captura, estados del servidor y carga de la entrada oficial sin datos/servicios reales. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { securityHeaders, allowWithdrawalCapture, allowDocumentOcrAssets } from "../src/middlewares/http.middleware.js";
import { installSyntheticDocumentStill } from "./helpers/documentStillCamera.js";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PF_PLAYWRIGHT_MODULE || "playwright");
const root = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
const portal = "1e2f4321-1234-1234-1234-abcdef012345";
const attempt = "2e2f4321-1234-1234-1234-abcdef012345";
const provider = "3e2f4321-1234-1234-1234-abcdef012345";
const pending = { required: true, ready: false, pending: ["identity"] };
const policy = { sessionId: attempt, providerMode: "aws_verificamex_hybrid", status: "open", verified: false,
    awsLiveness: { pendingStart: true, region: "us-east-1" } };
const approved = { ...policy, status: "verified", verified: true };
const resultDirectory = process.env.PF_TEST_RESULTS_DIRECTORY;
const previousRegion = process.env.AWS_REKOGNITION_LIVENESS_REGION;
process.env.AWS_REKOGNITION_LIVENESS_REGION = "us-east-1";
let sourceRoot = "public", simulatedDetector = true, completed = false, requests = [];
const authorization = () => ({
    awsLiveness: {
        sessionId: provider, region: "us-east-1", expiresAt: new Date(Date.now() + 170_000).toISOString()
    },
    credentials: {
        accessKeyId: "fixture-access", secretAccessKey: "fixture-secret", sessionToken: "fixture-token",
        expiration: new Date(Date.now() + 900_000).toISOString()
    }
});
const fixtureDetector = `
globalThis.PerfectFlowLivenessCapture = { mount(host, options) {
    const result = document.createElement("button");
    result.textContent = "Terminar captura ficticia";
    result.type = "button";
    result.onclick = () => options.onAnalysisComplete();
    host.append(result);
    return () => host.replaceChildren();
}};
`;
const typeOf = file => ({ ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".gz": "application/gzip", ".wasm": "application/wasm",
    ".html": "text/html" }[path.extname(file)] || "application/octet-stream");
const server = http.createServer(async (req, res) => {
    securityHeaders(req, res, () => {});
    const url = new URL(req.url, "http://local").pathname;
    if (url.startsWith("/withdrawal-api/")) {
        let body;
        if (req.method === "POST") {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const bytes = Buffer.concat(chunks);
            body = bytes.length ? JSON.parse(bytes) : undefined;
        }
        requests.push({ url, method: req.method, body });
        res.setHeader("Content-Type", "application/json");
        const send = data => res.end(JSON.stringify({ success: true, data }));
        if (url.endsWith("/state")) return res.end(JSON.stringify({
            success: true, scenario: "pld_required", data: pending, clabe: "012345678901234567", customerName: "TITULAR DE PRUEBA"
        }));
        if (url.endsWith("/close")) return send({});
        if (url.endsWith("/expedient")) return send(completed ? { withdrawalPld: { required: true, ready: true, pending: [] }, identity: approved } :
            { withdrawalPld: pending, identitySession: policy });
        if (url.endsWith("/aws-credentials")) return send(authorization());
        if (url.endsWith("/aws-complete")) { completed = true; return send(approved); }
        if (url.endsWith("/session/" + attempt)) return send({ ...policy, awsLiveness: authorization().awsLiveness });
        res.writeHead(404);
        return res.end(JSON.stringify({ success: false }));
    }
    if (url === "/withdrawal-liveness-assets/index.js" && simulatedDetector) {
        res.setHeader("Content-Type", "text/javascript");
        return res.end(fixtureDetector);
    }
    let file;
    if (url === "/withdrawal/" + portal) {
        allowWithdrawalCapture(req, res, () => {});
        file = path.join(root, sourceRoot, "withdrawal/index.html");
    } else if (url.startsWith("/withdrawal-assets/")) {
        file = path.join(root, sourceRoot, "withdrawal", url.split("/").at(-1));
    } else if (url.startsWith("/withdrawal-liveness-assets/")) {
        file = path.join(root, "public-build/withdrawal-liveness", url.split("/").at(-1));
    } else if (url === "/shared/opencv-5.0.0.js") {
        file = path.join(root, "public-build/shared/opencv-5.0.0.js");
    } else if (url.startsWith("/shared/ocr/")) {
        allowDocumentOcrAssets(req, res, () => {});
        file = path.join(root, "public-build", url.slice(1));
    } else if (url.startsWith("/portal-assets/") || url.startsWith("/shared/")) {
        file = path.join(root, "public/shared", url.replace(/^\/(portal-assets|shared)\//, ""));
    }
    if (!file || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    res.setHeader("Content-Type", typeOf(file));
    res.end(fs.readFileSync(file));
}).listen(0, "127.0.0.1");
await new Promise(resolve => server.once("listening", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const browser = await chromium.launch({ headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--disable-background-networking", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
const results = [];
const createPage = async width => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: "block" });
    // Las rutas HTTPS/WSS externas se bloquean; ninguna foto, video o credencial sale del navegador de prueba.
    await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    if (typeof page.routeWebSocket === "function") await page.routeWebSocket(/.*/, socket => socket.close());
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(installSyntheticDocumentStill);
    await page.addInitScript(() => {
        window.policyViolations = [];
        window.documentCameraTracks = [];
        window.documentCameraConstraints = [];
        const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async constraints => {
            window.documentCameraConstraints.push(constraints);
            if (window.denyDocumentCamera) throw new DOMException("Denegado en fixture", "NotAllowedError");
            const stream = await getUserMedia(constraints);
            window.documentCameraTracks.push(...stream.getTracks());
            return stream;
        };
        document.addEventListener("securitypolicyviolation", event => {
            window.policyViolations.push({ directive: event.violatedDirective, blocked: event.blockedURI });
        });
    });
    await page.goto(origin + "/withdrawal/" + portal);
    await page.getByRole("heading", { name: "Prepara tu INE" }).waitFor();
    return { context, page, errors };
};
const isResponsive = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const shutter = async page => {
    await page.getByRole("button", { name: "Abrir cámara" }).click();
    await page.locator("#content button:enabled").filter({ hasText: "Tomar foto" }).waitFor();
    assert.equal(await page.locator(".document-capture__video").count(), 1);
    assert.equal(await page.locator(".document-capture__frame, .document-capture__corner, .document-frame-editor").count(), 0);
    assert.equal(await isResponsive(page), true);
};
const assertCameraReleased = async page => {
    assert.equal(await page.evaluate(() => window.documentCameraTracks.every(track => track.readyState === "ended")), true);
};
const capturePhoto = async (page, side = "front") => {
    const beforePhotos = await page.evaluate(() => window.fixtureNativePhotos || 0);
    await page.getByRole("button", { name: "Tomar foto" }).click();
    const accept = page.getByRole("button", { name: "Continuar con esta foto" });
    await accept.waitFor();
    const shots = await page.evaluate(() => window.fixtureNativePhotos || 0) - beforePhotos;
    assert.ok(shots >= 2 && shots <= 3, `Capturas nativas de rafaga: ${shots}`);
    if (side === "back") {
        assert.equal(await accept.isDisabled(), true);
        await page.locator(".document-capture__manual-check input").check();
    }
    assert.equal(await accept.isEnabled(), true);
    await assertCameraReleased(page);
    assert.equal(await page.locator("video").count(), 0);
    assert.equal(await page.locator(".document-capture__preview-image:visible").count(), 1);
    assert.equal(await page.getByRole("button", { name: "Ajustar encuadre" }).count(), 0);
};
const prepareDocuments = async (page, screenshotName) => {
    const button = page.getByRole("button", { name: "Continuar a prueba de vida" });
    assert.equal(await button.isDisabled(), true);
    assert.equal(await page.locator("#content input[type=file]").count(), 1);
    await shutter(page);
    assert.equal(await page.evaluate(() => window.documentCameraConstraints[0].video.facingMode.ideal), "environment");
    assert.equal(await page.evaluate(() => window.documentCameraConstraints[0].audio), false);
    if (screenshotName) await captureScreenshot(page, screenshotName + "-camera.png");
    await capturePhoto(page);
    if (screenshotName) await captureScreenshot(page, screenshotName + "-preview.png");
    // Repetir no conserva la foto rechazada ni abre otra cámara hasta que el titular lo solicite.
    await page.getByRole("button", { name: "Repetir foto" }).click();
    assert.equal(await button.isDisabled(), true);
    await page.locator("#content button:enabled").filter({ hasText: "Tomar foto" }).waitFor();
    await capturePhoto(page);
    await page.getByRole("button", { name: "Continuar con esta foto" }).click();
    assert.equal(await button.isDisabled(), true);
    await shutter(page);
    await capturePhoto(page, "back");
    await page.getByRole("button", { name: "Continuar con esta foto" }).click();
    await page.getByRole("heading", { name: "Documentos preparados" }).waitFor();
    assert.equal(await button.isDisabled(), false);
    assert.equal(await page.locator(".document-capture__preview-image").count(), 2);
    await assertCameraReleased(page);
    assert.equal(await isResponsive(page), true);
    return button;
};
const captureScreenshot = async (page, name) => {
    if (!resultDirectory) return;
    fs.mkdirSync(resultDirectory, { recursive: true });
    await page.screenshot({ path: path.join(resultDirectory, name), fullPage: true });
};
try {
    for (sourceRoot of ["public", "public-build"]) {
        for (const width of [320, 1280]) {
            completed = false; requests = []; simulatedDetector = true;
            const { context, page, errors } = await createPage(width);
            try {
                assert.equal(await isResponsive(page), true);
                assert.match(await page.locator("#content").innerText(), /Virginia \(Estados Unidos\).*no el video completo/s);
                assert.match(await page.locator("#content").innerText(), /fotosensibilidad/);
                const start = await prepareDocuments(page, sourceRoot + "-aws-ine-" + width);
                assert.equal(requests.filter(item => item.method === "POST" && /\/aws-(credentials|complete)$/.test(item.url)).length, 0);
                await captureScreenshot(page, sourceRoot + "-aws-ine-" + width + ".png");
                await start.click();
                await page.getByRole("button", { name: "Terminar captura ficticia" }).waitFor();
                assert.equal(await isResponsive(page), true);
                assert.equal(await page.locator("iframe").count(), 0);
                assert.equal(requests.filter(item => item.method === "POST" && /\/aws-(credentials|complete)$/.test(item.url)).length, 1);
                await page.getByRole("button", { name: "Terminar captura ficticia" }).click();
                await page.getByRole("button", { name: "Continuar retiro" }).waitFor();
                const posts = requests.filter(item => item.method === "POST" && /\/aws-(credentials|complete)$/.test(item.url));
                assert.deepEqual(posts[0].body, {});
                assert.deepEqual(Object.keys(posts[1].body).sort(), ["backImage", "backOriginalImage", "frontImage", "frontOriginalImage"]);
                for (const side of ["frontImage", "backImage"]) {
                    const image = posts[1].body[side];
                    assert.equal(image.mimeType, "image/jpeg");
                    const bytes = Buffer.from(image.base64, "base64");
                    assert.deepEqual([...bytes.subarray(0, 3)], [255, 216, 255]);
                    assert.ok(bytes.length > 0 && bytes.length <= 2 * 1024 * 1024);
                }
                const sharpPhotoHashes = await page.evaluate(() => window.fixtureSharpPhotoHashes || []);
                for (const side of ["front", "back"]) {
                    const original = posts[1].body[side + "OriginalImage"];
                    assert.equal(original.mimeType, "image/jpeg");
                    assert.notEqual(original.base64, posts[1].body[side + "Image"].base64);
                    assert.ok(Buffer.from(original.base64, "base64").length <= 2 * 1024 * 1024);
                    assert.ok(sharpPhotoHashes.includes(createHash("sha256").update(Buffer.from(original.base64, "base64")).digest("hex")), "La evidencia corresponde a una de las fotos nitidas");
                }
                assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
                assert.deepEqual(await page.evaluate(() => window.policyViolations), []);
                assert.deepEqual(errors, []);
                results.push({ sourceRoot, width, scenario: "documentos, captura ficticia, resultado servidor", ok: true });
            } finally { await context.close(); }
        }
    }
    sourceRoot = "public-build"; completed = false; requests = []; simulatedDetector = true;
    {
        const { context, page, errors } = await createPage(390);
        try {
            await page.getByRole("button", { name: "Cancelar captura" }).click();
            await page.getByRole("heading", { name: "Verificación pendiente" }).waitFor();
            assert.ok(!requests.some(item => item.method === "POST" && /\/aws-(credentials|complete)$/.test(item.url)));
            assert.equal(await page.locator("input[type=file]").count(), 0);
            assert.deepEqual(errors, []);
            results.push({ scenario: "cancelación previa sin solicitud", ok: true });
        } finally { await context.close(); }
    }
    completed = false; requests = []; simulatedDetector = true;
    {
        const { context, page, errors } = await createPage(390);
        try {
            await (await prepareDocuments(page)).click();
            await page.getByRole("button", { name: "Terminar captura ficticia" }).waitFor();
            await page.getByRole("button", { name: "Cancelar captura" }).click();
            await page.getByRole("heading", { name: "Verificación pendiente" }).waitFor();
            await page.getByRole("button", { name: "Consultar estado" }).click();
            assert.equal(requests.filter(item => item.method === "POST" && /\/aws-(credentials|complete)$/.test(item.url)).length, 1);
            assert.deepEqual(errors, []);
            results.push({ scenario: "cancelación durante captura y consulta sin reemisión", ok: true });
        } finally { await context.close(); }
    }
    // Denegación y cancelación documental no generan ninguna solicitud comercial.
    completed = false; requests = []; simulatedDetector = true;
    {
        const { context, page, errors } = await createPage(390);
        try {
            await page.evaluate(() => { window.denyDocumentCamera = true; });
            await page.getByRole("button", { name: "Abrir cámara" }).click();
            await page.getByText("No hay permiso de cámara.", { exact: false }).waitFor();
            assert.equal(await page.locator("#content input[type=file]").count(), 1);
            assert.equal(await page.getByRole("button", { name: "Continuar a prueba de vida" }).isDisabled(), true);
            await page.evaluate(() => { window.denyDocumentCamera = false; });
            await shutter(page);
            await page.getByRole("button", { name: "Cerrar cámara" }).click();
            await assertCameraReleased(page);
            assert.equal(await page.locator("#content video").count(), 0);
            await shutter(page);
            // En móvil la cámara ocupa la sesión. Cierra primero la cámara antes de cancelar el flujo integral.
            await page.getByRole("button", { name: "Cerrar cámara" }).click();
            await assertCameraReleased(page);
            await page.getByRole("button", { name: "Cancelar captura" }).click();
            await page.getByRole("heading", { name: "Verificación pendiente" }).waitFor();
            await assertCameraReleased(page);
            assert.ok(!requests.some(item => item.method === "POST" && /\/aws-(credentials|complete)$/.test(item.url)));
            assert.deepEqual(errors, []);
            results.push({ scenario: "permiso denegado, cierre documental y cancelación liberan cámara sin cargo", ok: true });
        } finally { await context.close(); }
    }
    // QA PLD integral 430px: foto insuficiente bloquea sin checkbox ni llamadas a aws-credentials/aws-complete; recaptura legible continúa.
    completed = false; requests = []; simulatedDetector = true;
    {
        const { context, page, errors } = await createPage(430);
        try {
            const startBtn = page.getByRole("button", { name: "Continuar a prueba de vida" });
            assert.equal(await startBtn.isDisabled(), true);
            await page.evaluate(() => { window.fixtureCameraMode = "blurry"; });
            await shutter(page);
            await page.getByRole("button", { name: "Tomar foto" }).click();
            const accept = page.getByRole("button", { name: "Continuar con esta foto" });
            await accept.waitFor();
            assert.equal(await accept.isDisabled(), true);
            assert.equal(await page.locator(".document-capture__manual-check input").count(), 0);
            assert.equal(await startBtn.isDisabled(), true);
            assert.equal(requests.filter(item => item.method === "POST" && /\/aws-(credentials|complete)$/.test(item.url)).length, 0);
            // Recaptura con frente legible (4 señales) y reverso -> habilita continuar sin envíos prematuros.
            await page.evaluate(() => { window.fixtureCameraMode = "good"; });
            await page.getByRole("button", { name: "Repetir foto" }).click();
            await page.locator("#content button:enabled").filter({ hasText: "Tomar foto" }).waitFor();
            await capturePhoto(page, "front");
            await accept.click();
            assert.equal(await startBtn.isDisabled(), true);
            await shutter(page);
            await capturePhoto(page, "back");
            await accept.click();
            await page.getByRole("heading", { name: "Documentos preparados" }).waitFor();
            assert.equal(requests.filter(item => item.method === "POST" && /\/aws-(credentials|complete)$/.test(item.url)).length, 0);
            assert.equal(await startBtn.isDisabled(), false);
            assert.equal(await isResponsive(page), true);
            assert.deepEqual(errors, []);
            results.push({ scenario: "430px PLD integral: bloqueo local ante foto insuficiente (0 AWS) y recaptura legible", ok: true });
        } finally { await context.close(); }
    }
    // Cargar la entrada oficial real bajo la política de seguridad, sin iniciar una sesión AWS.
    completed = false; requests = []; simulatedDetector = false;
    {
        const { context, page, errors } = await createPage(390);
        try {
            await page.addStyleTag({ url: origin + "/withdrawal-liveness-assets/styles.css" });
            await page.addScriptTag({ url: origin + "/withdrawal-liveness-assets/index.js" });
            assert.equal(await page.evaluate(() => typeof window.PerfectFlowLivenessCapture.mount), "function");
            assert.equal(requests.filter(item => item.method === "POST" && /\/aws-(credentials|complete)$/.test(item.url)).length, 0);
            assert.deepEqual(await page.evaluate(() => window.policyViolations), []);
            assert.deepEqual(errors, []);
            await page.evaluate(({ provider }) => {
                const host = document.createElement("div");
                host.id = "official-sdk-probe";
                host.className = "aws-liveness__detector";
                document.querySelector("#content").replaceChildren(host);
                window.probeCleanup = window.PerfectFlowLivenessCapture.mount(host, {
                    sessionId: provider, region: "us-east-1",
                    credentialProvider: async () => { throw new Error("Sin credenciales reales en QA"); },
                    onUserCancel() {}, onError() {}, onAnalysisComplete: async () => {}
                });
            }, { provider });
            await page.locator("#official-sdk-probe .liveness-detector").waitFor();
            assert.equal(await isResponsive(page), true);
            assert.equal(requests.filter(item => item.method === "POST" && /\/aws-(credentials|complete)$/.test(item.url)).length, 0);
            assert.deepEqual(await page.evaluate(() => window.policyViolations), []);
            assert.deepEqual(errors, []);
            await page.evaluate(() => window.probeCleanup());
            results.push({ scenario: "bundle y componente real AWS montan bajo CSP sin iniciar AWS", ok: true });
        } finally { await context.close(); }
    }
    console.log(JSON.stringify({ tests: results.length, results }));
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
    if (previousRegion === undefined) delete process.env.AWS_REKOGNITION_LIVENESS_REGION;
    else process.env.AWS_REKOGNITION_LIVENESS_REGION = previousRegion;
}
