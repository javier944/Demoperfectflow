/** Chromium contra Webpack y respuestas sintéticas (3 columnas identidad PLD + banco, sin costos internos). */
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
let idVersion = 1;
let idPrimary = "aws";
let idComplement = "verificamex";
let idFallback = true;
let idAwsEnabled = true;
let idVerEnabled = true;
let awsCaptureReady = true;
let idAssignments;
let failIdentityGet = null;
let revokedIdentityClient = null;
const pldEnabledFor = clientId => clientId !== "merchant-b" && clientId !== revokedIdentityClient;
const supportedServices = {
    ine_ocr_front: ["aws", "verificamex"], ine_ocr_back: ["aws", "verificamex"],
    face_comparison: ["aws", "verificamex"], face_liveness: ["aws"],
    ine_nominal: ["verificamex"], curp_renapo: ["verificamex"], fiscal_rfc_validation: ["verificamex"]
};
const policies = new Map();
let rejectNextStandalone = false;
const standalone = clientId => {
    if (!policies.has(clientId)) policies.set(clientId, { clientId, version: 0,
        services: Object.fromEntries(Object.entries(supportedServices).map(([name, choices]) =>
            [name, { enabled: false, primaryProvider: choices[0], fallbackProvider: null, timeoutSeconds: 20 }]))
    });
    return { policy: policies.get(clientId), supported: supportedServices,
        configured: Object.fromEntries(Object.entries(supportedServices).map(([name, choices]) =>
            [name, Object.fromEntries(choices.map(provider => [provider, name !== "face_liveness" || awsCaptureReady]))])),
        warnings: [] };
};
const user = () => ({ id: "507f1f77bcf86cd799439011", username: "operador", role, mfaEnabled: true, mfaEnrollmentRequired: false });
const params = () => ({ enabled: true, timeoutSeconds: 15, intervalSeconds: 60, observationMinutes: 5 });
const bank = () => ({ policy: { version, primaryProvider: "stp", fallbackEnabled: backup, providers: { stp: params(), verificamex: params() } }, configured: { stp: true, stpEnvironmentEnabled: true, verificamex: true } });
const identity = clientId => ({
    pldEnabled: pldEnabledFor(clientId),
    policy: {
        version: idVersion,
        primaryProvider: idPrimary,
        officialComplement: idComplement,
        serviceAssignments: idAssignments,
        fallbackEnabled: idFallback,
        providers: {
            aws: { enabled: idAwsEnabled, timeoutSeconds: 15 },
            verificamex: { enabled: idVerEnabled, timeoutSeconds: 15 }
        }
    },
    configured: { aws: true, awsCaptureReady, awsLivenessCaptureIntegrated: awsCaptureReady, awsRegion: "us-east-2", awsLivenessRegion: "us-east-1", awsLivenessRegionSupported: true, verificamex: true }
});
const catalog = clientId => ({
    catalog: [
        { id: "stp", name: `STP · ${clientId}`, status: "integrated", configured: true, active: true, capabilities: [{ id: "bank_validation", label: "Validación bancaria", integrated: true }] },
        { id: "verificamex", name: "Verificamex", status: "integrated", configured: true, active: true, capabilities: [{ id: "identity_pld", label: "Identidad PLD", integrated: true }] },
        { id: "aws", name: "Amazon AWS", status: "integrated", configured: awsCaptureReady, activatable: awsCaptureReady, captureIntegrated: awsCaptureReady, active: idAwsEnabled && awsCaptureReady, capabilities: [{ id: "aws_face_liveness", label: "Face Liveness", integrated: true }] },
        { id: "adobe-sign", name: "Adobe Sign", status: "candidate", configured: false, active: false, capabilities: [{ id: "electronic_signature", label: "Firma electrónica", integrated: false }] }
    ],
    services: [
        { id: "bank_validation", label: "Validación bancaria", required: true, primaryProvider: "stp", complementaryProviders: [], fallbackProvider: backup ? "verificamex" : null, enabled: true, configured: true, editable: true, reason: "Política vigente" },
        { id: "identity_pld", label: "Identidad PLD", required: pldEnabledFor(clientId), primaryProvider: idPrimary, complementaryProviders: idComplement === "verificamex" ? ["verificamex", "gridfs"] : ["gridfs"], fallbackProvider: idFallback ? (idPrimary === "aws" ? "verificamex" : "aws") : null, enabled: pldEnabledFor(clientId), configured: true, editable: pldEnabledFor(clientId), reason: pldEnabledFor(clientId) ? "Flujo configurable" : "PLD desactivado por comercio" },
        { id: "electronic_signature", label: "Firma electrónica", required: false, primaryProvider: null, complementaryProviders: [], fallbackProvider: null, enabled: false, configured: false, editable: false, reason: "Sin integración" }
    ],
    warnings: [{ code: "SIGNATURE_PENDING", message: "Firma electrónica pendiente" }], configurationVersion: version, identityConfigurationVersion: idVersion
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
        if (url.pathname === "/api/identity-providers/history") return respond({ rows: [{ previousVersion: 0, version: idVersion, operatorName: "operador", operatorRole: "admin", operatorId: "1", date: "2026-12-03", time: "10:00:00", timeZone: "America/Monterrey", reason: "Configuración inicial híbrida", changes: ["primaryProvider"], before: {}, after: {}, changeId: "chg-1", changedAt: "2026-12-03T16:00:00.000Z" }], total: 1, page: 1, pageSize: 20 });
        if (url.pathname === "/api/identity-providers") {
            if (request.method() === "PUT") {
                if (!pldEnabledFor(url.searchParams.get("clientId"))) return route.fulfill({
                    status: 403, headers, body: JSON.stringify({ success: false, code: "PLD_CONFIGURATION_DISABLED", message: "PLD desactivado para esta empresa." })
                });
                const body = request.postDataJSON();
                idVersion++;
                idPrimary = body.primaryProvider;
                idComplement = body.officialComplement;
                idFallback = body.fallbackEnabled;
                idAssignments = body.serviceAssignments;
                idAwsEnabled = body.providers.aws.enabled;
                idVerEnabled = body.providers.verificamex.enabled;
                return respond({ version: idVersion });
            }
            const clientId = url.searchParams.get("clientId");
            if (failIdentityGet === clientId) return route.fulfill({
                status: 503, headers, body: JSON.stringify({ success: false, message: "No fue posible consultar PLD." })
            });
            return respond(identity(clientId));
        }
        if (url.pathname === "/api/identity-services") {
            const clientId = url.searchParams.get("clientId");
            if (request.method() === "PUT") {
                const body = request.postDataJSON();
                if (rejectNextStandalone) {
                    rejectNextStandalone = false;
                    return route.fulfill({ status: 409, headers, body: JSON.stringify({ success: false, message: "La configuración cambió. Recarga antes de guardar." }) });
                }
                assert.equal(body.clientId, clientId);
                assert.equal(body.expectedVersion, standalone(clientId).policy.version);
                policies.set(clientId, { clientId, version: body.expectedVersion + 1, services: body.services });
            }
            return respond(standalone(clientId));
        }
        if (url.pathname === "/api/provider-services") return respond(catalog(url.searchParams.get("clientId")));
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
    await check("sin comercio seleccionado no consulta políticas, historial ni catálogo y mantiene ambos formularios bloqueados", async () => {
        const before = requests.filter(call =>
            ["/api/validation-providers", "/api/validation-providers/history", "/api/identity-providers", "/api/identity-providers/history", "/api/provider-services", "/api/provider-costs", "/api/identity-services"].includes(call.path)
        ).length;
        await page.goto(base + "/validation-providers.html");
        await page.locator("#providersTitle").waitFor();
        await page.getByText("Selecciona un comercio para comenzar.", { exact: true }).waitFor();
        assert.equal(await page.locator("#providerSettings").evaluate(node => node.disabled), true);
        assert.equal(await page.locator("#identityProviderSettings").evaluate(node => node.disabled), true);
        const after = requests.filter(call =>
            ["/api/validation-providers", "/api/validation-providers/history", "/api/identity-providers", "/api/identity-providers/history", "/api/provider-services", "/api/provider-costs", "/api/identity-services"].includes(call.path)
        ).length;
        assert.equal(after, before);
        assert.deepEqual(errors, []);
    });
    await check("admin: catálogo, 3 columnas identidad PLD + banco, sin costos internos y sin umbrales", async () => {
        await page.goto(base + "/validation-providers.html?clientId=merchant-a");
        await page.getByText("STP · merchant-a", { exact: true }).first().waitFor();
        assert.match(await page.locator("#providerCatalogRows").innerText(), /Amazon AWS[\s\S]*Activo · configuración local/);
        assert.match(await page.locator("#providerCatalogRows").innerText(), /Adobe Sign[\s\S]*Pendiente de integración/);
        assert.equal(await page.locator("#providerCatalogRows input,#providerCatalogRows button,#providerCatalogRows select").count(), 0);
        assert.equal(await page.locator("#providerCosts").count(), 0);
        assert.equal(await page.locator("#providerCostsLink").count(), 0);
        assert.equal(await page.locator("#awsIdentityInputs input").count(), 1);
        assert.equal(await page.locator("#verificamexIdentityInputs input").count(), 1);
        assert.equal(await page.locator("#saveIdentityProviders").isEnabled(), true);
        assert.equal(await page.locator("#saveProviders").isEnabled(), true);
        assert.match(await page.locator("#providerBillingLink").getAttribute("href"), /clientId=merchant-a/);
        assert.equal(await page.locator(".providers__section-nav a").count(), 5);
        assert.equal(await page.locator("#providerCatalog").isVisible(), true);
        assert.equal(await page.locator("#providerIdentityPanel").isVisible(), false);
        await page.screenshot({ path: path.join(output, "provider-services-admin.png"), fullPage: true, animations: "disabled" });
        const count = requests.length;
        await page.locator("#providerIdentityTab").click();
        assert.equal(await page.locator("#providerIdentityPanel").isVisible(), true);
        assert.equal(await page.locator("#providerCatalog").isVisible(), false);
        assert.match(await page.locator("#identityCoverageTitle").innerText(), /Controles previstos · evidencia pendiente/);
        await page.screenshot({ path: path.join(output, "provider-identity-admin.png"), fullPage: true, animations: "disabled" });
        const grid = await page.locator("#providerIdentityPanel .providers__grid").evaluate(node => ({ align: getComputedStyle(node).alignItems, width: node.getBoundingClientRect().width, coverage: node.querySelector("#identityCoverageBox").getBoundingClientRect().width }));
        assert.equal(grid.align, "start");
        assert.ok(Math.abs(grid.width - grid.coverage) < 2);
        await page.locator("#identityChangeReason").fill("Motivo temporal en el borrador");
        await page.locator("#providerBankTab").click();
        await page.screenshot({ path: path.join(output, "provider-bank-admin.png"), fullPage: true, animations: "disabled" });
        await page.locator("#providerAuditTab").click();
        assert.equal(await page.locator("#providerAuditPanel").isVisible(), true);
        await page.screenshot({ path: path.join(output, "provider-history-admin.png"), fullPage: true, animations: "disabled" });
        await page.locator("#providerAuditTab").press("Home");
        assert.equal(await page.locator("#providerCatalogTab").getAttribute("aria-selected"), "true");
        await page.locator("#providerIdentityTab").click();
        assert.equal(await page.locator("#identityChangeReason").inputValue(), "Motivo temporal en el borrador");
        assert.equal(requests.length, count);
    });
    await check("admin: bloquea coberturas inválidas y guarda políticas válidas de identidad + bancaria por comercio", async () => {
        await page.locator("#verificamexIdentityEnabled").uncheck();
        assert.match(await page.locator("#identityCoverageTitle").innerText(), /Cobertura incompleta/);
        assert.match(await page.locator("#identityCoverageList").innerText(), /INE \(Lista Nominal\)/);
        assert.match(await page.locator("#identityCoverageList").innerText(), /CURP \(RENAPO\)/);
        assert.equal(await page.locator("#saveIdentityProviders").isDisabled(), true);
        assert.equal(requests.filter(call => call.path === "/api/identity-providers" && call.method === "PUT").length, 0);
        await page.locator("#verificamexIdentityEnabled").check();
        assert.equal(await page.locator("#identityAssignmentRows select").count(), 6);
        await page.locator("#identityAssignment_ine_nominal").selectOption("none");
        assert.equal(await page.locator("#saveIdentityProviders").isDisabled(), true);
        await page.locator("#identityAssignment_ine_nominal").selectOption("aws");
        assert.equal(await page.locator("#saveIdentityProviders").isDisabled(), true);
        assert.match(await page.locator("#identityCoverageList").innerText(), /Amazon AWS no realiza esta comprobación oficial/);
        await page.locator("#identityAssignment_ine_nominal").selectOption("verificamex");
        await page.locator("#identityAssignment_face_comparison").selectOption("verificamex");
        assert.equal(await page.locator("#saveIdentityProviders").isDisabled(), true);
        await page.locator("#identityAssignment_face_comparison").selectOption("aws");
        assert.equal(await page.locator("#saveIdentityProviders").isEnabled(), true);
        // Verificamex es integral, y AWS no puede suplir su comprobación oficial.
        await page.locator("#identityFallback").check();
        await page.locator("#identityPrimaryProvider").selectOption("verificamex");
        assert.equal(await page.locator("#saveIdentityProviders").isDisabled(), true);
        assert.match(await page.locator("#identityCoverageList").innerText(), /AWS no sustituye a Verificamex/);
        await page.locator("#identityFallback").uncheck();
        assert.equal(await page.locator("#saveIdentityProviders").isEnabled(), true);
        await page.locator("#identityChangeReason").fill("Operar con Verificamex integral");
        await page.locator("#saveIdentityProviders").click();
        await page.getByText(/Versión 2\./).first().waitFor();
        assert.equal(requests.filter(call => call.path === "/api/identity-providers" && call.method === "PUT").at(-1).body.clientId, "merchant-a");
        const sentIdentity = requests.filter(call => call.path === "/api/identity-providers" && call.method === "PUT").at(-1).body;
        assert.equal(sentIdentity.officialComplement, "verificamex");
        assert.deepEqual(sentIdentity.serviceAssignments, {
            ine_ocr_front: "verificamex", ine_ocr_back: "verificamex", face_comparison: "verificamex",
            face_liveness: "verificamex", ine_nominal: "verificamex", curp_renapo: "verificamex"
        });

        await page.locator("#providerBankTab").click();
        await page.locator("#providerFallback").check();
        await page.locator("#providerChangeReason").fill("Cambio sintético bancario para pruebas");
        await page.locator("#saveProviders").click();
        await page.locator("#providerFeedback").getByText(/Versión 4\./).waitFor();
        await page.locator("#providerCatalogTab").click();
        await page.getByText(/Configuración bancaria: versión 4\./).waitFor();
        assert.match(await page.locator("#providerServiceRows").innerText(), /Validación bancaria[\s\S]*Verificamex/);
        assert.equal(requests.filter(call => call.path === "/api/validation-providers" && call.method === "PUT").at(-1).body.clientId, "merchant-a");

        await page.locator("#providerClientId").fill("merchant-b");
        assert.equal((await page.locator("#providerCatalogRows").innerText()).trim(), "");
        await page.locator("#reloadProviders").click();
        await page.getByText("STP · merchant-b", { exact: true }).first().waitFor();
        for (const endpoint of ["/api/provider-services", "/api/identity-providers", "/api/validation-providers"]) {
            assert.equal(new URLSearchParams(requests.filter(call => call.path === endpoint && call.method === "GET").at(-1).query).get("clientId"), "merchant-b");
        }
        assert.equal(requests.filter(call => call.path === "/api/provider-costs").length, 0);
    });
    await check("auditor: consulta en móvil sin controles de escritura ni desbordamiento exterior", async () => {
        role = "auditor";
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(base + "/validation-providers.html?clientId=merchant-b");
        await page.getByText("STP · merchant-b", { exact: true }).first().waitFor();
        assert.equal(await page.locator("#providerSettings").evaluate(node => node.disabled), true);
        assert.equal(await page.locator("#identityProviderSettings").evaluate(node => node.disabled), true);
        assert.equal(await page.locator("#stpEnabled").isDisabled(), true);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), true);
        const mobileTable = await page.locator("#providerCatalogRows").evaluate(node => ({
            display: getComputedStyle(node).display,
            labels: [...node.querySelectorAll("td[data-label]")].every(cell => getComputedStyle(cell, "::before").content !== "none"),
            width: node.getBoundingClientRect().width,
            page: innerWidth,
        }));
        assert.equal(mobileTable.display, "grid");
        assert.equal(mobileTable.labels, true);
        assert.ok(mobileTable.width < mobileTable.page);
        await page.screenshot({ path: path.join(output, "provider-services-auditor-mobile.png"), fullPage: true, animations: "disabled" });
        await page.locator("#providerIdentityTab").click();
        assert.equal(await page.locator("#identitySavePanel").isVisible(), false);
        await page.screenshot({ path: path.join(output, "provider-identity-auditor-mobile.png"), fullPage: true, animations: "disabled" });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), true);
        await page.locator("#providerBankTab").click();
        assert.equal(await page.locator("#bankSavePanel").isVisible(), false);
        await page.locator("#providerAuditTab").click();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), true);
    });
    await check("sistemas: catálogo e identidad en solo lectura sin enlaces comerciales", async () => {
        role = "systems";
        await page.goto(base + "/validation-providers.html?clientId=merchant-b");
        await page.getByText("STP · merchant-b", { exact: true }).first().waitFor();
        assert.equal(await page.locator("#providerBillingLink").isVisible(), false);
        assert.equal(requests.filter(call => call.path === "/api/provider-costs").length, 0);
        assert.deepEqual(errors, []);
    });
    await check("captura AWS pendiente: vista histórica y no activable, sin enviar una nueva política", async () => {
        role = "admin";
        awsCaptureReady = false;
        idAssignments = undefined;
        idAwsEnabled = true;
        idVerEnabled = true;
        idPrimary = "aws";
        idComplement = "verificamex";
        idFallback = true;
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto(base + "/validation-providers.html?clientId=merchant-a#providerIdentityTitle");
        await page.getByText(/No habilitable para nuevas validaciones/).waitFor();
        assert.equal(await page.locator("#providerIdentityPanel").isVisible(), true);
        assert.equal(await page.locator("#awsIdentityEnabled").isChecked(), true);
        assert.match(await page.locator("#awsIdentityEnabledLabel").innerText(), /no apto/);
        assert.equal(await page.locator("#saveIdentityProviders").isDisabled(), true);
        assert.match(await page.locator("#identityCoverageTitle").innerText(), /Cobertura incompleta/);
        await page.screenshot({ path: path.join(output, "provider-identity-aws-pending.png"), fullPage: true, animations: "disabled" });
        await page.locator("#providerCatalogTab").click();
        assert.match(await page.locator("#providerCatalogRows").innerText(), /captura pendiente/);
        await page.locator("#providerIdentityTab").click();
        await page.locator("#awsIdentityEnabled").uncheck();
        assert.equal(await page.locator("#awsIdentityEnabled").isDisabled(), true);
        assert.equal(await page.locator("#identityPrimaryProvider").inputValue(), "verificamex");
        assert.equal(await page.locator("#saveIdentityProviders").isEnabled(), true);
        assert.equal(requests.filter(call => call.method === "PUT").length, 2);
        awsCaptureReady = true;
    });
    await check("servicios independientes: comercio, OCR sin PLD, soporte y versión, reintento sin duplicar, auditor móvil", async () => {
        role = "admin";
        awsCaptureReady = true;
        await page.goto(base + "/validation-providers.html?clientId=merchant-a#providerIndependentTitle");
        await page.getByText("Comercio merchant-a · Versión 0", { exact: true }).waitFor();
        assert.equal(await page.locator("#providerIndependentPanel").isVisible(), true);
        assert.equal(await page.locator("#independentServicesRows tr").count(), 7);
        const front = page.getByRole("checkbox", { name: "Habilitar OCR frontal del INE" });
        const back = page.getByRole("checkbox", { name: "Habilitar OCR reverso del INE" });
        const live = page.getByRole("checkbox", { name: "Habilitar Prueba de vida" });
        const fallback = page.getByRole("combobox", { name: "Respaldo de OCR frontal del INE" });
        await front.check();
        assert.equal(await back.isChecked(), false);
        assert.equal(await live.isChecked(), false);
        await fallback.selectOption("verificamex");
        await live.check();
        assert.equal(await page.getByRole("combobox", { name: "Respaldo de Prueba de vida" }).isDisabled(), true);
        assert.deepEqual(await page.getByRole("combobox", { name: "Proveedor principal de Prueba de vida" }).locator("option").allTextContents(), ["Amazon AWS"]);
        await live.uncheck();
        await page.locator("#independentServicesReason").fill("Contratación exclusiva de OCR frontal");
        rejectNextStandalone = true;
        await page.locator("#independentServicesSave").click();
        await page.getByText("La configuración cambió. Recarga antes de guardar.", { exact: true }).waitFor();
        const first = requests.filter(call => call.path === "/api/identity-services" && call.method === "PUT").at(-1).body;
        await page.locator("#independentServicesSave").click();
        await page.getByText("Configuración guardada · Versión 1.", { exact: true }).waitFor();
        const second = requests.filter(call => call.path === "/api/identity-services" && call.method === "PUT").at(-1).body;
        assert.equal(second.changeId, first.changeId);
        assert.equal(second.expectedVersion, 0);
        assert.equal(second.services.ine_ocr_front.enabled, true);
        assert.equal(second.services.face_liveness.enabled, false);
        assert.equal(second.services.ine_ocr_back.enabled, false);
        assert.equal(requests.filter(call => call.path === "/api/identity-providers" && call.method === "PUT").length, 1);
        await page.locator("#providerClientId").fill("merchant-b");
        assert.equal(await page.locator("#independentServicesForm").isVisible(), false);
        await page.locator("#reloadProviders").click();
        await page.getByText("Comercio merchant-b · Versión 0", { exact: true }).waitFor();
        assert.equal(await page.getByRole("checkbox", { name: "Habilitar OCR frontal del INE" }).isChecked(), false);
        role = "auditor";
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(base + "/validation-providers.html?clientId=merchant-a&qa=auditor#providerIndependentTitle");
        await page.getByText("Comercio merchant-a · Versión 1 · Solo lectura", { exact: true }).waitFor();
        assert.equal(await page.locator("#independentServicesSavePanel").isVisible(), false);
        assert.equal(await page.getByRole("checkbox", { name: "Habilitar OCR frontal del INE" }).isDisabled(), true);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), true);
        assert.equal(await page.locator("#independentServicesRows").evaluate(node =>
            [...node.querySelectorAll("td")].every(cell => getComputedStyle(cell, "::before").content !== "none")), true);
        await page.screenshot({ path: path.join(output, "provider-independent-auditor-mobile.png"), fullPage: true, animations: "disabled" });
    });
    await check("fechas visuales DD/MM/AAAA, relleno 1.5s y responsividad 320/360/768/1440", async () => {
        role = "admin";
        for (const width of [320, 360, 768, 1440]) {
            await page.setViewportSize({ width, height: 844 });
            await page.goto(base + "/validation-providers.html?clientId=merchant-a");
            await page.getByText("STP · merchant-a", { exact: true }).first().waitFor();
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), true, "desborde catálogo " + width);
            for (const [tab, panel] of [["providerIndependentTab","providerIndependentPanel"],["providerIdentityTab","providerIdentityPanel"],["providerBankTab","providerBankPanel"],["providerAuditTab","providerAuditPanel"]]) {
                await page.locator("#" + tab).click();
                assert.equal(await page.locator("#" + panel).isVisible(), true);
                assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), true, "desborde " + panel + " " + width);
            }
            if (width === 1440) {
                const auditText = await page.locator("#identityAuditRows").innerText();
                assert.match(auditText, /03\/12\/2026/);
                await page.locator("#providerIdentityTab").click();
                const btnMeta = await page.locator("#saveIdentityProviders").evaluate(el => ({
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
    await check("PLD por comercio: desactiva solo la configuración integral, conserva historial y no acepta guardados indirectos", async () => {
        role = "admin";
        awsCaptureReady = true;
        idAwsEnabled = true;
        idVerEnabled = true;
        idPrimary = "aws";
        idComplement = "verificamex";
        idAssignments = undefined;
        idFallback = true;
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.goto(base + "/validation-providers.html?clientId=merchant-a#providerIdentityTitle");
        const select = page.locator("#providerClientId");
        const identityTab = page.locator("#providerIdentityTab");
        const identityFields = page.locator("#identityProviderSettings");
        const identitySaves = () => requests.filter(call => call.path === "/api/identity-providers" && call.method === "PUT").length;
        const waitClient = clientId => page.getByText("Comercio consultado: " + clientId, { exact: true }).waitFor();
        await waitClient("merchant-a");
        assert.equal(await identityFields.evaluate(node => node.disabled), false);
        assert.equal(await page.locator("#saveIdentityProviders").isEnabled(), true);
        assert.equal((await identityTab.innerText()).trim(), "Identidad PLD");
        const beforeIdentitySaves = identitySaves();

        await select.fill("merchant-b");
        assert.equal(await identityFields.evaluate(node => node.disabled), true, "no se hereda la edición de A durante la selección");
        await page.locator("#reloadProviders").click();
        await waitClient("merchant-b");
        assert.equal(await identityFields.evaluate(node => node.disabled), true);
        assert.equal((await identityTab.innerText()).trim(), "Identidad PLD · desactivado");
        assert.equal(await page.locator("#identityPldNotice").isVisible(), true);
        assert.equal(await page.locator("#saveIdentityProviders").isDisabled(), true);
        assert.equal(await identityFields.locator("input,select,textarea,button").evaluateAll(nodes =>
            nodes.every(node => node.matches(":disabled"))), true);
        await page.locator("#identityProvidersForm").evaluate(form => {
            form.querySelector("#identityChangeReason").value = "No se debe enviar mientras PLD está desactivado";
            form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        });
        await page.waitForTimeout(250);
        assert.equal(identitySaves(), beforeIdentitySaves, "submit no debe hacer PUT");

        await page.locator("#providerIndependentTab").click();
        assert.equal(await page.getByRole("checkbox", { name: "Habilitar OCR frontal del INE" }).isEnabled(), true);
        await page.getByRole("checkbox", { name: "Habilitar OCR frontal del INE" }).check();
        await page.locator("#independentServicesReason").fill("OCR independiente aun con PLD desactivado");
        await page.locator("#independentServicesSave").click();
        await page.getByText("Configuración guardada · Versión 1.", { exact: true }).waitFor();
        assert.equal(policies.get("merchant-b").services.ine_ocr_front.enabled, true);
        assert.equal(identitySaves(), beforeIdentitySaves);

        await page.locator("#providerAuditTab").click();
        assert.equal(await page.locator("#providerAuditPanel").isVisible(), true);
        assert.match(await page.locator("#identityAuditRows").innerText(), /Configuración inicial híbrida/);

        await page.locator("#providerBankTab").click();
        assert.equal(await page.locator("#providerSettings").evaluate(node => node.disabled), false);
        assert.equal(await page.locator("#saveProviders").isEnabled(), true);
        await page.locator("#providerFallback").setChecked(!backup);
        await page.locator("#providerChangeReason").fill("Cambio bancario con PLD desactivado");
        const nextVersion = version + 1;
        await page.locator("#saveProviders").click();
        await page.locator("#providerFeedback").getByText(new RegExp("Versión " + nextVersion + "[.]")).waitFor();
        await page.waitForFunction(() => !document.querySelector("#reloadProviders").disabled);
        assert.equal(requests.filter(call => call.path === "/api/validation-providers" && call.method === "PUT").at(-1).body.clientId, "merchant-b");
        await identityTab.click();
        assert.equal(await identityFields.evaluate(node => node.disabled), true, "guardar banco no debe reactivar PLD");
        assert.equal(identitySaves(), beforeIdentitySaves);

        await select.fill("merchant-a");
        await page.locator("#reloadProviders").click();
        await waitClient("merchant-a");
        assert.equal(await identityFields.evaluate(node => node.disabled), false);
        assert.equal((await identityTab.innerText()).trim(), "Identidad PLD");
        assert.equal(await page.locator("#saveIdentityProviders").isEnabled(), true);

        // Fallo de consulta: no conserva el estado editable de A ni permite guardar B.
        failIdentityGet = "merchant-b";
        await select.fill("merchant-b");
        await page.locator("#reloadProviders").click();
        await page.getByText(/No se cargó la política de identidad PLD/).waitFor();
        assert.equal(await identityFields.evaluate(node => node.disabled), true);
        assert.equal(await page.locator("#saveIdentityProviders").isDisabled(), true);
        assert.equal(identitySaves(), beforeIdentitySaves);
        failIdentityGet = null;

        // La política puede cambiar después del GET. Un 403 debe refrescar y bloquear la edición.
        await page.goto(base + "/validation-providers.html?clientId=merchant-a&qa=revoked#providerIdentityTitle");
        await waitClient("merchant-a");
        assert.equal(await identityFields.evaluate(node => node.disabled), false);
        await page.locator("#identityChangeReason").fill("Cambio preparado antes de que PLD se desactive");
        const previousIdentityVersion = idVersion;
        revokedIdentityClient = "merchant-a";
        await page.locator("#saveIdentityProviders").click();
        await page.waitForFunction(() => document.querySelector("#providerIdentityTab").textContent.trim() === "Identidad PLD · desactivado");
        await page.waitForFunction(() => !document.querySelector("#reloadProviders").disabled);
        assert.equal(await identityFields.evaluate(node => node.disabled), true);
        assert.equal(await page.locator("#identityPldNotice").isVisible(), true);
        assert.equal(identitySaves(), beforeIdentitySaves + 1);
        assert.equal(idVersion, previousIdentityVersion, "el PUT rechazado no modifica política");
        assert.equal(await page.locator("#providerSettings").evaluate(node => node.disabled), false);
        revokedIdentityClient = null;
        assert.deepEqual(errors, []);
    });
} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
    fs.writeFileSync(path.join(output, "provider-services-browser.json"), JSON.stringify({ passed: report, errors }, null, 2));
}
