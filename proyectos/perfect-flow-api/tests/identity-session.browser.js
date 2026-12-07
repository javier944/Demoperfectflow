/** Chromium E2E (#21, #43, #45): portal real de sesión compuesta en Perfect Flow API (320/390/430/1280px, CSS/logo/contraste, liveness embebido + recarga, cierre y embebido en host Demo con postMessage seguro). */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { securityHeaders, allowSessionFraming, allowIdentitySessionCapture, allowDocumentOcrAssets } from "../src/middlewares/http.middleware.js";
import { allowStandaloneLivenessCapture } from "../src/routes/standaloneLiveness.routes.js";
import { installSyntheticDocumentStill } from "./helpers/documentStillCamera.js";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PF_PLAYWRIGHT_MODULE || "playwright");
const root = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)));

const SESSION_ID = randomUUID();
const SESSION_TOKEN = "a".repeat(64);
const LIVENESS_SESSION_ID = randomUUID();
const LIVENESS_TOKEN = "b".repeat(64);

const types = {
    ".js": "text/javascript",
    ".css": "text/css",
    ".html": "text/html",
    ".png": "image/png",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".gz": "application/gzip",
    ".wasm": "application/wasm"
};

let currentSession = null;
let requests = [];

const makeInitialSession = (mode = "curp-ine") => {
    const expiresAtUtc = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    const steps = mode === "liveness-close"
        ? [
            { serviceId: "face_liveness", required: true, conditionState: "required", status: "pending", operationId: null, livenessSessionId: null, reusedFromOperationId: null, fallbackUsed: false, evidenceRef: null, resultSummary: null, completedAtUtc: null },
            { serviceId: "curp_renapo", required: true, conditionState: "required", status: "pending", operationId: null, livenessSessionId: null, reusedFromOperationId: null, fallbackUsed: false, evidenceRef: null, resultSummary: null, completedAtUtc: null }
        ]
        : mode === "ocr-front"
            ? [
                { serviceId: "ine_ocr_front", required: true, conditionState: "required", status: "pending", operationId: null, livenessSessionId: null, reusedFromOperationId: null, fallbackUsed: false, evidenceRef: null, resultSummary: null, completedAtUtc: null }
            ]
        : mode === "face-comparison"
            ? [
                { serviceId: "face_comparison", required: true, conditionState: "required", status: "pending", operationId: null, livenessSessionId: null, reusedFromOperationId: null, fallbackUsed: false, evidenceRef: null, resultSummary: null, completedAtUtc: null }
            ]
        : [
            { serviceId: "curp_renapo", required: true, conditionState: "required", status: "pending", operationId: null, livenessSessionId: null, reusedFromOperationId: null, fallbackUsed: false, evidenceRef: null, resultSummary: null, completedAtUtc: null },
            { serviceId: "ine_nominal", required: true, conditionState: "required", status: "pending", operationId: null, livenessSessionId: null, reusedFromOperationId: null, fallbackUsed: false, evidenceRef: null, resultSummary: null, completedAtUtc: null }
        ];
    return {
        sessionId: SESSION_ID,
        sessionVersion: 1,
        clientId: "demo-merchant",
        websiteUsernameId: "player-browser-1",
        policyVersion: 1,
        policyHash: "hash-browser",
        billingMode: "package",
        createsPldExpedient: false,
        status: "open",
        requiredServices: steps.map(s => s.serviceId),
        conditionalServices: [],
        steps,
        nextStep: { serviceId: steps[0].serviceId, status: "pending" },
        evidences: [],
        outcomeSummary: null,
        createdAtUtc: new Date().toISOString(),
        completedAtUtc: null,
        expiresAtUtc
    };
};

