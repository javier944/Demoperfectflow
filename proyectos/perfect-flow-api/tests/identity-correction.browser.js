/** Chromium E2E: corrección post-INE + confirmación/rechazo del RFC NUEVO + responsividad 320/390/430/1280px, sin ImageCapture y permiso denegado. */
import assert from "node:assert/strict";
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
const portal = "2f3e4321-1234-1234-1234-abcdef012345";
const clabe = "721180100045293748";
const oldRfc = "BEIJ900515OLD";
const newRfc = "BEIJ900515NEW";
const satRfc = "BEIJ900515SAT";

let mode = "confirm-new-rfc";
let state, requests, rfcConfirmed, satValidated;

const types = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".png": "image/png", ".webp": "image/webp", ".gz": "application/gzip", ".wasm": "application/wasm" };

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

        if (url.endsWith("/identity-check/state")) {
            return send(state);
        }
        if (url.endsWith("/state")) {
            return res.end(JSON.stringify({
                success: true,
                scenario: "identity_review",
                reviews: [{
                    clabeLast4: clabe.slice(-4),
                    status: "review",
                    reason: "possible_spelling_difference",
                    reviewVerificationId: "000000000000000000000123",
                    canCollectIdentityEvidence: true
                }]
            }));
        }
        if (url.endsWith("/name-review/start")) {
            return res.end(JSON.stringify({
                success: true,
                scenario: "identity_check_required",
                code: "WITHDRAWAL_IDENTITY_REQUIRED",
                clabe: null,
                identityCheck: state,
                message: "Aporta evidencia de tu identificación."
            }));
        }
        if (url.endsWith("/identity-check/document")) {
            assert.equal(body.consent, true);
            assert.ok(["front", "back"].includes(body.side));
            if (body.side === "front") {
                state = {
                    required: true, ready: false, status: "pending", nameReviewOnly: true,
                    correctionStatus: "collecting",
                    completed: ["ine_ocr_front"], pending: ["ine_ocr_back", "ine_nominal", "curp_renapo"],
                    nextStep: "document", livenessStarted: false, processing: false,
                    serviceProgress: [
                        { serviceId: "ine_ocr_front", state: "completed", provider: null },
                        { serviceId: "ine_ocr_back", state: "waiting", provider: null },
                        { serviceId: "ine_nominal", state: "waiting", provider: null },
                        { serviceId: "curp_renapo", state: "waiting", provider: null }
                    ]
                };
                return send(state);
            }
            // Reverso completado -> corrección oficial aplicada -> listo para continuar hacia confirmación de RFC NUEVO.
            state = {
                required: true, ready: true, status: "verified", nameReviewOnly: false,
                profileCorrected: true, correctionStatus: "applied", rfcConfirmationRequired: true,
                clabe,
                completed: ["ine_ocr_front", "ine_ocr_back", "ine_nominal", "curp_renapo"],
                pending: [], nextStep: "ready", livenessStarted: false, processing: false,
                serviceProgress: ["ine_ocr_front", "ine_ocr_back", "ine_nominal", "curp_renapo"]
                    .map(serviceId => ({ serviceId, state: "completed", provider: null }))
            };
            return send(state);
        }
        if (url.endsWith("/select-account")) {
            assert.deepEqual(body, { clabe });
            if (!rfcConfirmed && !satValidated) {
                res.statusCode = 428;
                return res.end(JSON.stringify({
                    success: false,
                    scenario: "identity_required",
                    code: "KYC_IDENTITY_CONFIRMATION_REQUIRED",
                    clabeLast4: clabe.slice(-4),
                    rfc: newRfc,
                    rfcSource: "calculated",
                    message: "Actualizamos tus datos con tu identificación. Confirma si el nuevo RFC calculado te pertenece."
                }));
            }
            return res.end(JSON.stringify({
                success: true,
                scenario: "approved",
                account: { clabe, rfc: satValidated ? satRfc : newRfc }
            }));
        }
        if (url.endsWith("/confirm-identity")) {
            assert.equal(body.rfc, newRfc);
            assert.notEqual(body.rfc, oldRfc);
            assert.equal(body.confirmed, true);
            rfcConfirmed = true;
            return res.end(JSON.stringify({
                success: true,
                scenario: "identity_confirmed",
                code: "RFC_CUSTOMER_CONFIRMED",
                satVerified: false,
                rfcSource: "customer_confirmed_unverified",
                message: "RFC confirmado por el cliente, sin evidencia fiscal externa."
            }));
        }
        if (url.endsWith("/validate-rfc")) {
            assert.equal(body.clabe, clabe);
            if (mode === "sat-deferred") {
                res.statusCode = 503;
                return res.end(JSON.stringify({
                    success: false,
                    code: "RFC_PROVIDER_DEFERRED",
                    scenario: "identity_required",
                    message: "La consulta SAT quedó pendiente para tu próximo retiro."
                }));
            }
            assert.equal(body.rfc, satRfc);
            satValidated = true;
            return res.end(JSON.stringify({
                success: true,
                code: "RFC_SAT_VERIFIED",
                scenario: "identity_confirmed",
                satVerified: true,
                rfcSource: "sat_provider",
                message: "RFC validado ante el SAT."
            }));
        }
        if (url.endsWith("/close")) return send({});
        res.statusCode = 404;
        return res.end(JSON.stringify({ success: false }));
    }

    let file;
    if (url === "/withdrawal/" + portal) {
        allowWithdrawalCapture(req, res, () => {});
        file = path.join(root, "public", "withdrawal/index.html");
    } else if (url.startsWith("/withdrawal-assets/")) {
        file = path.join(root, "public", "withdrawal", url.split("/").at(-1));
    } else if (url === "/shared/opencv-5.0.0.js") {
        file = path.join(root, "public-build/shared/opencv-5.0.0.js");
    } else if (url.startsWith("/shared/ocr/")) {
        allowDocumentOcrAssets(req, res, () => {});
        file = path.join(root, "public-build", url.slice(1));
    } else if (url.startsWith("/portal-assets/") || url.startsWith("/shared/")) {
        file = path.join(root, "public/shared", url.replace(/^\/(portal-assets|shared)\//, ""));
    }
    if (!file || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    res.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream");
    res.end(fs.readFileSync(file));
}).listen(0, "127.0.0.1");

await new Promise(resolve => server.once("listening", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const chromiumPath = process.env.PF_BROWSER_EXECUTABLE || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await chromium.launch({
    headless: true,
    executablePath: fs.existsSync(chromiumPath) ? chromiumPath : undefined,
    args: ["--disable-background-networking", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"]
});

const calls = suffix => requests.filter(item => item.url.endsWith(suffix));
const responsive = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

function resetState(selectedMode) {
    mode = selectedMode;
    requests = [];
    rfcConfirmed = false;
    satValidated = false;
    state = {
        required: true, ready: false, status: "pending", nameReviewOnly: true,
        completed: [], pending: ["ine_ocr_front", "ine_ocr_back", "ine_nominal", "curp_renapo"],
        nextStep: "document", livenessStarted: false, processing: false,
        serviceProgress: ["ine_ocr_front", "ine_ocr_back", "ine_nominal", "curp_renapo"]
            .map(serviceId => ({ serviceId, state: "waiting", provider: null }))
    };
}

async function openPortal({ width, height = 844, isMobile = width <= 640, disableImageCapture = false, denyCamera = false }) {
    const context = await browser.newContext({ viewport: { width, height }, isMobile, serviceWorkers: "block" });
    await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    if (!disableImageCapture && !denyCamera) {
        await page.addInitScript(installSyntheticDocumentStill);
    }
    await page.addInitScript(({ disableImageCapture, denyCamera }) => {
        window.documentCameraTracks = [];
        window.policyViolations = [];
        document.addEventListener("securitypolicyviolation", event => window.policyViolations.push(event.violatedDirective));
        if (disableImageCapture) {
            delete window.ImageCapture;
        }
        if (denyCamera) {
            navigator.mediaDevices.getUserMedia = async () => {
                const err = new Error("Permission denied");
                err.name = "NotAllowedError";
                throw err;
            };
        } else {
            const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
            navigator.mediaDevices.getUserMedia = async constraints => {
                const stream = await orig(constraints);
                window.documentCameraTracks.push(...stream.getTracks());
                return stream;
            };
        }
    }, { disableImageCapture, denyCamera });
    await page.goto(origin + "/withdrawal/" + portal);
    return { context, page, errors };
}

async function captureSide(page, side, { repeat = false, manualConfirm = false } = {}) {
    const submit = page.getByRole("button", { name: side === "front" ? "Comprobar frente" : "Comprobar reverso" });
    await submit.waitFor();
    await page.getByRole("button", { name: "Abrir cámara" }).click();
    await page.locator("#content button:enabled").filter({ hasText: "Tomar foto" }).waitFor();
    assert.equal(await responsive(page), true, "Sin desbordamiento horizontal en cámara");
    assert.equal(await page.locator(".document-capture__frame, .document-capture__corner, .document-frame-editor").count(), 0);
    await page.getByRole("button", { name: "Tomar foto" }).click();
    const accept = page.getByRole("button", { name: "Continuar con esta foto" });
    await accept.waitFor();
    assert.equal(await page.getByRole("button", { name: "Ajustar encuadre" }).count(), 0);
    if (repeat) {
        await page.getByRole("button", { name: "Repetir foto" }).click();
        await page.locator("#content button:enabled").filter({ hasText: "Tomar foto" }).waitFor();
        await page.getByRole("button", { name: "Tomar foto" }).click();
        await accept.waitFor();
    }
    const manualBox = page.locator(".document-capture__manual-check input");
    if (manualConfirm || (await manualBox.count()) > 0) {
        if ((await manualBox.count()) > 0 && !(await manualBox.isChecked())) await manualBox.check();
    }
    await accept.click();
    assert.equal(await page.evaluate(() => window.documentCameraTracks.every(track => track.readyState === "ended")), true);
    await page.locator("#content input[type=checkbox]").check();
    await submit.click();
}

const results = [];
try {
    // 1. Móvil 320px: flujo completo INE -> corrección aplicada -> confirmación de RFC NUEVO -> aprobado SIN repetir OCR.
    resetState("confirm-new-rfc");
    {
        const { context, page, errors } = await openPortal({ width: 320, height: 680 });
        try {
            await page.getByRole("button", { name: "Confirmar identidad para revisión" }).click();
            assert.equal(await page.getByRole("heading", { name: "¿Son tus datos?" }).count(), 0);
            await captureSide(page, "front", { repeat: true });
            await captureSide(page, "back", { manualConfirm: true });

            // Aparece automáticamente el formulario del RFC NUEVO en la misma sesión (nunca el antiguo).
            const rfcInput = page.locator("#calculatedRfc");
            await rfcInput.waitFor();
            assert.equal(await rfcInput.inputValue(), newRfc);
            assert.notEqual(await rfcInput.inputValue(), oldRfc);
            assert.equal(await responsive(page), true);
            await page.locator(".rfc-confirmation input[type=checkbox]").check();
            await page.getByRole("button", { name: "Confirmar RFC y continuar" }).click();
            await page.getByText("La autorización se registró correctamente", { exact: false }).waitFor();

            assert.equal(calls("/identity-check/document").length, 2);
            assert.equal(calls("/confirm-identity").length, 1);
            assert.equal(calls("/select-account").length, 2);
            assert.doesNotMatch(await page.locator("body").innerText(), /\b(?:Amazon|AWS|Verificamex|STP|Textract|Rekognition)\b/i);
            assert.deepEqual(errors, []);
            assert.deepEqual(await page.evaluate(() => window.policyViolations), []);
            results.push({ name: "320px INE -> corrección -> confirmar RFC NUEVO sin repetir OCR", ok: true });
        } finally { await context.close(); }
    }

    // 2. Móvil 390px: INE -> corrección -> rechazar RFC NUEVO ("No es mi RFC") -> validar SAT -> aprobado SIN repetir OCR.
    resetState("reject-new-rfc-sat");
    {
        const { context, page, errors } = await openPortal({ width: 390, height: 844 });
        try {
            await page.getByRole("button", { name: "Confirmar identidad para revisión" }).click();
            await captureSide(page, "front");
            await captureSide(page, "back", { manualConfirm: true });

            await page.locator("#calculatedRfc").waitFor();
            assert.equal(await page.locator("#calculatedRfc").inputValue(), newRfc);
            await page.getByRole("button", { name: "No es mi RFC" }).click();
            const captured = page.locator("#capturedRfc");
            await captured.waitFor();
            await captured.fill(satRfc);
            await page.getByRole("button", { name: "Validar RFC ante el SAT" }).click();
            await page.getByText("La autorización se registró correctamente", { exact: false }).waitFor();

            assert.equal(calls("/identity-check/document").length, 2);
            assert.equal(calls("/validate-rfc").length, 1);
            assert.equal(calls("/confirm-identity").length, 0);
            assert.equal(await responsive(page), true);
            assert.doesNotMatch(await page.locator("body").innerText(), /\b(?:Amazon|AWS|Verificamex|STP|Textract|Rekognition)\b/i);
            assert.deepEqual(errors, []);
            results.push({ name: "390px INE -> corrección -> No es mi RFC -> SAT validado sin repetir OCR", ok: true });
        } finally { await context.close(); }
    }

    // 3. Móvil 430px: INE -> corrección -> rechazar RFC NUEVO -> SAT falla (503) -> estado fiscal diferido sin repetir OCR.
    resetState("sat-deferred");
    {
        const { context, page, errors } = await openPortal({ width: 430, height: 932 });
        try {
            await page.getByRole("button", { name: "Confirmar identidad para revisión" }).click();
            await captureSide(page, "front");
            await captureSide(page, "back", { manualConfirm: true });
            await page.locator("#calculatedRfc").waitFor();
            await page.getByRole("button", { name: "No es mi RFC" }).click();
            await page.locator("#capturedRfc").fill(satRfc);
            await page.getByRole("button", { name: "Validar RFC ante el SAT" }).click();
            await page.getByText("La consulta SAT quedó pendiente", { exact: false }).waitFor();
            assert.equal(calls("/identity-check/document").length, 2);
            assert.equal(await responsive(page), true);
            assert.deepEqual(errors, []);
            results.push({ name: "430px INE -> corrección -> SAT diferido sin repetir OCR", ok: true });
        } finally { await context.close(); }
    }

    // 4. Escritorio 1280px sin ImageCapture (respaldo por video) + cancelar captura limpia pistas de cámara.
    resetState("confirm-new-rfc");
    {
        const { context, page, errors } = await openPortal({ width: 1280, height: 800, isMobile: false, disableImageCapture: true });
        try {
            await page.getByRole("button", { name: "Confirmar identidad para revisión" }).click();
            await page.getByRole("button", { name: "Abrir cámara" }).click();
            await page.locator("#content button:enabled").filter({ hasText: "Tomar foto" }).waitFor();
            assert.equal(await responsive(page), true);
            assert.equal(await page.evaluate(() => typeof window.ImageCapture), "undefined");
            await page.getByRole("button", { name: "Tomar foto" }).click();
            await page.getByRole("button", { name: "Repetir foto" }).waitFor();
            assert.equal(await page.evaluate(() => window.documentCameraTracks.every(track => track.readyState === "ended")), true);
            await page.getByRole("button", { name: "Cancelar captura" }).click();
            await page.locator("#content").getByRole("heading", { name: "Verificación pendiente" }).waitFor();
            assert.equal(calls("/identity-check/document").length, 0);
            assert.deepEqual(errors, []);
            results.push({ name: "1280px sin ImageCapture (respaldo video) + cancelar captura libera cámara", ok: true });
        } finally { await context.close(); }
    }

    // 5. Móvil 390px: permiso de cámara denegado informa mensaje claro sin bloquear ni fallar.
    resetState("confirm-new-rfc");
    {
        const { context, page, errors } = await openPortal({ width: 390, height: 844, denyCamera: true });
        try {
            await page.getByRole("button", { name: "Confirmar identidad para revisión" }).click();
            await page.getByRole("button", { name: "Abrir cámara" }).click();
            await page.getByText(/No hay permiso de cámara/i).waitFor();
            assert.equal(await responsive(page), true);
            assert.equal(calls("/identity-check/document").length, 0);
            assert.deepEqual(errors, []);
            results.push({ name: "390px permiso de cámara denegado muestra mensaje claro", ok: true });
        } finally { await context.close(); }
    }

    console.log(JSON.stringify({ scenarios: results.length, results }, null, 2));
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}
