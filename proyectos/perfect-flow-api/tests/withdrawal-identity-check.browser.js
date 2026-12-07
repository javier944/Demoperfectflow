/** Chromium local: comprobaciones de identidad del retiro, cámara ficticia y proveedor simulado. */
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
const provider = "3e2f4321-1234-1234-1234-abcdef012345";
const clabe = "012345678901234567";
const previousRegion = process.env.AWS_REKOGNITION_LIVENESS_REGION;
process.env.AWS_REKOGNITION_LIVENESS_REGION = "us-east-1";
let sourceRoot = "public";
let state, requests, mode, resultPolls, repeatReady;

const pending = (services, nextStep) => ({
    required: true, ready: false, status: "pending", pending: services, completed: [], nextStep, livenessStarted: false
});
const complete = completed => ({ required: true, ready: true, status: "verified", pending: [], completed, nextStep: "ready", livenessStarted: false });
const requirement = () => ({ success: true, scenario: "identity_check_required", code: "WITHDRAWAL_IDENTITY_REQUIRED", clabe,
    customerName: "TITULAR DE PRUEBA", identityCheck: state, message: "Completa la comprobación de identidad." });
const authorization = () => ({
    awsLiveness: { sessionId: provider, region: "us-east-1", expiresAt: new Date(Date.now() + 170_000).toISOString() },
    credentials: { accessKeyId: "fixture-access", secretAccessKey: "fixture-secret", sessionToken: "fixture-token",
        expiration: new Date(Date.now() + 900_000).toISOString() }
});
const detectorFixture = `
globalThis.PerfectFlowLivenessCapture = { mount(host, options) {
    window.fixtureMounts = (window.fixtureMounts || 0) + 1;
    const button = document.createElement("button");
    button.textContent = "Terminar captura ficticia";
    button.onclick = () => options.onAnalysisComplete();
    host.append(button);
    return () => { window.fixtureUnmounts = (window.fixtureUnmounts || 0) + 1; host.replaceChildren(); };
}};
`;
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
        if (url.endsWith("/name-review/start")) {
            assert.equal(mode, "name-review");
            assert.deepEqual(body, {verificationId:"000000000000000000000123"});
            return res.end(JSON.stringify({...requirement(), success:false, clabe:null, identityCheck:state}));
        }
        if (url.endsWith("/identity-check/state")) {
            if (mode === "loading-review") await new Promise(resolve => setTimeout(resolve, 1000));
            if (mode === "processing-terminal" && calls("/identity-check/state").length >= 2) {
                state = { ...state, status: "review", nextStep: "review", processing: false, reviewReason: "NAME_REVIEW",
                    serviceProgress: [
                        { serviceId: "ine_ocr_front", state: "received", provider: "aws" },
                        { serviceId: "ine_ocr_back", state: "waiting", provider: null }
                    ] };
            }
            if (mode === "changed") {
                res.statusCode = 409;
                return res.end(JSON.stringify({ success: false, code: "WITHDRAWAL_IDENTITY_ACCOUNT_CHANGED", message: "Selecciona nuevamente la cuenta." }));
            }
            return send(state);
        }
        if (url.endsWith("/identity-check/document")) {
            assert.deepEqual(Object.keys(body).sort(), ["consent", "image", "originalImage", "side"]);
            assert.equal(body.consent, true);
            assert.ok(["front", "back"].includes(body.side));
            assert.equal(body.image.mimeType, "image/jpeg");
            assert.ok(body.image.base64.length > 0 && body.image.base64.length < 3_000_000);
            assert.equal(body.originalImage.mimeType, "image/jpeg");
            assert.notEqual(body.originalImage.base64, body.image.base64);
            assert.ok(Buffer.from(body.originalImage.base64, "base64").length <= 2 * 1024 * 1024);
            const service = body.side === "front" ? "ine_ocr_front" : "ine_ocr_back";
            if (mode === "name-review") {
                const completed = [...state.completed, service];
                const remaining = state.pending.filter(item => item !== service);
                state = {...state, status:remaining.length ? "pending" : "review", nextStep:remaining.length ? "document" : "review",
                    completed, pending:remaining, ready:false, nameReviewOnly:true,
                    reviewReason:remaining.length ? null : "NAME_REVIEW_EVIDENCE_READY",
                    serviceProgress:completed.map(serviceId => ({ serviceId, state:"completed", provider:"aws" })) };
                return send(state);
            }
            if (mode === "loading-review") {
                await new Promise(resolve => setTimeout(resolve, 1400));
                state = { ...state, status: "review", nextStep: "review", processing: false, reviewReason: "NAME_REVIEW",
                    documentReadings: {status: "read_not_confirmed", front: {nombres:"ANA MARIA", apellidoPaterno:"LOPEZ", apellidoMaterno:"PEREZ", fechaNacimiento:"1990-01-15", vigencia:null, curp:"•••• ZN09"}},
                    serviceProgress: [
                        { serviceId: "ine_ocr_front", state: "received", provider: "aws" },
                        { serviceId: "ine_ocr_back", state: "waiting", provider: null }
                    ] };
                return send(state);
            }
            if (mode === "sides-mismatch" && body.side === "back") {
                state = { ...state, status: "review", nextStep: "review", reviewReason: "DOCUMENT_SIDES_REVIEW", processing: false };
                return send(state);
            }
            if (mode === "review") {
                state = { ...state, status: "review", nextStep: "review" };
                return send(state);
            }
            if (mode === "unknown") {
                state = { ...state, status: "unavailable", nextStep: "processing" };
                res.statusCode = 503; return res.end(JSON.stringify({ success: false, message: "Resultado incierto" }));
            }
            const completed = [...state.completed, service];
            const remaining = state.pending.filter(id => id !== service);
            if (!remaining.length) state = complete(completed);
            else state = { ...state, completed, pending: remaining,
                nextStep: remaining.includes("ine_ocr_back") ? "document" : "liveness" };
            return send(state);
        }
        if (url.endsWith("/identity-check/liveness/start")) {
            assert.deepEqual(body, { consent: true });
            state = { ...state, livenessStarted: true, nextStep: "processing" };
            return send({ ...state, ...authorization() });
        }
        if (url.endsWith("/identity-check/liveness/result")) {
            assert.deepEqual(body, {});
            if (mode === "cancel") {
                state = { ...state, status: "review", nextStep: "review" };
                return send(state);
            }
            if (resultPolls++ === 0) return send(state);
            state = complete([...state.completed, ...state.pending]);
            return send(state);
        }
        if (url.endsWith("/select-account")) {
            assert.deepEqual(body, { clabe });
            if (repeatReady) return res.end(JSON.stringify(requirement()));
            return res.end(JSON.stringify({ success: true, scenario: "approved", account: { clabe } }));
        }
        if (url.endsWith("/state")) {
            if (mode === "fiscal-rejected") {
                return res.end(JSON.stringify({ success: true, scenario: "identity_review", reviews: [{
                    clabeLast4: "4567", status: "rejected", reason: "BANK_RFC_KYC_MISMATCH"
                }] }));
            }
            if (mode === "balanced-name-review") {
                return res.end(JSON.stringify({ success: true, scenario: "identity_review", reviews: [{
                    clabeLast4: "4567", status: "review", reason: "possible_spelling_difference"
                }] }));
            }
            if (mode === "name-review" && calls("/name-review/start").length === 0) {
                return res.end(JSON.stringify({success:true,scenario:"identity_review",reviews:[{
                    clabeLast4:"4567",status:"review",reason:"possible_spelling_difference",reviewVerificationId:"000000000000000000000123",canCollectIdentityEvidence:true
                }]}));
            }
            if (mode === "changed" && calls("/identity-check/state").length > 0) {
                return res.end(JSON.stringify({ success: true, scenario: "select_account", accounts: [],
                    pendingVerifications: [], message: "Selecciona una cuenta vigente." }));
            }
            return res.end(JSON.stringify(requirement()));
        }
        if (url.endsWith("/close")) return send({});
        res.statusCode = 404; return res.end(JSON.stringify({ success: false }));
    }
    if (url === "/withdrawal-liveness-assets/index.js") {
        res.setHeader("Content-Type", "text/javascript");
        return res.end(detectorFixture);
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
    res.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream");
    res.end(fs.readFileSync(file));
}).listen(0, "127.0.0.1");
await new Promise(resolve => server.once("listening", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--disable-background-networking", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
const results = [];
function reset(initial, selectedMode = "normal", repeated = false) {
    state = structuredClone(initial); requests = []; mode = selectedMode; resultPolls = 0; repeatReady = repeated;
}
const calls = suffix => requests.filter(item => item.url.endsWith(suffix));
async function createPage(width) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: "block" });
    await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(installSyntheticDocumentStill);
    await page.addInitScript(() => {
        window.documentCameraTracks = [];
        window.fixtureMounts = 0;
        window.fixtureUnmounts = 0;
        window.policyViolations = [];
        const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async constraints => {
            const stream = await getUserMedia(constraints);
            window.documentCameraTracks.push(...stream.getTracks());
            return stream;
        };
        document.addEventListener("securitypolicyviolation", event => window.policyViolations.push(event.violatedDirective));
    });
    await page.goto(origin + "/withdrawal/" + portal);
    return { context, page, errors };
}
const responsive = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
async function take(page, side, repeat = false) {
    const submit = page.getByRole("button", { name: side === "front" ? "Comprobar frente" : "Comprobar reverso" });
    await submit.waitFor();
    const callsBefore = calls("/identity-check/document").length;
    assert.equal(await submit.isDisabled(), true);
    assert.equal(await page.locator("input[type=file]").count(), 1);
    await page.getByRole("button", { name: "Abrir cámara" }).click();
    await page.locator("#content button:enabled").filter({ hasText: "Tomar foto" }).waitFor();
    assert.equal(await responsive(page), true);
    assert.equal(await page.locator(".document-capture__frame, .document-capture__corner, .document-frame-editor").count(), 0);
    const beforePhotos = await page.evaluate(() => window.fixtureNativePhotos || 0);
    await page.getByRole("button", { name: "Tomar foto" }).click();
    const accept = page.getByRole("button", { name: "Continuar con esta foto" });
    await accept.waitFor();
    const shots = await page.evaluate(() => window.fixtureNativePhotos || 0) - beforePhotos;
    assert.ok(shots >= 2 && shots <= 3, `Capturas nativas de rafaga: ${shots}`);
    if (side === "back") {
        // La tarjeta sintética genérica no contiene MRZ; requiere revisión visual.
        assert.equal(await accept.isDisabled(), true);
        await page.locator(".document-capture__manual-check input").check();
    }
    assert.equal(await accept.isEnabled(), true, JSON.stringify({ state: await page.locator(".document-capture__result").allTextContents(), diagnostics: await page.evaluate(() => ({ violations: window.policyViolations, photos: window.fixtureNativePhotos, cv: Boolean(window.cv), images: [...document.querySelectorAll(".document-capture__preview-image")].map(x => [x.naturalWidth, x.naturalHeight]) })) }));
    assert.equal(await page.getByRole("button", { name: "Ajustar encuadre" }).count(), 0);
    assert.equal(calls("/identity-check/document").length, callsBefore);
    if (repeat) {
        await page.getByRole("button", { name: "Repetir foto" }).click();
        await page.locator("#content button:enabled").filter({ hasText: "Tomar foto" }).waitFor();
        assert.equal(await page.locator(".document-capture__frame, .document-capture__corner, .document-frame-editor").count(), 0);
        await page.getByRole("button", { name: "Tomar foto" }).click();
        await accept.waitFor();
        assert.equal(await accept.isEnabled(), true);
        assert.equal(await page.getByRole("button", { name: "Ajustar encuadre" }).count(), 0);
        assert.equal(calls("/identity-check/document").length, callsBefore);
    }
    await accept.click();
    assert.equal(await page.evaluate(() => window.documentCameraTracks.every(track => track.readyState === "ended")), true);
    assert.equal(await submit.isDisabled(), true);
    await page.locator("#content input[type=checkbox]").check();
    assert.equal(await submit.isDisabled(), false);
    await submit.click();
}
async function ready(page) {
    await page.getByText("La autorización se registró correctamente", { exact: false }).waitFor();
    assert.equal(calls("/select-account").length, 1);
    const sharp = await page.evaluate(() => window.fixtureSharpPhotoHashes || []);
    for (const item of calls("/identity-check/document")) {
        const digest = createHash("sha256").update(Buffer.from(item.body.originalImage.base64, "base64")).digest("hex");
        assert.ok(sharp.includes(digest), "La evidencia original corresponde a la captura nitida elegida");
    }
    assert.equal(await responsive(page), true);
}
async function scenario(name, width, handler) {
    const { context, page, errors } = await createPage(width);
    try {
        await handler(page);
        assert.doesNotMatch(await page.locator("body").innerText(), /\b(?:Amazon|AWS|Verificamex|STP|Textract|Rekognition)\b|amazonaws\.com|verificamex\.com|validacionidentidad\.com/i);
        assert.deepEqual(errors, []);
        assert.deepEqual(await page.evaluate(() => window.policyViolations), []);
        results.push({ name, ok: true });
    } finally { await context.close(); }
}
try {
    reset(pending(["ine_ocr_front"], "document"));
    await scenario("OCR frontal, consentimiento, móvil 320px y misma cuenta", 320, async page => {
        await take(page, "front");
        await ready(page);
        assert.deepEqual(calls("/identity-check/document").map(item => item.body.side), ["front"]);
        assert.equal(calls("/identity-check/liveness/start").length, 0);
    });

    reset(pending(["ine_ocr_front"], "document"));
    await scenario("camara libre, repetir foto, evidencia original y un solo envio", 320, async page => {
        await take(page, "front", true);
        await ready(page);
        assert.equal(calls("/identity-check/document").length, 1);
    });

    sourceRoot = "public-build";
    reset(pending(["ine_ocr_front", "ine_ocr_back", "face_liveness", "face_comparison"], "document"));
    await scenario("flujo compilado, dos lados y captura en vivo en la misma sesión", 390, async page => {
        await take(page, "front");
        await take(page, "back");
        const button = page.getByRole("button", { name: "Iniciar prueba de vida" });
        await button.waitFor();
        assert.equal(await button.isDisabled(), true);
        assert.equal(await page.locator("input[type=file]").count(), 0);
        assert.equal(calls("/identity-check/liveness/start").length, 0);
        await page.locator("#content input[type=checkbox]").check();
        await button.click();
        await page.getByRole("button", { name: "Terminar captura ficticia" }).click();
        await ready(page);
        assert.deepEqual(calls("/identity-check/document").map(item => item.body.side), ["front", "back"]);
        assert.equal(calls("/identity-check/liveness/start").length, 1);
        assert.equal(calls("/identity-check/liveness/result").length, 2);
        assert.equal(await page.evaluate(() => window.fixtureMounts), 1);
        assert.equal(await page.evaluate(() => window.fixtureUnmounts), 1);
    });

    reset(pending(["ine_ocr_front", "ine_ocr_back", "face_liveness"], "document"), "sides-mismatch");
    await scenario("inconsistencia entre frente y reverso no autoriza ni cobra otro paso", 390, async page => {
        await take(page, "front");
        await take(page, "back");
        await page.getByText("Los datos leídos en el frente y reverso no coinciden.", { exact: false }).waitFor();
        assert.equal(calls("/identity-check/document").length, 2);
        assert.equal(calls("/select-account").length, 0);
        assert.equal(calls("/identity-check/liveness/start").length, 0);
    });

    reset(pending(["ine_ocr_front", "face_liveness"], "document"), "review");
    await scenario("discrepancia bloquea selección y no abre biometría", 390, async page => {
        await take(page, "front");
        await page.locator("#content").getByRole("heading", { name: "Tu identidad requiere revisión" }).waitFor();
        assert.equal(calls("/select-account").length, 0);
        assert.equal(calls("/identity-check/liveness/start").length, 0);
    });
    reset(pending(["ine_ocr_front"], "document"), "unknown");
    await scenario("envío incierto consulta estado, no reenvía", 390, async page => {
        await take(page, "front");
        await page.locator("#content").getByRole("heading", { name: "Resultado documental pendiente" }).waitFor();
        await page.getByRole("button", { name: "Consultar estado" }).click();
        await page.locator("#content").getByRole("heading", { name: "No pudimos confirmar la identidad" }).waitFor();
        assert.equal(calls("/identity-check/document").length, 1);
        assert.equal(calls("/select-account").length, 0);
    });
    reset(pending(["face_liveness"], "liveness"), "cancel");
    await scenario("cancelar captura en vivo consulta la misma sesión", 390, async page => {
        const button = page.getByRole("button", { name: "Iniciar prueba de vida" });
        await button.waitFor();
        await page.locator("#content input[type=checkbox]").check();
        await button.click();
        await page.getByRole("button", { name: "Terminar captura ficticia" }).waitFor();
        await page.getByRole("button", { name: "Cancelar captura" }).click();
        await page.locator("#content").getByRole("heading", { name: "Captura interrumpida" }).waitFor();
        await page.getByRole("button", { name: "Consultar estado" }).click();
        await page.locator("#content").getByRole("heading", { name: "Tu identidad requiere revisión" }).waitFor();
        assert.equal(calls("/identity-check/liveness/start").length, 1);
        assert.equal(calls("/select-account").length, 0);
    });
    reset({ ...complete([]), status: "not_required", required: false });
    await scenario("control desactivado continúa sin consumo", 390, async page => {
        await ready(page);
        assert.equal(requests.filter(item => item.url.includes("/identity-check/") && item.method === "POST").length, 0);
    });
    reset(pending(["ine_ocr_front"], "document"), "changed");
    await scenario("cuenta modificada vuelve a la sesión principal sin capturar", 390, async page => {
        await page.locator("#content").getByRole("heading", { name: "Consulta tu retiro" }).waitFor();
        await page.getByRole("button", { name: "Consultar retiro" }).click();
        await page.getByText("Selecciona una cuenta vigente.").waitFor();
        assert.equal(requests.filter(item => item.url.includes("/identity-check/") && item.method === "POST").length, 0);
        assert.equal(calls("/select-account").length, 0);
    });
    reset(complete(["ine_ocr_front"]), "normal", true);
    await scenario("respuesta lista repetida no cicla autorizaciones", 390, async page => {
        await page.locator("#content").getByRole("heading", { name: "Comprobación registrada" }).waitFor();
        assert.equal(calls("/select-account").length, 1);
        assert.equal(await page.getByRole("button", { name: "Continuar retiro" }).isEnabled(), true);
    });
    reset({...pending(["ine_ocr_front","ine_ocr_back"],"document"),nameReviewOnly:true}, "name-review");
    await scenario("ISAS/ISLAS muestra revisión guiada en equilibrado sin autorizar ni repetir", 390, async page => {
        await page.getByRole("button",{name:"Confirmar identidad para revisión"}).waitFor();
        await page.getByText("Cuenta en revisión", { exact: true }).waitFor();
        await page.getByText(/diferencia de escritura/).waitFor();
        assert.equal(await page.getByRole("button", { name: "Validar otra cuenta (opcional)" }).getAttribute("class"), "secondary-button");
        await page.getByRole("button",{name:"Confirmar identidad para revisión"}).click();
        assert.equal(await page.getByRole("heading",{ name:"¿Son tus datos?" }).count(), 0);
        await take(page,"front");
        await take(page,"back");
        await page.getByText(/Falta confirmar que la cuenta bancaria pertenece al titular/).waitFor();
        await page.getByRole("heading", { name: "Documentos recibidos" }).waitFor();
        assert.equal(await page.getByText(/No necesitas tomar otras fotos/).isVisible(), true);
        assert.equal(calls("/name-review/start").length,1);
        assert.equal(calls("/identity-check/document").length,2);
        assert.equal(await page.locator(".withdrawal-identity-check__step[data-state=complete]").count(), 2);
        assert.doesNotMatch(await page.locator(".withdrawal-identity-check__steps").innerText(), /Amazon|AWS|Verificamex|STP|https?:\/\//i);
        assert.equal(calls("/select-account").length,0);
        assert.equal(await responsive(page),true);
    });
    reset(pending(["ine_ocr_front"], "document"), "balanced-name-review");
    await scenario("apellido ISAS/ISLAS en equilibrado muestra revisión sin forzar otro cobro", 390, async page => {
        await page.getByText("Cuenta en revisión", { exact: true }).waitFor();
        await page.getByText(/diferencia de escritura/).waitFor();
        await page.getByText(/en revisión no está rechazada/).waitFor();
        const optional = page.getByRole("button", { name: "Validar otra cuenta (opcional)" });
        assert.equal(await optional.getAttribute("class"), "secondary-button");
        assert.equal(await page.getByRole("button", { name: "Confirmar identidad para revisión" }).count(), 0);
        assert.equal(await page.getByText(/Esta cuenta no coincide con tu nombre/).count(), 0);
        await Promise.all([
            page.waitForResponse(response => new URL(response.url()).pathname.endsWith("/state") && response.request().method() === "GET"),
            page.getByRole("button", { name: "Consultar revisión" }).click()
        ]);
        await page.getByText("Cuenta en revisión", { exact: true }).waitFor();
        assert.equal(requests.filter(item => item.method === "POST" && !item.url.endsWith("/close")).length, 0);
        assert.ok(calls("/state").length >= 2);
        assert.equal(await responsive(page), true);
    });
    reset(pending(["ine_ocr_front"], "document"), "fiscal-rejected");
    await scenario("contradicción fiscal rechazada conserva bloqueo y mensaje específico", 390, async page => {
        await page.getByText("Cuenta no disponible para retirar", { exact: true }).waitFor();
        await page.getByText(/Los datos fiscales de esta cuenta no coinciden/).waitFor();
        assert.equal(await page.getByRole("button", { name: "Consultar revisión" }).count(), 0);
        assert.equal(await page.getByRole("button", { name: "Confirmar identidad para revisión" }).count(), 0);
        assert.equal(await page.getByRole("button", { name: "Validar una cuenta a mi nombre" }).count(), 1);
        assert.equal(requests.filter(item => item.method === "POST" && !item.url.endsWith("/close")).length, 0);
        assert.equal(await responsive(page), true);
    });

    const documentWaiting = { ...pending(["ine_ocr_front", "ine_ocr_back"], "document"),
        serviceProgress: [
            { serviceId: "ine_ocr_front", state: "waiting", provider: null },
            { serviceId: "ine_ocr_back", state: "waiting", provider: null }
        ] };
    async function visibleIdentityLoading(page) {
        const loader = page.locator(".withdrawal-identity-check__loader");
        await loader.waitFor({ state: "visible" });
        await page.waitForFunction(() => {
            const element = document.querySelector(".withdrawal-identity-check__loader");
            return element?.getAttribute("data-pf-loading-primary") === "true" &&
                getComputedStyle(element, "::before").animationName === "pf-loading-travel";
        });
        assert.equal(await loader.count(), 1);
        assert.equal(await loader.getAttribute("aria-busy"), "true");
        assert.equal(await page.locator(".session-progress[data-state=loading]").count(), 0);
        assert.equal(await page.locator(".pf-network-loading").isVisible(), false);
        assert.equal(await responsive(page), true);
    }
    async function expectReviewNoLoading(page) {
        await page.locator("#content").getByRole("heading", { name: "Tu identidad requiere revisión" }).waitFor();
        await page.getByText("No hay una comprobación automática en curso.", { exact: false }).waitFor();
        assert.equal(await page.locator(".withdrawal-identity-check__loader").count(), 0);
        assert.equal(await page.locator(".session-progress[data-state=loading]").count(), 0);
        const front = page.locator(".withdrawal-identity-check__step").filter({hasText: "Frente del INE"});
        const back = page.locator(".withdrawal-identity-check__step").filter({hasText: "Reverso del INE"});
        assert.equal(await front.getAttribute("data-state"), "received");
        assert.equal(await front.getByText(/Amazon|AWS|Verificamex/i).count(), 0);
        await front.getByText("Resultado recibido · requiere revisión").waitFor();
        await back.getByText("Sin iniciar").waitFor();
        assert.equal(await back.getByText(/Amazon|AWS|Verificamex/i).count(), 0);
        await page.getByText(/No pudimos confirmar el nombre leído/).waitFor();
        assert.equal(await responsive(page), true);
    }
    reset(documentWaiting, "loading-review");
    await scenario("OCR lento y consulta muestran un único loading móvil; revisión distingue AWS recibido", 320, async page => {
        await visibleIdentityLoading(page);
        await take(page, "front");
        await visibleIdentityLoading(page);
        const active = page.locator(".withdrawal-identity-check__step[data-state=processing]");
        await active.getByText("Frente del INE").waitFor();
        assert.equal(await active.getByText(/Amazon|AWS|Verificamex/i).count(), 0);
        assert.equal(await page.getByRole("button", { name: "Comprobar frente" }).count(), 0);
        await expectReviewNoLoading(page);
        const reading = page.getByRole("region", {name:"Datos leídos del INE"});
        await reading.getByText("ANA MARIA", {exact:true}).waitFor();
        await reading.getByText("15/01/1990", {exact:true}).waitFor();
        await reading.getByText("No leída", {exact:true}).waitFor();
        await reading.getByText("•••• ZN09", {exact:true}).waitFor();
        assert.equal(await reading.getByText(/Amazon|AWS|Verificamex/i).count(),0);
        assert.equal(calls("/identity-check/document").length, 1);
        await page.getByRole("button", { name: "Consultar estado" }).click();
        await visibleIdentityLoading(page);
        await expectReviewNoLoading(page);
        assert.equal(calls("/identity-check/document").length, 1);
        assert.equal(calls("/select-account").length, 0);
    });
    const processingObserved = { ...documentWaiting, nextStep: "processing", processing: true,
        serviceProgress: [
            { serviceId: "ine_ocr_front", state: "processing", provider: "aws" },
            { serviceId: "ine_ocr_back", state: "waiting", provider: null }
        ] };
    reset(processingObserved, "processing-terminal");
    await scenario("Estado de proveedor en proceso conserva loading, reconsulta GET y termina en revisión", 390, async page => {
        await page.getByRole("heading", { name: "Comprobación en proceso" }).waitFor();
        await visibleIdentityLoading(page);
        const processingStep = page.locator(".withdrawal-identity-check__step[data-state=processing]");
        await processingStep.getByText("Frente del INE").waitFor();
        assert.equal(await processingStep.getByText(/Amazon|AWS|Verificamex/i).count(), 0);
        await expectReviewNoLoading(page);
        assert.equal(calls("/identity-check/state").length, 2);
        assert.equal(requests.filter(item => item.method === "POST" && !item.url.endsWith("/close")).length, 0);
    });
    reset(processingObserved, "processing-stuck");
    await scenario("Consulta automática acotada de procesamiento: después sólo permite consultar estado", 390, async page => {
        await page.getByRole("heading", { name: "Comprobación en proceso" }).waitFor();
        await visibleIdentityLoading(page);
        await page.locator("#content").getByRole("heading", { name: "Resultado pendiente" }).waitFor({ timeout: 20000 });
        assert.equal(await page.locator(".withdrawal-identity-check__loader").count(), 0);
        assert.equal(await page.getByRole("button", { name: "Consultar estado" }).isEnabled(), true);
        assert.equal(await page.getByRole("button", { name: "Comprobar frente" }).count(), 0);
        assert.equal(calls("/identity-check/state").length, 4);
        await page.waitForTimeout(3200);
        assert.equal(calls("/identity-check/state").length, 4);
        assert.equal(requests.filter(item => item.method === "POST" && !item.url.endsWith("/close")).length, 0);
    });
    reset(pending(["ine_ocr_front"], "document"));
    await scenario("430px: recarga durante vista previa ampliada genera 0 peticiones externas hasta consentir y confirmar", 430, async page => {
        const submit = page.getByRole("button", { name: "Comprobar frente" });
        await submit.waitFor();
        await page.getByRole("button", { name: "Abrir cámara" }).click();
        await page.locator("#content button:enabled").filter({ hasText: "Tomar foto" }).waitFor();
        await page.getByRole("button", { name: "Tomar foto" }).click();
        await page.getByRole("button", { name: "Continuar con esta foto" }).waitFor();
        // Vista previa ampliada automáticamente sin desbordamiento en 430px y 0 POST antes de confirmar.
        assert.equal(await page.getByRole("button", { name: "Ver foto completa", exact: true }).getAttribute("aria-pressed"), "true");
        assert.equal(await responsive(page), true);
        assert.equal(calls("/identity-check/document").length, 0);
        // Recargar durante la revisión local no dispara ningún envío ni cobro.
        await page.reload();
        await page.getByRole("button", { name: "Comprobar frente" }).waitFor();
        assert.equal(calls("/identity-check/document").length, 0);
        assert.equal(requests.filter(item => item.method === "POST" && !item.url.endsWith("/close")).length, 0);
        // Tras completar etapa local + consentimiento + confirmar, exactamente 1 envío.
        await take(page, "front");
        await ready(page);
        assert.equal(calls("/identity-check/document").length, 1);
    });
    reset(pending(["ine_ocr_front"], "document"));
    await scenario("430px QA: consentimiento activo + foto insuficiente bloquea con 0 POST; recaptura 4 señales -> 1 POST", 430, async page => {
        const submit = page.getByRole("button", { name: "Comprobar frente" });
        await submit.waitFor();
        // Consentimiento marcado antes de capturar no debe habilitar envío mientras la foto local sea insuficiente.
        await page.locator("#content input[type=checkbox]").check();
        assert.equal(await submit.isDisabled(), true);
        await page.evaluate(() => { window.fixtureCameraMode = "blurry"; });
        await page.getByRole("button", { name: "Abrir cámara" }).click();
        await page.locator("#content button:enabled").filter({ hasText: "Tomar foto" }).waitFor();
        await page.getByRole("button", { name: "Tomar foto" }).click();
        const accept = page.getByRole("button", { name: "Continuar con esta foto" });
        await accept.waitFor();
        assert.equal(await accept.isDisabled(), true, "Foto claramente insuficiente bloquea Continuar con esta foto");
        assert.equal(await page.locator(".document-capture__manual-check input").count(), 0, "Calidad defectuosa no ofrece checkbox");
        assert.equal(await submit.isDisabled(), true, "Comprobar frente permanece deshabilitado");
        assert.equal(calls("/identity-check/document").length, 0, "0 solicitudes externas ante foto insuficiente");
        assert.equal(await responsive(page), true);
        // Recaptura con frente legible (4 señales) -> acepta -> un único POST.
        await page.evaluate(() => { window.fixtureCameraMode = "good"; });
        await page.getByRole("button", { name: "Repetir foto" }).click();
        await page.locator("#content button:enabled").filter({ hasText: "Tomar foto" }).waitFor();
        await page.getByRole("button", { name: "Tomar foto" }).click();
        await accept.waitFor();
        assert.equal(await accept.isEnabled(), true, "Frente sintético con 4 señales debe habilitar Continuar con esta foto");
        assert.equal(calls("/identity-check/document").length, 0, "Aún 0 POST antes de aceptar y confirmar");
        await accept.click();
        assert.equal(await submit.isDisabled(), false);
        await submit.click();
        await ready(page);
        assert.equal(calls("/identity-check/document").length, 1);
    });
    console.log(JSON.stringify({ scenarios: results.length, results }));
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
    if (previousRegion === undefined) delete process.env.AWS_REKOGNITION_LIVENESS_REGION;
    else process.env.AWS_REKOGNITION_LIVENESS_REGION = previousRegion;
}