const recomputeNext = sess => {
    const next = sess.steps.find(s => ["pending", "in_progress"].includes(s.status));
    sess.nextStep = next ? { serviceId: next.serviceId, status: next.status } : null;
    if (sess.steps.every(s => s.status === "completed")) {
        sess.status = "completed";
        sess.completedAtUtc = new Date().toISOString();
        sess.outcomeSummary = {
            status: "completed",
            completedSteps: sess.steps.map(s => s.serviceId),
            failedOrReviewSteps: [],
            subjectCorroboration: "not_evaluated_independent_inputs",
            corroborationNote: "Los pasos completados validaron entradas individuales; no acreditan por sí solos coincidencia del mismo titular sin corroboración cruzada."
        };
    } else if (sess.steps.some(s => s.status !== "pending")) {
        sess.status = "in_progress";
    }
};

// Segundo servidor local simulando el origen del host Demo para probar iframe embebido + CSP frame-ancestors + postMessage.
let portalOrigin = "";
const demoServer = http.createServer((req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Demo Host</title></head>
<body style="margin:0;background:#0b1220;color:#f8fafc;font-family:sans-serif">
  <h1 id="demoHeading">Demo Host</h1>
  <div id="demoMessageStatus">waiting</div>
  <iframe id="pfFrame" src="${portalOrigin}/identity-session/${SESSION_ID}#token=${SESSION_TOKEN}" allow="camera" style="width:100%;height:700px;border:0"></iframe>
  <script>
    window.__receivedMessages = [];
    const expectedOrigin = ${JSON.stringify(portalOrigin)};
    window.addEventListener("message", event => {
      const frame = document.getElementById("pfFrame");
      if (event.origin !== expectedOrigin || event.source !== frame.contentWindow) return;
      if (event.data && event.data.source === "perfect-flow-identity-session") {
        window.__receivedMessages.push(event.data);
        document.getElementById("demoMessageStatus").textContent = event.data.status;
      }
    });
  </script>
</body></html>`);
}).listen(0, "127.0.0.1");
await new Promise(resolve => demoServer.once("listening", resolve));
const demoOrigin = "http://127.0.0.1:" + demoServer.address().port;
const prevEmbedOrigins = process.env.PERFECT_FLOW_PORTAL_EMBED_ORIGINS;
process.env.PERFECT_FLOW_PORTAL_EMBED_ORIGINS = demoOrigin;

const server = http.createServer(async (req, res) => {
    securityHeaders(req, res, () => {});
    const pathname = new URL(req.url, "http://local").pathname;

    if (pathname.startsWith("/identity-session-api/")) {
        const auth = req.headers.authorization || "";
        if (auth !== `Bearer ${SESSION_TOKEN}`) {
            res.writeHead(404, { "Content-Type": "application/json" });
            return res.end(JSON.stringify({ success: false, code: "IDENTITY_SESSION_NOT_FOUND", message: "Sesión no encontrada." }));
        }
        let body = {};
        if (req.method === "POST") {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const raw = Buffer.concat(chunks).toString("utf8");
            if (raw) body = JSON.parse(raw);
        }
        requests.push({ method: req.method, pathname, body });
        res.setHeader("Content-Type", "application/json");

        if (pathname === `/identity-session-api/${SESSION_ID}/state`) {
            return res.end(JSON.stringify({ success: true, code: "OK", data: currentSession }));
        }
        if (pathname === `/identity-session-api/${SESSION_ID}/close`) {
            currentSession.status = "closed";
            currentSession.nextStep = null;
            currentSession.completedAtUtc = new Date().toISOString();
            currentSession.outcomeSummary = {
                status: "closed",
                completedSteps: currentSession.steps.filter(s => s.status === "completed").map(s => s.serviceId),
                failedOrReviewSteps: [],
                subjectCorroboration: "not_evaluated_independent_inputs",
                corroborationNote: "Sesión cerrada por el usuario antes de concluir todos los pasos."
            };
            return res.end(JSON.stringify({ success: true, code: "IDENTITY_SESSION_CLOSED", data: currentSession }));
        }
        if (pathname.startsWith(`/identity-session-api/${SESSION_ID}/steps/`)) {
            const serviceId = pathname.split("/").pop();
            const step = currentSession.steps.find(s => s.serviceId === serviceId);
            if (!step) {
                res.writeHead(400);
                return res.end(JSON.stringify({ success: false, code: "IDENTITY_SESSION_STEP_NOT_ALLOWED", message: "Paso no permitido." }));
            }
            if (serviceId === "face_liveness") {
                const livenessUrl = `/identity-liveness/${LIVENESS_SESSION_ID}#token=${LIVENESS_TOKEN}`;
                step.status = "in_progress";
                step.livenessSessionId = LIVENESS_SESSION_ID;
                step.livenessPortalUrl = livenessUrl;
                recomputeNext(currentSession);
                return res.end(JSON.stringify({
                    success: true,
                    code: "IDENTITY_SESSION_STEP_EXECUTED",
                    data: {
                        session: currentSession,
                        step,
                        liveness: {
                            sessionId: LIVENESS_SESSION_ID,
                            status: "prepared",
                            portalUrl: livenessUrl,
                            expiresAt: new Date(Date.now() + 600000).toISOString()
                        }
                    }
                }));
            }
            step.status = "completed";
            step.operationId = randomUUID();
            step.completedAtUtc = new Date().toISOString();
            currentSession.evidences.push({ serviceId, operationId: step.operationId, status: "completed", reused: false, recordedAtUtc: step.completedAtUtc });
            recomputeNext(currentSession);
            return res.end(JSON.stringify({
                success: true,
                code: "IDENTITY_SESSION_STEP_EXECUTED",
                data: { session: currentSession, step }
            }));
        }
    }

    if (pathname === `/identity-liveness-api/${LIVENESS_SESSION_ID}/state`) {
        res.setHeader("Content-Type", "application/json");
        return res.end(JSON.stringify({
            success: true,
            code: "OK",
            data: { sessionId: LIVENESS_SESSION_ID, status: "prepared", provider: "aws", expiresAt: new Date(Date.now() + 600000).toISOString(), verified: false, evidenceCount: 0 }
        }));
    }

    let file = null;
    if (pathname === `/identity-session/${SESSION_ID}`) {
        allowSessionFraming(req, res, () => {});
        allowIdentitySessionCapture(req, res, () => {});
        file = path.join(root, "public-build", "identity-session", "index.html");
    } else if (pathname === `/identity-liveness/${LIVENESS_SESSION_ID}`) {
        allowStandaloneLivenessCapture(req, res, () => {});
        file = path.join(root, "public-build", "identity-liveness", "index.html");
    } else if (pathname.startsWith("/identity-session-assets/")) {
        file = path.join(root, "public-build", "identity-session", pathname.replace("/identity-session-assets/", ""));
    } else if (pathname.startsWith("/identity-liveness-assets/")) {
        file = path.join(root, "public-build", "identity-liveness", pathname.replace("/identity-liveness-assets/", ""));
    } else if (pathname.startsWith("/shared/ocr/")) {
        allowDocumentOcrAssets(req, res, () => {});
        file = path.join(root, "public-build", "shared", "ocr", pathname.replace("/shared/ocr/", ""));
    } else if (pathname.startsWith("/portal-assets/") || pathname.startsWith("/shared/")) {
        file = path.join(root, "public-build", "shared", pathname.replace(/^\/(portal-assets|shared)\//, ""));
    }
    if (!file || !fs.existsSync(file)) {
        res.writeHead(404);
        return res.end();
    }
    res.setHeader("Content-Type", types[path.extname(file)] || "application/octet-stream");
    res.end(fs.readFileSync(file));
}).listen(0, "127.0.0.1");

