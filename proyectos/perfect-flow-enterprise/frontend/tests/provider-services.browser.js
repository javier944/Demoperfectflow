/** Chromium contra Webpack y respuestas sintéticas. No se usan servicios, credenciales o bases reales. */
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
let playwright;
try { playwright = require(process.env.PF_PLAYWRIGHT_MODULE || "playwright"); }
catch { playwright = require(path.join(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES || "", "playwright")); }
const frontend = fileURLToPath(new URL("..", import.meta.url));
const dist = path.join(frontend, "dist");
const output = process.env.PF_TEST_RESULTS_DIRECTORY || path.join(frontend, "tests/results");
fs.mkdirSync(output, { recursive: true });
const server = http.createServer((request, response) => {
    try {
        const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
        const file = path.resolve(dist, "." + pathname);
        if (!file.startsWith(dist + path.sep)) throw new Error("Ruta inválida");
        response.setHeader("Content-Type", { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png" }[path.extname(file)] || "application/octet-stream");
        response.end(fs.readFileSync(file));
    } catch { response.writeHead(404); response.end("No encontrado"); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const chromePath = process.env.CHROMIUM_EXECUTABLE_PATH || (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : "/usr/bin/chromium");
const browser = await playwright.chromium.launch({ headless: true, executablePath: chromePath, args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await context.addInitScript(() => sessionStorage.setItem("backoffice_token", "synthetic-token"));
const errors = [];
const requests = [];
let role = "admin";
let version = 3;
let backup = false;
let cost = 0.015;
const user = () => ({ id: "507f1f77bcf86cd799439011", username: "operador", role, mfaEnabled: true, mfaEnrollmentRequired: false });
const params = () => ({ enabled: true, timeoutSeconds: 15, intervalSeconds: 60, observationMinutes: 5 });
const bank = () => ({ policy: { version, primaryProvider: "stp", fallbackEnabled: backup, providers: { stp: params(), verificamex: params() } }, configured: { stp: true, stpEnvironmentEnabled: true, verificamex: true } });
const catalog = clientId => ({
    catalog: [
        { id: "stp", name: `STP · ${clientId}`, status: "integrated", configured: true, active: true, capabilities: [{ id: "bank_validation", label: "Validación bancaria", integrated: true }] },
        { id: "verificamex", name: "Verificamex", status: "integrated", configured: true, active: true, capabilities: [{ id: "identity_pld", label: "Identidad PLD", integrated: true }] },
        { id: "aws", name: "AWS", status: "candidate", configured: false, active: false, capabilities: [{ id: "document_reading", label: "Lectura documental", integrated: false }] },
        { id: "adobe-sign", name: "Adobe Sign", status: "candidate", configured: false, active: false, capabilities: [{ id: "electronic_signature", label: "Firma electrónica", integrated: false }] }
    ],
    services: [
        { id: "bank_validation", label: "Validación bancaria", required: true, primaryProvider: "stp", complementaryProviders: [], fallbackProvider: backup ? "verificamex" : null, enabled: true, configured: true, editable: true, reason: "Política vigente" },
        { id: "identity_pld", label: "Identidad PLD", required: true, primaryProvider: "verificamex", complementaryProviders: ["gridfs"], fallbackProvider: null, enabled: true, configured: true, editable: false, reason: "Flujo integrado" },
        { id: "document_reading", label: "Lectura documental", required: false, primaryProvider: null, complementaryProviders: [], fallbackProvider: null, enabled: false, configured: false, editable: false, reason: "Sin integración" }
    ],
    warnings: [{ code: "DOCUMENT_PENDING", message: "Lectura documental pendiente" }], configurationVersion: version
});
const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,PUT,OPTIONS", "content-type": "application/json" };
await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) {
        if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
        requests.push({ path: url.pathname, query: url.search, method: request.method(), body: request.postDataJSON() });
        const respond = data => route.fulfill({ status: 200, headers, body: JSON.stringify({ success: true, code: "OK", data }) });
        if (url.pathname === "/api/auth/ready") return respond({ ready: true });
        if (url.pathname === "/api/auth/me") return respond({ user: user() });
        if (url.pathname === "/api/validation-providers/history") return respond({ rows: [], total: 0, page: 1, pageSize: 20 });
        if (url.pathname === "/api/validation-providers") {
            if (request.method() === "PUT") { version++; backup = request.postDataJSON().fallbackEnabled; return respond({ version }); }
            return respond(bank());
        }
        if (url.pathname === "/api/provider-services") return respond(catalog(url.searchParams.get("clientId")));
        if (url.pathname === "/api/provider-costs") {
            if (request.method() === "PUT") { cost = request.postDataJSON().unitCostUsd; return respond({ version: 2 }); }
            return respond({ clientId: url.searchParams.get("clientId"), startDate: url.searchParams.get("startDate"), endDate: url.searchParams.get("endDate"), rows: [{
                provider: "stp", service: "bank_validation", label: "STP · Banco", coverage: "observed", accepted: 2, uncertain: 1, notSent: 0, failed: 0, unpriced: 0, unattributed: 0, priced: 2,
                rate: { version: 1, unitCostUsd: cost, effectiveAt: "2026-11-01T12:00:00Z" }, estimatedCostUsd: 2 * cost, rateVersionsUsed: [1], saleRates: [], estimatedMarginUsd: null
            }], warnings: ["Importes estimados, no facturas."] });
        }
        return route.fulfill({ status: 404, headers, body: JSON.stringify({ success: false, message: "Ruta no esperada" }) });
    }
    if (url.origin === base) return route.continue();
    return route.abort();
});
const page = await context.newPage();
page.on("pageerror", error => errors.push(error.message));
const report = [];
const check = async (name, operation) => { await operation(); report.push(name); console.log("PASS", name); };
try {
    await check("sin comercio seleccionado no consulta políticas, historial, catálogo ni costos y mantiene formulario bloqueado", async () => {
        const before = requests.filter(call =>
            ["/api/validation-providers", "/api/validation-providers/history", "/api/provider-services", "/api/provider-costs"].includes(call.path)
        ).length;
        await page.goto(base + "/validation-providers.html");
        await page.locator("#providersTitle").waitFor();
        await page.getByText("Selecciona un comercio para consultar su configuración de proveedores.").waitFor();
        assert.equal(await page.locator("#providerSettings").evaluate(node => node.disabled), true);
        const after = requests.filter(call =>
            ["/api/validation-providers", "/api/validation-providers/history", "/api/provider-services", "/api/provider-costs"].includes(call.path)
        ).length;
        assert.equal(after, before);
        assert.deepEqual(errors, []);
    });
    await check("admin: catálogo, candidatos no activables, formulario bancario y costos", async () => {
        await page.goto(base + "/validation-providers.html?clientId=merchant-a");
        await page.getByText("STP · merchant-a", { exact: true }).first().waitFor();
        await page.getByText("STP · Banco", { exact: true }).waitFor();
        assert.match(await page.locator("#providerCatalogRows").innerText(), /AWS[\s\S]*Pendiente de integración/);
        assert.match(await page.locator("#providerCatalogRows").innerText(), /Adobe Sign[\s\S]*Pendiente de integración/);
        assert.equal(await page.locator("#providerCatalogRows input,#providerCatalogRows button,#providerCatalogRows select").count(), 0);
        assert.equal(await page.locator("#saveProviders").isEnabled(), true);
        assert.equal(await page.getByText("Guardar tarifa", { exact: true }).isVisible(), true);
        assert.match(await page.locator("#providerBillingLink").getAttribute("href"), /clientId=merchant-a/);
        assert.equal(await page.locator("#providerCostsLink").isVisible(), true);
        assert.equal(await page.locator(".providers__section-nav a").count(), 4);
        await page.screenshot({ path: path.join(output, "provider-services-admin.png"), fullPage: true, animations: "disabled" });
    });
    await check("admin: cambios bancarios recargan el catálogo y tarifas se consultan por el mismo comercio", async () => {
        await page.locator("#providerFallback").check();
        await page.locator("#providerChangeReason").fill("Cambio sintético para pruebas");
        await page.locator("#saveProviders").click();
        await page.getByText("Configuración bancaria: versión 4.", { exact: true }).waitFor();
        assert.match(await page.locator("#providerServiceRows").innerText(), /Validación bancaria[\s\S]*Verificamex/);
        assert.equal(requests.filter(call => call.path === "/api/validation-providers" && call.method === "PUT").at(-1).body.clientId, "merchant-a");
        await page.locator("#providerCostUnit-stp-bank_validation").fill("0.025");
        await page.getByText("Guardar tarifa", { exact: true }).click();
        await page.waitForFunction(() => document.querySelector("#providerCostUnit-stp-bank_validation")?.value === "0.025");
        assert.equal(requests.filter(call => call.path === "/api/provider-costs" && call.method === "PUT").at(-1).body.clientId, "merchant-a");
        await page.locator("#providerClientId").fill("merchant-b");
        assert.equal((await page.locator("#providerCatalogRows").innerText()).trim(), "");
        await page.locator("#reloadProviders").click();
        await page.getByText("STP · merchant-b", { exact: true }).first().waitFor();
        await page.getByText("STP · Banco", { exact: true }).waitFor();
        for (const endpoint of ["/api/provider-services", "/api/provider-costs", "/api/validation-providers"]) {
            assert.equal(new URLSearchParams(requests.filter(call => call.path === endpoint && call.method === "GET").at(-1).query).get("clientId"), "merchant-b");
        }
    });
    await check("auditor: consulta en móvil sin controles de escritura ni desbordamiento exterior", async () => {
        role = "auditor";
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(base + "/validation-providers.html?clientId=merchant-b");
        await page.getByText("STP · merchant-b", { exact: true }).first().waitFor();
        await page.getByText("STP · Banco", { exact: true }).waitFor();
        assert.equal(await page.locator("#providerSettings").evaluate(node => node.disabled), true);
        assert.equal(await page.locator("#stpEnabled").isDisabled(), true);
        assert.equal(await page.getByText("Guardar tarifa", { exact: true }).count(), 0);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), true);
        assert.equal(await page.locator("#providerCatalog .providers__table-container").first().evaluate(node => node.scrollWidth > node.clientWidth), true);
        await page.screenshot({ path: path.join(output, "provider-services-auditor-mobile.png"), fullPage: true, animations: "disabled" });
    });
    await check("sistemas: catálogo de lectura sin consulta de costos ni enlaces comerciales", async () => {
        role = "systems";
        const before = requests.filter(call => call.path === "/api/provider-costs").length;
        await page.goto(base + "/validation-providers.html?clientId=merchant-b");
        await page.getByText("STP · merchant-b", { exact: true }).first().waitFor();
        assert.equal(await page.locator("#providerCosts").isVisible(), false);
        assert.equal(await page.locator("#providerBillingLink").isVisible(), false);
        assert.equal(await page.locator("#providerCostsLink").isVisible(), false);
        assert.equal(requests.filter(call => call.path === "/api/provider-costs").length, before);
        assert.deepEqual(errors, []);
    });
    await check("fechas visuales DD/MM/AAAA, requests YYYY-MM-DD, relleno 1.5s y responsividad 320/360/768/1440", async () => {
        role = "admin";
        for (const width of [320, 360, 768, 1440]) {
            await page.setViewportSize({ width, height: 844 });
            await page.goto(base + "/validation-providers.html?clientId=merchant-a");
            await page.getByText("STP · merchant-a", { exact: true }).first().waitFor();
            await page.getByText("STP · Banco", { exact: true }).waitFor();
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), true, `overflow en ${width}px`);
            if (width === 1440) {
                const costStatus = await page.locator("#providerCosts [role='status']").innerText();
                assert.match(costStatus, /\d{2}\/\d{2}\/\d{4} a \d{2}\/\d{2}\/\d{4}/);
                const costReq = requests.filter(call => call.path === "/api/provider-costs" && call.method === "GET").at(-1);
                const qs = new URLSearchParams(costReq.query);
                assert.match(qs.get("startDate"), /^\d{4}-\d{2}-\d{2}$/);
                assert.match(qs.get("endDate"), /^\d{4}-\d{2}-\d{2}$/);
                const btnMeta = await page.locator("#saveProviders").evaluate(el => ({
                    iso: getComputedStyle(el).isolation,
                    z: getComputedStyle(el, "::after").zIndex,
                    dur: getComputedStyle(el, "::after").transitionDuration,
                    timing: getComputedStyle(el, "::after").transitionTimingFunction,
                }));
                assert.equal(btnMeta.iso, "isolate");
                assert.equal(btnMeta.z, "-1");
                assert.equal(btnMeta.dur, "1.5s");
                assert.equal(btnMeta.timing, "ease-in-out");
            }
        }
        assert.deepEqual(errors, []);
    });
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
    fs.writeFileSync(path.join(output, "provider-services-browser.json"), JSON.stringify({ passed: report, errors }, null, 2));
}
