/** Navegador real con API sintética: nunca inicia backends ni consulta credenciales o bases de datos. */
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
let playwright;
try { playwright = require("playwright"); }
catch { playwright = require(path.join(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES || "", "playwright")); }
const frontend = fileURLToPath(new URL("..", import.meta.url));
const project = path.basename(path.dirname(frontend));
const dist = path.join(frontend, "dist");
const output = path.join(frontend, "tests/results");
fs.mkdirSync(output, { recursive: true });
const server = http.createServer((request, response) => {
    try {
        const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
        const file = path.resolve(dist, "." + pathname);
        if (!file.startsWith(dist + path.sep)) throw new Error("Ruta inválida");
        response.setHeader("Content-Type", { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[path.extname(file)] || "application/octet-stream");
        response.end(fs.readFileSync(file));
    } catch { response.writeHead(404); response.end("No encontrado"); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await playwright.chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || "/usr/bin/chromium", args: ["--no-sandbox"] });
const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 900 } });
const requests = [];
const errors = [];
let mode = "normal";
let role = "admin";
const identityFlags = { ine_ocr_front: false, ine_ocr_back: false, face_liveness: false,
    face_comparison: false, ine_nominal: false, curp_renapo: false };
let expectedRiskSettings = null;
let pldPolicy = { version: 1, settings: { pldEnabled: false, currency: "MXN", pldWithdrawalNumber: 2, pldAccumulatedAmount: 1000,
    pldPrivacyNoticeVersion: "", withdrawalIdentityEnabled: false, withdrawalIdentityServices: { ...identityFlags },
    withdrawalIdentityNumber: 1, withdrawalIdentityAccumulatedAmount: 0, withdrawalIdentityValidityDays: 0,
    withdrawalIdentityAutoReplaceFromOcr: false, identityMatchMode: "balanced" },
    pldIdentityEnabled: true, withdrawalIdentityAvailability: {
        ine_ocr_front: { contracted: true, available: true, primaryProvider: "aws" },
        ine_ocr_back: { contracted: false, available: false },
        face_liveness: { contracted: true, available: true, primaryProvider: "aws" },
        face_comparison: { contracted: true, available: true, primaryProvider: "aws" },
        ine_nominal: { contracted: false, available: false },
        curp_renapo: { contracted: true, available: false }
    } };