await new Promise(resolve => server.once("listening", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
portalOrigin = origin;
const chromiumPath = process.env.PF_BROWSER_EXECUTABLE || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const browser = await chromium.launch({
    headless: true,
    executablePath: fs.existsSync(chromiumPath) ? chromiumPath : undefined,
    args: ["--disable-background-networking", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"]
});

const responsive = page => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const assertVisualThemeLoaded = async (frameOrPage, label) => {
    const check = await frameOrPage.evaluate(() => {
        const logo = document.querySelector(".session-header__logo");
        const title = document.querySelector(".id-session-title");
        const card = document.querySelector(".id-session-card:not([hidden])") || document.querySelector(".id-session-meta:not([hidden])");
        const bodyBg = getComputedStyle(document.body).backgroundColor;
        const bodyFont = getComputedStyle(document.body).fontFamily;
        const titleColor = title ? getComputedStyle(title).color : "";
        const cardBg = card ? getComputedStyle(card).backgroundColor : "";
        return {
            logoLoaded: Boolean(logo && logo.complete && logo.naturalWidth > 0),
            bodyBg,
            bodyFont,
            titleColor,
            cardBg,
            sheetsCount: document.styleSheets.length
        };
    });
    assert.ok(check.logoLoaded, `${label}: logo debe cargar sin bloqueo CSP`);
    assert.ok(check.sheetsCount >= 3, `${label}: hojas CSS deben cargar (${check.sheetsCount})`);
    assert.notEqual(check.bodyBg, "rgb(255, 255, 255)", `${label}: fondo no debe ser blanco sin estilos`);
    assert.notEqual(check.titleColor, "rgb(0, 0, 0)", `${label}: título no debe quedarse negro ilegible sobre fondo oscuro`);
    assert.notEqual(check.titleColor, "rgb(15, 23, 42)", `${label}: título debe usar color claro corporativo sobre fondo oscuro`);
    assert.ok(!/times new roman/i.test(check.bodyFont), `${label}: tipografía no debe caer en Times New Roman (${check.bodyFont})`);
};

const results = [];
const screenshotDir = process.env.PF_SCREENSHOT_DIR || null;

try {
    // 1. Móvil 320px: tema oscuro cargado + logo + sin nombres de proveedor + CURP -> recarga/reanudación -> INE -> completada.
    currentSession = makeInitialSession("curp-ine");
    requests = [];
    {
        const context = await browser.newContext({ viewport: { width: 320, height: 640 }, isMobile: true, serviceWorkers: "block" });
        await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
        const page = await context.newPage();
        const errors = [];
        const failedAssets = [];
        page.on("pageerror", e => errors.push(e.message));
        page.on("response", r => { if (r.status() >= 400 && !r.url().includes("/identity-session-api/")) failedAssets.push(`${r.status()} ${r.url()}`); });
        try {
            await page.goto(`${origin}/identity-session/${SESSION_ID}#token=${SESSION_TOKEN}`);
            await page.locator("#inputCurp").waitFor();
            assert.equal(new URL(page.url()).hash, "", "El token no debe permanecer en la URL visible");
            assert.equal(await responsive(page), true, "Sin desbordamiento horizontal en 320px");
            await assertVisualThemeLoaded(page, "320px");
            if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "identity-session-320.png"), fullPage: true });
            const bodyText = await page.locator("body").innerText();
            assert.match(bodyText, /\d{2}\/\d{2}\/\d{4}/, "Vigencia debe mostrarse en formato DD/MM/AAAA");
            assert.doesNotMatch(bodyText, /verificamex|rekognition|textract|bedrock|aws/i, "No exponer nombres de proveedor al usuario final");

            await page.locator("#inputCurp").fill("GALA900515MDFRRL09");
            await page.locator("#stepConsent").check();
            await page.locator("#submitStepBtn").click();
            await page.locator("#inputCic").waitFor();

            // Recargar la página y comprobar reanudación automática en el paso 2 sin perder sesión.
            await page.reload();
            await page.locator("#inputCic").waitFor();
            assert.equal(await page.locator('[data-service-id="curp_renapo"][data-status="completed"]').count(), 1);

            await page.locator("#inputCic").fill("123456789");
            await page.locator("#inputIdCiudadano").fill("987654321");
            await page.locator("#stepConsent").check();
            await page.locator("#submitStepBtn").click();

            await page.getByRole("heading", { name: "Verificación completada" }).waitFor();
            await page.getByText("entradas individuales", { exact: false }).waitFor();
            assert.equal(await responsive(page), true);
            assert.deepEqual(failedAssets, []);
            assert.deepEqual(errors, []);
            results.push({ name: "320px tema oscuro + logo + flujo completo + recarga/reanudación", ok: true });
        } finally {
            await context.close();
        }
    }

    // 2. Móvil 390px: liveness embebido en la MISMA sesión (sin target=_blank) + recarga conserva iframe sin duplicar sesión + cierre limpia iframe.
    currentSession = makeInitialSession("liveness-close");
    requests = [];
    {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, serviceWorkers: "block" });
        await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", e => errors.push(e.message));
        try {
            await page.goto(`${origin}/identity-session/${SESSION_ID}#token=${SESSION_TOKEN}`);
            await page.getByRole("heading", { name: "Prueba de vida" }).waitFor();
            await assertVisualThemeLoaded(page, "390px");
            await page.locator("#stepConsent").check();
            await page.getByRole("button", { name: "Preparar prueba de vida" }).click();
            await page.locator("iframe.id-session-liveness-frame").waitFor();
            assert.equal(await page.locator('a[target="_blank"]').count(), 0, "No debe abrir liveness en pestaña nueva");
            assert.equal(await responsive(page), true);
            if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, "identity-session-390-liveness.png"), fullPage: true });

            // Recargar página con liveness en progreso: debe reanudar el mismo iframe sin crear segunda sesión.
            const livePostsBefore = requests.filter(r => r.pathname.endsWith("/steps/face_liveness")).length;
            await page.reload();
            await page.locator("iframe.id-session-liveness-frame").waitFor();
            const livePostsAfter = requests.filter(r => r.pathname.endsWith("/steps/face_liveness")).length;
            assert.equal(livePostsAfter, livePostsBefore, "Recargar no debe repetir creación de liveness");

            await page.getByRole("button", { name: "Cerrar sesión" }).click();
            await page.getByRole("heading", { name: "Sesión cerrada" }).waitFor();
            assert.equal(await page.locator("iframe.id-session-liveness-frame").count(), 0, "Cerrar sesión debe desmontar iframe de liveness");
            assert.deepEqual(errors, []);
            results.push({ name: "390px liveness embebido en misma sesión + recarga sin duplicar + cierre limpio", ok: true });
        } finally {
            await context.close();
        }
    }

    // 3. Móvil 430px + Escritorio 1280px embebido en host Demo (iframe cross-origin autorizado + estilos + postMessage restringido a origen).
    for (const vp of [{ width: 430, height: 932, name: "430px" }, { width: 1280, height: 800, name: "1280px" }]) {
        currentSession = makeInitialSession("curp-ine");
        requests = [];
        const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, serviceWorkers: "block" });
        await context.route("**/*", route => {
            const url = route.request().url();
            return (url.startsWith(origin + "/") || url.startsWith(demoOrigin + "/")) ? route.continue() : route.abort();
        });
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", e => errors.push(e.message));
        try {
            await page.goto(demoOrigin + "/");
            const frame = page.frameLocator("#pfFrame");
            await frame.locator("#inputCurp").waitFor();
            const childFrame = page.frames().find(f => f.url().includes("/identity-session/"));
            assert.ok(childFrame, `${vp.name}: iframe embebido en Demo debe cargarse (CSP frame-ancestors)`);
            const isEmbeddedClass = await childFrame.evaluate(() => document.documentElement.classList.contains("portal-embedded"));
            assert.equal(isEmbeddedClass, true, `${vp.name}: portal embebido debe activar clase portal-embedded`);
            await assertVisualThemeLoaded(childFrame, `Demo-embed-${vp.name}`);
            if (screenshotDir) await page.screenshot({ path: path.join(screenshotDir, `identity-session-demo-${vp.name}.png`), fullPage: true });

            await frame.locator("#closeSessionBtn").click();
            await frame.getByRole("heading", { name: "Sesión cerrada" }).waitFor();
            await page.waitForFunction(() => document.getElementById("demoMessageStatus")?.textContent === "closed");
            const received = await page.evaluate(() => window.__receivedMessages);
            assert.equal(received.length, 1);
            assert.equal(received[0].sessionId, SESSION_ID);
            assert.equal(received[0].status, "closed");
            assert.equal(received[0].outcomeSummary, undefined, "postMessage debe enviar sólo datos mínimos sin outcomeSummary sensible");
            assert.deepEqual(errors, []);
            results.push({ name: `${vp.name} embebido en host Demo (frame-ancestors + portal-embedded + postMessage seguro)`, ok: true });
        } finally {
            await context.close();
        }
    }

    // 3b. #50: Demo cross-origin -> iframe /identity-session -> sub-iframe REAL /identity-liveness (2 niveles de iframe + carga real del subframe + recarga + retorno/cierre).
    {
        currentSession = makeInitialSession("liveness-close");
        requests = [];
        const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, serviceWorkers: "block" });
        await context.route("**/*", route => {
            const url = route.request().url();
            return (url.startsWith(origin + "/") || url.startsWith(demoOrigin + "/")) ? route.continue() : route.abort();
        });
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", e => errors.push(e.message));
        try {
            await page.goto(demoOrigin + "/");
            const portalFrame = page.frameLocator("#pfFrame");
            await portalFrame.getByRole("heading", { name: "Prueba de vida" }).waitFor();
            await portalFrame.locator("#stepConsent").check();
            await portalFrame.getByRole("button", { name: "Preparar prueba de vida" }).click();
            await portalFrame.locator("iframe.id-session-liveness-frame").waitFor();

            // Verificar que el SUBFRAME de liveness cargó realmente su DOM y no fue bloqueado por frame-ancestors/X-Frame-Options.
            const liveSubFrame = portalFrame.frameLocator("iframe.id-session-liveness-frame");
            await liveSubFrame.locator("main.portal").waitFor();
            const liveHeadingVisible = await liveSubFrame.locator("h1, h2").first().isVisible();
            assert.equal(liveHeadingVisible, true, "Subframe /identity-liveness dentro de Demo->portal debe renderizarse realmente");

            // Recargar Demo: el portal y el sub-iframe de liveness deben reanudarse sin crear segunda sesión liveness.
            const postsBefore = requests.filter(r => r.pathname.endsWith("/steps/face_liveness")).length;
            await page.reload();
            await portalFrame.locator("iframe.id-session-liveness-frame").waitFor();
            await liveSubFrame.locator("main.portal").waitFor();
            const postsAfter = requests.filter(r => r.pathname.endsWith("/steps/face_liveness")).length;
            assert.equal(postsAfter, postsBefore, "Recargar en Demo no debe repetir creación de liveness");

            await portalFrame.locator("#closeSessionBtn").click();
            await portalFrame.getByRole("heading", { name: "Sesión cerrada" }).waitFor();
            await page.waitForFunction(() => document.getElementById("demoMessageStatus")?.textContent === "closed");
            assert.equal(await portalFrame.locator("iframe.id-session-liveness-frame").count(), 0);
            assert.deepEqual(errors, []);
            results.push({ name: "390px Demo->portal->liveness embebido 2 niveles (carga real subframe + recarga + retorno)", ok: true });
        } finally {
            await context.close();
        }
    }

    // 4. Escritorio 1280px: token inválido falla limpio sin errores JS.
    {
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: "block" });
        await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", e => errors.push(e.message));
        try {
            await page.goto(`${origin}/identity-session/${SESSION_ID}#token=invalido`);
            await page.getByText("inválido o expiró", { exact: false }).waitFor();
            assert.equal(await responsive(page), true);
            assert.deepEqual(errors, []);
            results.push({ name: "1280px enlace inválido manejado de forma segura", ok: true });
        } finally {
            await context.close();
        }
    }

    // 5. QA P1-1 + P2-5: 430px sesión compuesta con ine_ocr_front -> bloqueo local sin POST -> recaptura legible -> 1 POST con derivada + originalImage.
    currentSession = makeInitialSession("ocr-front");
    requests = [];
    {
        const context = await browser.newContext({ viewport: { width: 430, height: 932 }, isMobile: true, serviceWorkers: "block" });
        await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", e => errors.push(e.message));
        await page.addInitScript(installSyntheticDocumentStill);
        try {
            await page.goto(`${origin}/identity-session/${SESSION_ID}#token=${SESSION_TOKEN}`);
            await page.getByRole("heading", { name: "Identificación oficial (frente)" }).waitFor();
            await page.locator("#stepConsent").check();
            const submitBtn = page.locator("#submitStepBtn");
            assert.equal(await submitBtn.isDisabled(), true);
            await page.evaluate(() => { window.fixtureCameraMode = "blurry"; });
            await page.getByRole("button", { name: "Abrir cámara" }).click();
            await page.locator("button:enabled").filter({ hasText: "Tomar foto" }).waitFor();
            await page.getByRole("button", { name: "Tomar foto" }).click();
            const accept = page.getByRole("button", { name: "Continuar con esta foto" });
            await accept.waitFor();
            assert.equal(await accept.isDisabled(), true, "Foto insuficiente bloquea en sesión compuesta");
            assert.equal(await page.locator(".document-capture__manual-check input").count(), 0);
            assert.equal(await submitBtn.isDisabled(), true);
            assert.equal(requests.filter(r => r.pathname.endsWith("/steps/ine_ocr_front")).length, 0);
            // Recaptura legible -> acepta -> envía exactamente 1 POST con image y originalImage distintos.
            await page.evaluate(() => { window.fixtureCameraMode = "good"; });
            await page.getByRole("button", { name: "Repetir foto" }).click();
            await page.locator("button:enabled").filter({ hasText: "Tomar foto" }).waitFor();
            await page.getByRole("button", { name: "Tomar foto" }).click();
            await accept.waitFor();
            assert.equal(await accept.isEnabled(), true);
            await accept.click();
            assert.equal(await submitBtn.isDisabled(), false);
            await submitBtn.click();
            await page.getByRole("heading", { name: "Verificación completada" }).waitFor();
            const stepPosts = requests.filter(r => r.pathname.endsWith("/steps/ine_ocr_front"));
            assert.equal(stepPosts.length, 1);
            assert.equal(stepPosts[0].body.consent, true);
            assert.equal(stepPosts[0].body.image.mimeType, "image/jpeg");
            assert.equal(stepPosts[0].body.originalImage.mimeType, "image/jpeg");
            assert.notEqual(stepPosts[0].body.originalImage.base64, stepPosts[0].body.image.base64);
            assert.equal(await responsive(page), true);
            assert.deepEqual(errors, []);
            results.push({ name: "430px sesión compuesta ine_ocr_front: bloqueo local (0 POST) + recaptura + originalImage preservado", ok: true });
        } finally {
            await context.close();
        }
    }

    // 6. QA2 P2 Original en sesión compuesta (face_comparison): preserva sourceOriginalImage y nunca omite silenciosamente si excede presupuesto.
    currentSession = makeInitialSession("face-comparison");
    requests = [];
    {
        const context = await browser.newContext({ viewport: { width: 430, height: 932 }, isMobile: true, serviceWorkers: "block" });
        await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
        const page = await context.newPage();
        const errors = [];
        page.on("pageerror", e => errors.push(e.message));
        await page.addInitScript(installSyntheticDocumentStill);
        try {
            await page.goto(`${origin}/identity-session/${SESSION_ID}#token=${SESSION_TOKEN}`);
            await page.getByRole("heading", { name: "Comparación facial" }).waitFor();
            // Paso 1: captura INE frente (sourceImage + sourceOriginalImage).
            await page.evaluate(() => { window.fixtureCameraMode = "good"; });
            await page.getByRole("button", { name: "Abrir cámara" }).click();
            await page.locator("button:enabled").filter({ hasText: "Tomar foto" }).waitFor();
            await page.getByRole("button", { name: "Tomar foto" }).click();
            const accept = page.getByRole("button", { name: "Continuar con esta foto" });
            await accept.waitFor();
            assert.equal(await accept.isEnabled(), true);
            await accept.click();
            // Paso 2: fotografía facial sintética (targetImage).
            const selfieBase64 = await page.evaluate(() => {
                const c = document.createElement("canvas");
                c.width = 480; c.height = 480;
                const ctx = c.getContext("2d");
                ctx.fillStyle = "#c8d0dc"; ctx.fillRect(0, 0, 480, 480);
                ctx.fillStyle = "#334155"; ctx.beginPath(); ctx.arc(240, 220, 120, 0, Math.PI * 2); ctx.fill();
                return c.toDataURL("image/jpeg", 0.9).split(",")[1];
            });
            await page.locator("input[type=file]").setInputFiles({
                name: "rostro.jpg", mimeType: "image/jpeg", buffer: Buffer.from(selfieBase64, "base64")
            });
            await accept.waitFor();
            await accept.click();
            await page.locator("#stepConsent").check();
            // Primero verificamos el módulo de presupuesto directo en navegador ante exceso no comprimible: 0 omisión silenciosa.
            const budgetExceeded = await page.evaluate(async () => {
                const { prepareDocumentStepPayload } = await import("/shared/SessionOriginalBudget.js");
                return prepareDocumentStepPayload({
                    sides: [{ key: "sourceImage" }, { key: "targetImage" }],
                    capturedImages: {
                        sourceImage: { mimeType: "image/jpeg", base64: "A".repeat(2600000) },
                        targetImage: { mimeType: "image/jpeg", base64: "B".repeat(2600000) }
                    },
                    capturedOriginals: {
                        sourceImage: { mimeType: "image/jpeg", base64: "C".repeat(600000) }
                    },
                    decodeImage: async () => null
                });
            });
            assert.equal(budgetExceeded.payload, null);
            assert.equal(budgetExceeded.exceeded, true);
            assert.match(budgetExceeded.error, /límite seguro.*evidencia original/i);
            assert.equal(requests.filter(r => r.pathname.endsWith("/steps/face_comparison")).length, 0);
            // Ahora envío real del paso face_comparison dentro de presupuesto: 1 POST con sourceImage, targetImage y sourceOriginalImage.
            const submitBtn = page.locator("#submitStepBtn");
            assert.equal(await submitBtn.isDisabled(), false);
            await submitBtn.click();
            await page.getByRole("heading", { name: "Verificación completada" }).waitFor();
            const facePosts = requests.filter(r => r.pathname.endsWith("/steps/face_comparison"));
            assert.equal(facePosts.length, 1);
            assert.equal(facePosts[0].body.consent, true);
            assert.equal(facePosts[0].body.sourceImage.mimeType, "image/jpeg");
            assert.equal(facePosts[0].body.targetImage.mimeType, "image/jpeg");
            assert.equal(facePosts[0].body.sourceOriginalImage.mimeType, "image/jpeg");
            assert.notEqual(facePosts[0].body.sourceOriginalImage.base64, facePosts[0].body.sourceImage.base64);
            assert.equal(await responsive(page), true);
            assert.deepEqual(errors, []);
            results.push({ name: "430px QA2 face_comparison: sourceOriginalImage preservado y bloqueo claro ante exceso de presupuesto (0 omisión silenciosa)", ok: true });
        } finally {
            await context.close();
        }
    }

    console.log(JSON.stringify({ ok: true, count: results.length, results }, null, 2));
} finally {
    if (prevEmbedOrigins === undefined) delete process.env.PERFECT_FLOW_PORTAL_EMBED_ORIGINS;
    else process.env.PERFECT_FLOW_PORTAL_EMBED_ORIGINS = prevEmbedOrigins;
    await browser.close();
    server.close();
    demoServer.close();
}
