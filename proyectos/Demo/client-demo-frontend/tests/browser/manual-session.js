/**
 * Prueba el frontend compilado con Express real. El portal y el proveedor
 * responden desde un servidor HTTP local y controlado.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadPlaywright } from "../../../../../../pruebas/runtime.js";
import { createDemoRequestProxy } from "../../src/server/apiProxy.js";

const { chromium } = loadPlaywright();
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const checks = [];
const requests = [];
const closes = [];
const posts = [];
const opened = new Map();
const validations = new Map();
const errors = [];
let denied = false;
let identityVerified = true;
let confirmedSession = null;

function check(name, action) {
    action();
    checks.push({ name, pass: true });
    console.log("PASS", name);
}

async function listen(server) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return server;
}

const address = server => "http://127.0.0.1:" + server.address().port;
const upstream = await listen(createServer(async (req, res) => {
    const pathname = new URL(req.url, "http://local").pathname;
    const json = (status, body) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
    };
    if (pathname === "/portal-api/login" && req.method === "POST") {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        assert.deepEqual(JSON.parse(raw), { email: "demo@example.test", password: "test-password" });
        res.setHeader("Set-Cookie", "pf_docs_session=browser.fixture; HttpOnly; Secure; Path=/");
        return json(200, { success: true });
    }
    if (pathname === "/portal-api/me") {
        if (req.headers.cookie !== "pf_docs_session=browser.fixture") return json(401, { success: false });
        return json(200, { success: true, code: "ACCESS_GRANTED", data: { id: "browser-test", status: "approved" } });
    }
    if (pathname.includes("kyc-status")) {
        return json(200, {
            success: true, websiteUsernameId: process.env.DEMO_WEBSITE_USERNAME_ID,
            webSiteKycStatus: identityVerified ? "verified" : "pending",
            alreadyVerified: identityVerified,
            customerName: "USUARIO PRUEBA",
        });
    }
    if (req.method === "POST" && pathname.endsWith("/close")) {
        closes.push(pathname.split("/").at(-2));
        return json(200, { success: true, code: "SESSION_CLOSED" });
    }
    if (req.method === "POST" && pathname === "/api/v1/accounts/verification-session") {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        posts.push(body);
        if (denied) return json(403, { success: false, message: "Permiso de prueba denegado" });
        const sessionId = "new-" + posts.length;
        const trackingCode = body.trackingCode || (body.useRecentValidation && validations.get(body.websiteUsernameId)) || null;
        opened.set(sessionId, trackingCode);
        return json(201, {
            sessionId,
            verificationUrl: address(upstream) + "/account-verification/" + sessionId,
            status: trackingCode ? "verified" : "pending",
            ...(trackingCode ? { trackingCode, readOnly: true } : {}),
        });
    }
    if (req.method === "GET" && pathname.startsWith("/api/v1/accounts/verification-session/")) {
        const sessionId = pathname.split("/").at(-1);
        return json(200, {
            success: true, sessionId, websiteUsernameId: process.env.DEMO_WEBSITE_USERNAME_ID,
            status: confirmedSession === sessionId ? "verified" : "pending",
        });
    }
    if (pathname.startsWith("/api/")) {
        return json(200, { success: true, websiteUsernameId: process.env.DEMO_WEBSITE_USERNAME_ID, status: "pending" });
    }
    if (pathname.startsWith("/account-verification/")) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        const trackingCode = opened.get(pathname.split("/").at(-1));
        res.end("<title>Portal controlado</title><main><h1>Portal de verificación</h1><p>" +
            (trackingCode ? "Validación existente " + trackingCode : "Verificación manual") + "</p></main>");
        return;
    }
    res.writeHead(404).end();
}));

Object.assign(process.env, {
    NODE_ENV: "production",
    DEMO_PORTAL_API_URL: address(upstream),
    PERFECT_FLOW_API_URL: address(upstream),
    PERFECT_FLOW_CLIENT_ID: "commerce-A",
    PERFECT_FLOW_API_KEY: "test-only",
    DEMO_WEBSITE_USERNAME_ID: "user-1",
    DEMO_CUSTOMER_NAME: "USUARIO PRUEBA",
});
const { default: app } = await import("../../../client-demo-backend/src/app.js");

const backend = await listen(createServer((req, res) => {
    requests.push({ method: req.method, path: req.url });
    app(req, res);
}));
const proxyRequest = createDemoRequestProxy({ DEMO_BACKEND_URL: address(backend) });
const frontend = await listen(createServer(async (req, res) => {
    const url = new URL(req.url, "http://local");
    const proxied = proxyRequest(req, res, url);
    if (proxied) return await proxied;
    const { pathname } = url;
    const filename = path.join(root, "dist", pathname === "/" ? "index.html" : pathname);
    try {
        const bytes = await readFile(filename);
        res.setHeader("Content-Type", filename.endsWith(".js")
            ? "text/javascript; charset=utf-8"
            : filename.endsWith(".css") ? "text/css" : "text/html; charset=utf-8");
        res.end(bytes);
    } catch {
        res.writeHead(404).end();
    }
}));

const frontendBase = address(frontend);
const manualGets = () => requests.filter(
    request => request.method === "GET" && request.path.startsWith("/client-api/accounts/verification-session/"),
).length;
const storageKey = context => "perfect-flow-manual:v2:" + frontendBase + ":" + context;
let browser;

try {
    browser = await chromium.launch({
        executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
        headless: true,
        args: ["--no-sandbox"],
    });
    const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        reducedMotion: "reduce",
    });
    await context.route("**/*", route => {
        const url = new URL(route.request().url());
        return ["localhost", "127.0.0.1"].includes(url.hostname) ? route.continue() : route.abort();
    });

    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    const home = page.locator("#manualVerificationAccountButton");
    const cashier = page.getByRole("dialog", { name: "Cajero", exact: true });
    const popup = page.locator("dialog.bank-session[open]");
    const iframe = popup.locator("iframe");
    const portal = iframe.contentFrame();
    const waitForPortal = async (sessionId, expectedText) => {
        await iframe.waitFor({ state: "visible" });
        await portal.getByText(expectedText, { exact: true }).waitFor();
        assert.equal(await popup.count(), 1);
        assert.equal(await iframe.getAttribute("src"), address(upstream) + "/account-verification/" + sessionId);
        assert.equal(page.url(), frontendBase + "/");
        assert.equal(context.pages().length, 1);
    };
    const assertCentered = async () => {
        const viewport = page.viewportSize();
        const bounds = await popup.boundingBox();
        const frameBounds = await iframe.boundingBox();
        assert.ok(bounds && frameBounds, "La sesión y el portal son visibles");
        assert.ok(bounds.x >= 0 && bounds.y >= 0, "El popup queda dentro de la pantalla");
        assert.ok(bounds.x + bounds.width <= viewport.width && bounds.y + bounds.height <= viewport.height);
        assert.ok(Math.abs(bounds.x + bounds.width / 2 - viewport.width / 2) <= 2, "Centrado horizontal");
        assert.ok(Math.abs(bounds.y + bounds.height / 2 - viewport.height / 2) <= 2, "Centrado vertical");
        assert.ok(frameBounds.width <= bounds.width && frameBounds.height > 120, "Espacio útil para el portal");
    };
    const closePortal = async sessionId => {
        const response = page.waitForResponse(result =>
            new URL(result.url()).pathname.endsWith("/verification-session/" + sessionId + "/close")
        );
        await popup.getByRole("button", { name: "Cerrar", exact: true }).click();
        await response;
        await popup.waitFor({ state: "hidden" });
    };
    const readyAtHome = async () => {
        await page.waitForURL(frontendBase + "/");
        await page.locator("#manualVerificationAccountButton:enabled").waitFor();
    };
    await page.goto(frontendBase);
    await page.locator("#demoAccessEmail").fill("demo@example.test");
    await page.locator("#demoAccessPassword").fill("test-password");
    await page.getByRole("button", { name: "Entrar al Demo" }).click();
    await readyAtHome();
    const contextA = await page.evaluate(async () => (await (await fetch("/client-api/demo/config")).json()).sessionContext);
    assert.ok(contextA);
    await page.evaluate(({ key, portal }) => {
        sessionStorage.setItem("perfect-flow-manual:user-1", JSON.stringify({ session: { sessionId: "legacy" } }));
        sessionStorage.setItem(key, JSON.stringify({ session: { sessionId: "session-A", verificationUrl: portal } }));
    }, { key: storageKey(contextA), portal: address(upstream) + "/account-verification/session-A" });
    const closedLegacy = page.waitForResponse(response =>
        new URL(response.url()).pathname.endsWith("/verification-session/session-A/close"));
    await page.reload();
    await closedLegacy;
    await page.waitForFunction(key => !sessionStorage.getItem(key) && !sessionStorage.getItem("perfect-flow-manual:user-1"), storageKey(contextA));
    check("recargar limpia referencias antiguas sin crear ni consultar sesiones", () => {
        assert.equal(posts.length, 0);
        assert.equal(manualGets(), 0);
    });

    await home.click();
    await waitForPortal("new-1", "Verificación manual");
    await assertCentered();
    check("el acceso abre la sesión manual centrada dentro del demo sin reutilizar validaciones previas", () => {
        assert.equal(posts.length, 1);
        assert.equal(posts[0].websiteUsernameId, "user-1");
        assert.equal(posts[0].useRecentValidation, undefined);
        assert.equal(posts[0].trackingCode, undefined);
        assert.equal(manualGets(), 0);
        assert.deepEqual(closes, ["session-A"]);
    });

    await closePortal("new-1");
    await readyAtHome();
    check("cerrar el popup avisa una vez y deja el cajero disponible", () => {
        assert.equal(posts.length, 1);
        assert.equal(manualGets(), 0);
        assert.deepEqual(closes, ["session-A", "new-1"]);
    });

    validations.set("user-1", "validation-track-1");
    await page.setViewportSize({ width: 360, height: 640 });
    await page.locator("#cashierButton").click();
    await cashier.getByRole("button", { name: "Verificar cuenta", exact: true }).click();
    await waitForPortal("new-2", "Verificación manual");
    await assertCentered();
    check("volver a pulsar Verificar cuenta en móvil abre sesión nueva sin reutilizar la validación previa", () => {
        assert.equal(posts.length, 2);
        assert.equal(posts[1].useRecentValidation, undefined);
        assert.equal(posts[1].trackingCode, undefined);
        assert.equal(manualGets(), 0);
        assert.deepEqual(closes, ["session-A", "new-1"]);
    });

    await closePortal("new-2");
    await readyAtHome();
    process.env.DEMO_WEBSITE_USERNAME_ID = "user-2";
    await page.reload();
    await readyAtHome();
    await home.click();
    await waitForPortal("new-3", "Verificación manual");
    check("otro cliente abre su portal sin recibir la validación anterior", () => {
        assert.equal(posts[2].websiteUsernameId, "user-2");
        assert.equal(posts[2].trackingCode, undefined);
        assert.equal(manualGets(), 0);
    });

    await closePortal("new-3");
    await readyAtHome();
    denied = true;
    await home.click();
    await popup.getByText(/Permiso de prueba denegado/).waitFor();
    check("el rechazo de la API mantiene al cliente en el demo", () => {
        assert.equal(page.url(), frontendBase + "/");
        assert.equal(posts.length, 4);
        assert.equal(context.pages().length, 1);
        assert.equal(manualGets(), 0);
    });
    await popup.getByRole("button", { name: "Cerrar", exact: true }).click();
    denied = false;
    await readyAtHome();
    await home.click();
    await waitForPortal("new-5", "Verificación manual");
    confirmedSession = "new-5";
    const notifiedClose = page.waitForResponse(response =>
        new URL(response.url()).pathname.endsWith("/verification-session/new-5/close"));
    await portal.locator("main").evaluate(() => parent.postMessage("perfectflow:session-result", "*"));
    await popup.getByText("Datos enviados correctamente", { exact: true }).waitFor();
    await notifiedClose;
    await popup.waitFor({ state: "hidden" });
    check("el resultado confirmado por GET cierra sin repetir una sesión ni una orden", () => {
        assert.equal(manualGets(), 1);
        assert.equal(posts.length, 5);
        assert.equal(closes.filter(id => id === "new-5").length, 1);
    });
    identityVerified = false;
    await page.reload();
    await page.waitForFunction(() => document.getElementById("kycStatusSummary").textContent === "Pendiente");
    assert.equal(await home.isDisabled(), true);
    await page.locator("#cashierButton").click();
    assert.equal(await cashier.getByRole("button", { name: "Verificar cuenta", exact: true }).isDisabled(), true);
    check("identidad pendiente desactiva Verificar cuenta en el inicio y en el cajero", () => {
        assert.equal(posts.length, 5);
    });
    check("la verificación funciona sin excepciones de JavaScript", () => assert.deepEqual(errors, []));

    const result = {
        date: new Date().toISOString(),
        browser: await browser.version(),
        tests: checks.length,
        pass: checks.length,
        fail: 0,
        scope: "Frontend compilado, backend demo real y respuestas de PerfectFlow controladas",
        checks,
    };
    if (process.env.PF_BROWSER_RESULTS)
        await writeFile(process.env.PF_BROWSER_RESULTS, JSON.stringify(result, null, 2) + "\n");
    console.log(JSON.stringify(result));
} finally {
    await browser?.close();
    await Promise.all([frontend, backend, upstream].map(server => new Promise(resolve => server.close(resolve))));
}