let documents = 0;
const user = () => ({ id: "507f1f77bcf86cd799439011", username: "operador", role, mfaEnabled: true, mfaEnrollmentRequired: false });
const alert = { _id: "aaaaaaaaaaaaaaaaaaaaaaaa", clientId: "1", websiteUsernameId: "usuario-B", sessionId: "retiro-B", type: "withdrawal", state: "open", createdAt: "2026-11-04T16:00:00Z", evaluation: { action: "review", score: 50, rules: [{ label: "Monto inusual", state: "triggered", points: 20, explanation: "Superó el umbral configurado." }] } };
const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,POST,PUT,PATCH,OPTIONS", "content-type": "application/json" };
await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) {
        if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
        requests.push({ path: url.pathname, query: url.search, method: request.method() });
        const respond = (data, code = "OK") => route.fulfill({ status: 200, headers, body: JSON.stringify({ success: true, code, data }) });
        if (url.pathname === "/api/auth/ready") return respond({ ready: true }, "AUTH_READY");
        if (url.pathname === "/api/auth/login") return respond({ token: "synthetic-token", user: user() }, "SIGNED_IN");
        if (url.pathname === "/api/auth/me") return respond({ user: user() });
        if (url.pathname === "/api/auth/logout") return respond({});
        if (url.pathname === "/api/risk/policy") {
            if (request.method() === "PUT") {
                const body = request.postDataJSON();
                assert.equal(body.version, pldPolicy.version);
                assert.deepEqual(body.settings, expectedRiskSettings || { ...pldPolicy.settings, pldEnabled: !pldPolicy.settings.pldEnabled });
                pldPolicy = { ...pldPolicy, version: pldPolicy.version + 1, settings: body.settings };
            }
            return respond(pldPolicy);
        }
        if (url.pathname === "/api/pld/identity-sessions") return respond({rows:[],total:0,limit:30,page:1});
        if (url.pathname === "/api/pld/expedients") {
            const all = [{websiteUsernameId:"pld-fixture-aprobado",identityVerified:true},{websiteUsernameId:"pld-fixture-pendiente",identityVerified:false}];
            const filter = url.searchParams.get("identityStatus") || "all";
            const rows = all.filter(row => filter === "all" || row.identityVerified === (filter === "verified"));
            return respond({rows,total:rows.length,limit:30,page:1});
        }
        if (url.pathname === "/api/reports/dashboard") return respond({ totals: { deposits: 3, verified: 2, withdrawals: 2, approvedWithdrawals: 1, reviews: 1, rejected: 0, billableEvents: 4, billedEvents: 1 }, daily: [{ date: "2026-11-04", deposits: 3, verified: 2, withdrawals: 2, billableEvents: 4 }] });
        if (url.pathname === "/api/risk/alerts") return respond({ rows: [alert], total: 1, open: 1, page: 1, limit: 20 });
        if (url.pathname === "/api/billing/account") return respond({ nextClosingDate: "2026-12-01", automaticClosingEnabled: true });
        if (url.pathname === "/api/reports/clients/export") return route.fulfill({ status: 200, headers: { ...headers, "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }, body: Buffer.from("synthetic-excel-download") });
        if (url.pathname === "/api/reports/clients") {
            if (mode === "clients-fail") return route.fulfill({ status: 503, headers, body: JSON.stringify({ success: false, code: "REPORT_UNAVAILABLE", message: "La consulta está temporalmente fuera de servicio." }) });
            const page = Number(url.searchParams.get("page") || 1);
            const rows = page === 1 ? [
                { clientId: "1", websiteUsernameId: "usuario-A", customerName: '<img src=x onerror="window.injected=true">', depositsTotal: 100, withdrawalsRequestedTotal: "25.00", withdrawalsPendingTotal: "0.00", withdrawalsApprovedTotal: 25, withdrawalsRejectedTotal: 0, withdrawalsTotal: 0, operationalBalance: "75.00 MXN", officialBalance: 0, webSiteKycStatus: "verified", createdAt: "2026-11-02T12:00:00Z" },
                { clientId: "1", websiteUsernameId: "usuario-B", customerName: "Cliente sin saldo oficial", depositsTotal: 25, withdrawalsRequestedTotal: 10, withdrawalsPendingTotal: 0, withdrawalsApprovedTotal: 10, withdrawalsRejectedTotal: 0, withdrawalsTotal: 0, operationalBalance: null, officialBalance: null, balanceMessage: "El comercio no proporciona el saldo oficial.", webSiteKycStatus: "pending" },
            ] : [{ clientId: "1", websiteUsernameId: "usuario-C", customerName: "Página dos", depositsTotal: 7, withdrawalsTotal: 0, officialBalance: 7 }];
            return respond({ rows, total: 31, page, limit: 30 });
        }
        if (url.pathname === "/api/reports/withdrawals") return respond({ rows: [
            { clientId: "1", websiteUsernameId: "usuario-A", sessionId: "retiro-A", amount: 125, status: "approved", alerts: [] },
            { clientId: "1", websiteUsernameId: "usuario-B", sessionId: "retiro-B", amount: 275, status: "review", alerts: [alert] },
        ], total: 2, page: 1, limit: 30 });
        if (url.pathname === "/api/risk/withdrawals") return respond({ rows: [], total: 0, limit: 20, missingAmounts: 0, totals: { requested: 0, pending: 0, rejected: 0, paid: 0 } });
        if (["/api/reports/validations", "/api/reports/manual_verifications"].includes(url.pathname)) return respond({ rows: [{ _id: "verification-1", clientId: "1", websiteUsernameId: "usuario-A", source: "manual", status: "pending", createdDate: "2026-11-02" }], total: 1, limit: 30 });
        return respond({ rows: [], total: 0, page: 1, limit: 30 });
    }
    if (url.origin === base) { if (request.isNavigationRequest()) documents += 1; return route.continue(); }
    return route.abort();
});
const page = await context.newPage();
page.on("pageerror", error => errors.push(error.message));
const results = [];
async function check(name, operation) {
    try { await operation(); results.push({ name, status: "passed" }); console.log("PASS", name); }
    catch (error) { results.push({ name, status: "failed", error: error.message }); console.log("FAIL", name, error.message); }
}
const query = "startDate=2026-11-01&endDate=2026-11-10";
try {
    await check("login abre el HTML de dashboard y carga indicadores", async () => {
        await page.goto(base + "/index.html");
        await page.locator("#username").fill("operador");
        await page.locator("#password").fill("synthetic-password");
        await Promise.all([page.waitForURL("**/dashboard.html"), page.locator("#loginButton").click()]);
        await page.locator("#dashboardStatus").filter({ hasText: "Indicadores actualizados" }).waitFor();
        assert.equal(await page.locator("#depositsCard .kpi__value").innerText(), "3");
        assert.equal(await page.locator("#dashboardAlerts .live-monitor__plot").count(), 1);
    });
    await check("PLD distingue clientes verificados y no verificados desde sus botones", async () => {
        await page.goto(base + "/risk-rules.html");
        const pldCard = page.locator(".risk-rule-card").filter({hasText:"Identificación y expediente PLD"});
        const list = pldCard.locator(".pld-customer-list");
        await pldCard.getByText(/Activa PLD y guarda la política/).waitFor();
        const initialRequests = requests.filter(item => item.path === "/api/pld/expedients").length;
        assert.equal(await pldCard.getByRole("button", {name:"Clientes verificados",exact:true}).count(), 0);
        await page.getByRole("button", {name:"Activar PLD",exact:true}).click();
        assert.equal(await pldCard.getByRole("button", {name:"Clientes verificados",exact:true}).count(), 0);
        assert.equal(requests.filter(item => item.path === "/api/pld/expedients").length, initialRequests);
        await page.getByRole("button", {name:"Guardar parámetros de identidad",exact:true}).click();
        await page.getByRole("button", {name:"Aceptar",exact:true}).click();
        await pldCard.getByRole("button", {name:"Clientes verificados",exact:true}).waitFor();
        assert.equal(pldPolicy.settings.pldEnabled, true);
        const search = pldCard.getByRole("textbox", {name:"ID del jugador"});
        const saves = requests.filter(item => item.path === "/api/risk/policy" && item.method === "PUT").length;
        await search.fill("pld-fixture-aprobado");
        await Promise.all([page.waitForResponse(response => response.url().includes("websiteUsernameId=pld-fixture-aprobado")), search.press("Enter")]);
        assert.equal(requests.filter(item => item.path === "/api/risk/policy" && item.method === "PUT").length, saves);
        await search.fill("");
        await pldCard.getByRole("button", {name:"Consultar",exact:true}).click();
        await list.getByText("pld-fixture-aprobado", {exact:true}).waitFor();
        await list.getByText("pld-fixture-pendiente", {exact:true}).waitFor();
        await page.getByRole("button", {name:"Clientes verificados",exact:true}).click();
        await list.getByText("Identidad validada", {exact:true}).waitFor();
        assert.equal(await list.locator(".pld-customer-row").count(), 1);
        assert.equal(await list.getByText("pld-fixture-pendiente", {exact:true}).count(), 0);
        await page.getByRole("button", {name:"Clientes no verificados",exact:true}).click();
        await list.getByText("No verificada", {exact:true}).waitFor();
        assert.equal(await list.locator(".pld-customer-row").count(), 1);
        assert.equal(await list.getByText("pld-fixture-aprobado", {exact:true}).count(), 0);
        assert.ok(requests.some(item => item.path === "/api/pld/expedients" && item.query.includes("identityStatus=verified")));
        assert.ok(requests.some(item => item.path === "/api/pld/expedients" && item.query.includes("identityStatus=unverified")));
        await Promise.all([page.waitForURL("**/pld.html?websiteUsernameId=pld-fixture-pendiente"), list.getByRole("button", {name:/pld-fixture-pendiente/}).click()]);
        await page.waitForFunction(() => document.querySelector(".pld-search-form input")?.value === "pld-fixture-pendiente");
        await page.goto(base + "/risk-rules.html");
        await page.getByRole("button", {name:"Desactivar PLD",exact:true}).click();
        await page.getByRole("button", {name:"Guardar parámetros de identidad",exact:true}).click();
        await page.getByRole("button", {name:"Aceptar",exact:true}).click();
        await pldCard.getByText(/Activa PLD y guarda la política/).waitFor();
        assert.equal(pldPolicy.settings.pldEnabled, false);
        assert.equal(await pldCard.locator(".pld-customer-list").count(), 0);
        await page.goto(base + "/pld.html?websiteUsernameId=pld-fixture-pendiente");
        await page.waitForFunction(() => document.querySelector(".pld-search-form input")?.value === "pld-fixture-pendiente");
        await page.goto(base + "/dashboard.html");
        await page.locator("#dashboardStatus").filter({hasText:"Indicadores actualizados"}).waitFor();
    });
    await check("Verificación adicional de retiro se habilita independientemente de PLD y conserva servicios", async () => {
        await page.goto(base + "/risk-rules.html");
        const card = page.locator("#withdrawal-identity-policy");
        await card.waitFor();
        const enable = card.locator("#withdrawalIdentityEnabled");
        const front = card.locator("#withdrawalIdentityService_ine_ocr_front");
        const liveness = card.locator("#withdrawalIdentityService_face_liveness");
        const compare = card.locator("#withdrawalIdentityService_face_comparison");
        assert.equal(await front.isDisabled(), true);
        assert.equal(await enable.isChecked(), false);
        await enable.check();
        assert.equal(await front.isDisabled(), false);
        assert.equal(await compare.isDisabled(), true);
        await front.check();
        assert.equal(await card.locator("#withdrawalIdentityService_ine_ocr_back").isDisabled(), true);
        await liveness.check();
        await compare.check();
        await card.getByLabel("Vigencia de la evidencia anterior (días)").fill("5");
        expectedRiskSettings = { ...pldPolicy.settings, withdrawalIdentityEnabled: true,
            withdrawalIdentityServices: { ...identityFlags, ine_ocr_front: true, face_liveness: true, face_comparison: true },
            withdrawalIdentityValidityDays: 5 };
        await page.getByRole("button", {name:"Guardar parámetros de identidad", exact:true}).click();
        await page.getByRole("button", {name:"Aceptar",exact:true}).click();
        await card.locator("#withdrawalIdentityEnabled:checked").waitFor();
        assert.equal(pldPolicy.settings.pldEnabled, false);
        assert.equal(pldPolicy.settings.withdrawalIdentityEnabled, true);
        await enable.uncheck();
        expectedRiskSettings = { ...pldPolicy.settings, withdrawalIdentityEnabled: false };
        await page.getByRole("button", {name:"Guardar parámetros de identidad", exact:true}).click();
        await page.getByRole("button", {name:"Aceptar",exact:true}).click();
        assert.equal(pldPolicy.settings.withdrawalIdentityEnabled, false);
        assert.equal(pldPolicy.settings.withdrawalIdentityServices.face_comparison, true);
        expectedRiskSettings = null;
        await page.goto(base + "/dashboard.html");
        await page.locator("#dashboardStatus").filter({hasText:"Indicadores actualizados"}).waitFor();
    });
    await check("Modo nominal se guarda con ejemplos y mantiene PLD e identidad adicional independientes", async () => {
        await page.goto(base + "/risk-rules.html");
        const card = page.locator("#identity-match-mode-policy");
        await card.waitFor();
        const selector = card.locator("#identityMatchMode");
        assert.equal(await selector.inputValue(), "balanced");
        await card.getByText(/Ejemplo: una diferencia ortográfica/).waitFor();
        await card.getByText(/Ejemplo: una errata menor/).waitFor();
        await card.getByText(/Ejemplo: si faltan comprobaciones confiables/).waitFor();
        await selector.selectOption("strict");
        expectedRiskSettings = { ...pldPolicy.settings, identityMatchMode: "strict" };
        await page.getByRole("button", {name:"Guardar parámetros de identidad", exact:true}).click();
        await page.getByRole("button", {name:"Aceptar", exact:true}).click();
        assert.equal(pldPolicy.settings.identityMatchMode, "strict");
        assert.equal(pldPolicy.settings.pldEnabled, false);
        assert.equal(pldPolicy.settings.withdrawalIdentityEnabled, false);
        expectedRiskSettings = null;
        await page.goto(base + "/dashboard.html");
        await page.locator("#dashboardStatus").filter({hasText:"Indicadores actualizados"}).waitFor();
    });
    await check("dashboard → clientes carga sus contenedores sin perder la sesión", async () => {
        const before = documents;
        await page.locator('#menuContent [data-page="clients"]').click();
        await page.waitForURL("**/clients.html");
        await page.locator("#clientsTitle").waitFor();
        assert.ok(documents > before, "La navegación debe solicitar el HTML de Clientes");
        await page.locator("#startDate").fill("2026-11-01");
        await page.locator("#endDate").fill("2026-11-10");
        await page.locator("#clientsSearch").click();
        await page.locator("#clientsRows").getByText("usuario-A", { exact: true }).waitFor();
        assert.match(await page.locator("#clientsHeaders").innerText(), /Depósitos acumulados/);
        assert.match(await page.locator("#clientsHeaders").innerText(), /Retiros pagados/);
        assert.match(await page.locator("#clientsHeaders").innerText(), /Balance calculado/);
        const first = await page.locator("#clientsRows tr").first().locator("td").allTextContents();
        assert.deepEqual(first.slice(3, 6), ["100.00", "25.00", "0.00"]);
        assert.ok(first.includes("75.00 MXN"));
        const second = await page.locator("#clientsRows tr").nth(1).locator("td").allTextContents();
        assert.ok(second.includes("Sin dato"));
        assert.equal(await page.locator("#clientsRows img").count(), 0);
        assert.equal(await page.evaluate(() => window.injected), undefined);
    });
    await check("paginación mantiene fechas y renderiza la página recibida", async () => {
        await page.locator("#clientsNext").click();
        await page.locator("#clientsRows").getByText("Página dos", { exact: true }).waitFor();
        assert.ok(requests.some(item => item.path === "/api/reports/clients" && item.query.includes("page=2") && item.query.includes("startDate=2026-11-01")));
        await page.locator("#clientsPrevious").click();
        await page.locator("#clientsRows").getByText("usuario-A", { exact: true }).waitFor();
    });
    await check("Excel conserva filtros y utiliza la descarga del servidor", async () => {
        const downloadPromise = page.waitForEvent("download");
        await page.locator("#clientsActions").getByRole("button", { name: "Exportar Excel" }).click();
        const download = await downloadPromise;
        assert.equal(download.suggestedFilename(), "perfect-flow-clients.xlsx");
        assert.ok(requests.some(item => item.path.endsWith("clients/export") && item.query.includes("endDate=2026-11-10")));
    });
    await check("clientes → dashboard vuelve a montar tarjetas sin plantillas ausentes", async () => {
        await page.locator('#menuContent [data-page="dashboard"]').click();
        await page.waitForURL("**/dashboard.html");
        await page.locator("#dashboardStatus").filter({ hasText: "Indicadores actualizados" }).waitFor();
        assert.equal(await page.locator("#depositsCard .kpi__value").innerText(), "3");
        assert.ok(requests.some(item => item.path === "/api/risk/alerts"));
        assert.ok(!requests.some(item => item.path === "/api/api-errors"));
    });
    await check("retiros renderiza tabla y abre únicamente la alerta de su fila", async () => {
        await page.goto(base + "/withdrawals.html?" + query);
        await page.locator("#withdrawalsRows").getByText("retiro-B", { exact: true }).waitFor();
        const rows = page.locator("#withdrawalsRows tr");
        assert.equal(await rows.count(), 2);
        assert.equal(await rows.nth(0).getByRole("button", { name: "Detalles de alerta" }).count(), 0);
        await rows.nth(1).getByRole("button", { name: "Detalles de alerta" }).click();
        const dialog = page.locator("dialog[open]");
        assert.match(await dialog.getAttribute("aria-label"), /retiro-B/);
        assert.match(await dialog.innerText(), /Superó el umbral configurado/);
        await dialog.getByRole("button", { name: "Cerrar", exact: true }).click();
    });
    await check("validaciones conserva columna y filtro de origen", async () => {
        await page.goto(base + "/validations.html?" + query + "&source=manual");
        await page.locator("#validationsRows").getByText("Verificación manual", { exact: true }).waitFor();
        assert.match(await page.locator("#validationsHeaders").innerText(), /Origen/);
        assert.equal(await page.locator("#source").inputValue(), "manual");
        assert.ok(requests.some(item => item.path === "/api/reports/validations" && item.query.includes("source=manual")));
        await page.goto(base + "/manual_verifications.html?" + query);
        await page.locator("#manualVerificationsRows").getByText("Verificación manual", { exact: true }).waitFor();
    });
    await check("un error HTTP no conserva filas viejas ni inventa saldos cero", async () => {
        mode = "clients-fail";
        await page.goto(base + "/clients.html?" + query);
        await page.locator("#clientsStatus").filter({ hasText: "temporalmente fuera de servicio" }).waitFor();
        assert.equal(await page.locator("#clientsRows tr").count(), 0);
        assert.equal(await page.locator("#clientsActions").getByRole("button", { name: "Exportar Excel" }).isDisabled(), true);
        await page.locator(".modal--active .modal__button").click();
        mode = "normal";
    });
    await check("un rol sin permiso no consulta ni muestra auditoría", async () => {
        role = "user";
        const before = requests.filter(item => item.path === "/api/audit").length;
        await page.goto(base + "/audit.html");
        await page.locator(".modal--active").filter({ hasText: "No tienes permiso" }).waitFor();
        assert.equal(requests.filter(item => item.path === "/api/audit").length, before);
        role = "admin";
    });
    await check("tabla móvil mantiene el scroll dentro de su contenedor", async () => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(base + "/clients.html?" + query);
        await page.locator("#clientsRows").getByText("usuario-A", { exact: true }).waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
        await page.screenshot({ path: path.join(output, "clients-mobile.png"), fullPage: true });
    });
    await check("sin errores JavaScript en los recorridos comprobados", async () => { assert.deepEqual(errors, []); });
} finally {
    fs.writeFileSync(path.join(output, "admin-pages-browser.json"), JSON.stringify({ project, results, errors, requestCount: requests.length, note: "Chromium real; API sintética interceptada; ningún backend ni .env utilizado." }, null, 2));
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}
if (results.some(result => result.status !== "passed")) process.exitCode = 1;

