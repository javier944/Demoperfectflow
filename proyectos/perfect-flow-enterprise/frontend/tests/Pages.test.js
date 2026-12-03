/** Comportamiento de módulos reales sobre sus HTML y un DOM simulado; no sustituye inspección visual. */
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { openHtmlPage } from "./helpers/html-dom.js";
const frontend = fileURLToPath(new URL("..", import.meta.url));
const dates = "startDate=2026-11-01&endDate=2026-11-10";
const operator = { id: "operator-test", username: "operador", role: "admin", mfaEnabled: true };
const alert = { _id: "aaaaaaaaaaaaaaaaaaaaaaaa", websiteUsernameId: "usuario-B", sessionId: "retiro-B", state: "open", evaluation: { action: "review", score: 50, rules: [{ label: "Monto inusual", state: "triggered", explanation: "Superó el umbral configurado." }] } };
const response = (data, { status = 200, code = "OK", message = "", contentType = "application/json" } = {}) => ({
    ok: status >= 200 && status < 300, status,
    headers: { get: name => name.toLowerCase() === "content-type" ? contentType : name.toLowerCase() === "x-request-id" ? "synthetic-request" : null },
    json: async () => ({ success: status < 400, code, message, data, requestId: "synthetic-request" }),
    blob: async () => new Blob(["synthetic-excel"], { type: contentType }),
});
const fixture = async (url, options) => {
    if (url.pathname === "/api/auth/ready") return response({ready:true});
    if (url.pathname === "/api/api-errors") return response({rows:[],total:0});
    if (url.pathname === "/api/auth/me") return response({ user: operator });
    if (url.pathname === "/api/auth/login") return response({ token: "synthetic-token", user: operator }, { code: "SIGNED_IN" });
    if (url.pathname === "/api/auth/logout") return response({});
    if (url.pathname === "/api/reports/dashboard") return response({ totals: { deposits: 3, withdrawals: 2, verified: 2, approvedWithdrawals: 1, reviews: 1, rejected: 0, billableEvents: 4, billedEvents: 1 }, daily: [{ date: "2026-11-04", deposits: 3, withdrawals: 2, verified: 2, billableEvents: 4 }] });
    if (url.pathname === "/api/billing/account") return response({ nextClosingDate: "2026-12-01" });
    if (url.pathname === "/api/risk/alerts") return response({ rows: [alert], total: 1, open: 1 });
    if (url.pathname === "/api/reports/clients/export") return response({}, { contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    if (url.pathname === "/api/reports/clients") {
        const page = Number(url.searchParams.get("page") || 1);
        return response({ rows: page === 1 ? [
            { clientId: "1", websiteUsernameId: "usuario-A", customerName: '<img src=x onerror="attack()">', depositsTotal: 100, withdrawalsRequestedTotal: "25.00", withdrawalsPendingTotal: "0.00", withdrawalsApprovedTotal: 25, withdrawalsRejectedTotal: 0, withdrawalsTotal: 0, operationalBalance: "75.00 MXN", officialBalance: 0 },
            { clientId: "1", websiteUsernameId: "usuario-B", customerName: "Saldo no proporcionado", depositsTotal: 25, withdrawalsRequestedTotal: 10, withdrawalsPendingTotal: 0, withdrawalsApprovedTotal: 10, withdrawalsRejectedTotal: 0, withdrawalsTotal: 0, operationalBalance: null, officialBalance: null, balanceMessage: "El comercio no proporciona saldo oficial." },
        ] : [{ websiteUsernameId: "usuario-C", customerName: "Página dos", depositsTotal: 7, withdrawalsTotal: 0, officialBalance: 7 }], total: 31, page, limit: 30 });
    }
    if (url.pathname === "/api/reports/withdrawals") return response({ rows: [
        { sessionId: "retiro-A", websiteUsernameId: "usuario-A", amount: 125, status: "approved", alerts: [] },
        { sessionId: "retiro-B", websiteUsernameId: "usuario-B", amount: 275, status: "review", alerts: [alert] },
    ], total: 2, page: 1, limit: 30 });
    if (url.pathname === "/api/risk/withdrawals") return response({ rows: [], total: 0, totals: { requested: 0, paid: 0, pending: 0, rejected: 0 }, missingAmounts: 0 });
    if (url.pathname === "/api/reports/validations") return response({ rows: [{ _id: "validation-test", websiteUsernameId: "usuario-A", source: "manual", status: "pending" }], total: 1, limit: 30 });
    throw new Error("Petición inesperada en la prueba: " + options.method + " " + url.pathname);
};
const signedStorage = () => new Map([["backoffice_token", "synthetic-token"]]);

test("HTML real: login → dashboard → clientes → dashboard conserva sesión y contenedores", async () => {
    const storage = new Map();
    let env = await openHtmlPage(frontend, "index", { fixture, storage });
    try {
        assert.equal(env.calls.length, 0);
        env.document.querySelector("#username").value = "operador";
        env.document.querySelector("#password").value = "synthetic-password";
        await env.document.querySelector("#loginForm").emit("submit");
        await env.flush();
        assert.equal(storage.get("backoffice_token"), "synthetic-token");
        assert.equal(env.document.querySelector("#password").value, "");
        assert.deepEqual(env.navigation, ["dashboard.html"]);
        env.close();
        env = await openHtmlPage(frontend, "dashboard", { fixture, storage });
        assert.equal(env.document.querySelector("#depositsCard .kpi__value").textContent, "3");
        assert.match(env.document.querySelector("#dashboardStatus").textContent, /Indicadores actualizados/);
        assert.ok(env.calls.some(call => new URL(call.url).pathname === "/api/api-errors"));
        assert.match(env.document.querySelector("#dashboardRiskAlerts").textContent, /Monto inusual/);
        assert.match(env.document.querySelector("#dashboardRiskAlerts").textContent, /Motivo: Superó el umbral configurado\./);
        await env.document.querySelector('#menuContent [data-page="clients"]').click();
        assert.deepEqual(env.navigation, ["clients.html"]);
        env.close();
        env = await openHtmlPage(frontend, "clients", { fixture, storage, query: dates });
        assert.equal(env.document.querySelectorAll("#clientsRows tr").length, 2);
        assert.ok(env.document.querySelector("#clientsTitle"));
        assert.equal(env.document.querySelectorAll("template").length, 0);
        await env.document.querySelector('#menuContent [data-page="dashboard"]').click();
        assert.deepEqual(env.navigation, ["dashboard.html"]);
        env.close();
        env = await openHtmlPage(frontend, "dashboard", { fixture, storage });
        assert.equal(env.document.querySelector("#depositsCard .kpi__value").textContent, "3");
    } finally { env.close(); }
});

test("Dashboard: las alertas usan los filtros enviados y distinguen el error de una lista vacía", async () => {
    const riskCalls = [];
    const env = await openHtmlPage(frontend, "dashboard", {
        storage: signedStorage(),
        query: dates,
        fixture: async (url, options) => {
            if (url.pathname !== "/api/risk/alerts") return fixture(url, options);
            riskCalls.push(url.searchParams);
            if (url.searchParams.get("clientId") === "3") return response(null, { status: 503, message: "Alertas temporalmente no disponibles." });
            if (url.searchParams.get("clientId") === "2") return response({ rows: [], total: 0, open: 5 });
            return response({
                rows: [alert, { state: "resolved", noticeType: "first_deposit", evaluation: { action: "allow", customerMessage: "Primer depósito registrado." } }, { state: "open" }],
                total: 3,
            });
        },
    });
    try {
        const panel = env.document.querySelector("#dashboardRiskAlerts");
        assert.equal(panel.querySelectorAll(".dashboard-risk__item").length, 2);
        assert.match(panel.textContent, /Mostrando 2 de 3 alertas del período/);
        assert.match(panel.textContent, /Abierta · Revisión requerida/);
        assert.match(panel.textContent, /Atendida · Informativo/);
        assert.match(panel.textContent, /Primer depósito registrado/);
        assert.equal(riskCalls[0].get("startDate"), "2026-11-01");
        assert.equal(riskCalls[0].get("endDate"), "2026-11-10");

        const clientId = env.document.querySelector("#clientId");
        const form = env.document.querySelector("#dashboardFilters");
        clientId.value = "2";
        await form.emit("submit");
        await env.flush();
        assert.equal(riskCalls.at(-1).get("clientId"), "2");
        assert.match(panel.textContent, /No hay alertas de riesgo/);
        assert.equal(panel.querySelectorAll(".dashboard-risk__item").length, 0);

        clientId.value = "3";
        await form.emit("submit");
        await env.flush();
        assert.match(panel.textContent, /Alertas temporalmente no disponibles/);
        assert.match(env.document.querySelector("#dashboardStatus").textContent, /Indicadores actualizados/);
    } finally { env.close(); }
});

test("Dashboard: las tres gráficas muestran los conteos reales del cliente seleccionado", async () => {
    const env = await openHtmlPage(frontend, "dashboard", {
        storage: signedStorage(),
        query: dates + "&clientId=1&websiteUsernameId=usuario-B",
        fixture: async (url, options) => url.pathname === "/api/reports/dashboard"
            ? response({
                totals: { verified: 0, reviews: 2, rejected: 1, billableEvents: null, billedEvents: null },
                daily: [
                    { date: "2026-11-01", withdrawals: 4, approvedWithdrawals: 2 },
                    { date: "2026-11-03", withdrawals: 0, approvedWithdrawals: 0 },
                ],
            })
            : fixture(url, options),
    });
    try {
        const charts = env.document.querySelector("#dashboardCharts");
        assert.deepEqual(charts.querySelectorAll(".analytics-chart__title").map(title => title.textContent), [
            "Retiros por fecha de solicitud", "Resultados de verificaciones", "Eventos comerciales",
        ]);
        assert.equal(charts.querySelectorAll("svg path[data-series]").length, 2);
        assert.equal(charts.querySelector("svg path[data-series='requested']").getAttribute("d").match(/M /g).length, 2);
        assert.deepEqual(charts.querySelectorAll(".dashboard-trend__value strong").map(value => value.textContent), ["0", "0"]);
        const day = charts.querySelector(".dashboard-trend__day select");
        day.value = "2026-11-01";
        await day.emit("change");
        assert.deepEqual(charts.querySelectorAll(".dashboard-trend__value strong").map(value => value.textContent), ["4", "2"]);
        assert.deepEqual(charts.querySelectorAll(".dashboard-verifications strong").map(value => value.textContent), ["0", "2", "1"]);
        assert.deepEqual(charts.querySelectorAll(".dashboard-commercial strong").map(value => value.textContent), ["No disponible", "No disponible"]);
        for (const path of ["/api/reports/dashboard", "/api/risk/alerts", "/api/api-errors"]) {
            const url = env.calls.map(call => new URL(call.url)).find(url => url.pathname === path);
            assert.equal(url.searchParams.get("clientId"), "1");
            assert.equal(url.searchParams.get("websiteUsernameId"), "usuario-B");
        }
    } finally { env.close(); }
});

test("Clientes: columnas explícitas muestran balance operativo, ausencia y texto seguro", async () => {
    const env = await openHtmlPage(frontend, "clients", { fixture, storage: signedStorage(), query: dates });
    try {
        const rows = env.document.querySelectorAll("#clientsRows tr");
        const first = rows[0].querySelectorAll("td");
        const second = rows[1].querySelectorAll("td");
        assert.deepEqual(first.slice(3, 6).map(cell => cell.textContent), ["100.00", "25.00", "0.00"]);
        assert.ok(first.some(cell => cell.textContent === "75.00 MXN"));
        assert.ok(second.some(cell => cell.textContent === "Sin dato"));
        assert.ok(second.some(cell => /saldo bancario|disponible/.test(cell.title || "")));
        assert.match(first[2].textContent, /<img/);
        assert.equal(env.document.querySelectorAll("#clientsRows img").length, 0);
    } finally { env.close(); }
});

test("Clientes: paginación y Excel mantienen los filtros aplicados aunque se edite el formulario", async () => {
    const env = await openHtmlPage(frontend, "clients", { fixture, storage: signedStorage(), query: dates });
    try {
        const startDate = env.document.querySelector("#startDate");
        assert.equal(startDate.type, "date");
        assert.equal(startDate.value, "2026-11-01");
        startDate.value = "2026-10-01";
        await startDate.emit("input");
        await env.document.querySelector("#clientsNext").click();
        await env.flush();
        assert.match(env.document.querySelector("#clientsRows").textContent, /Página dos/);
        const page = env.calls.map(call => new URL(call.url)).find(url => url.searchParams.get("page") === "2");
        assert.equal(page.searchParams.get("startDate"), "2026-11-01");
        const excel = env.document.querySelectorAll("#clientsActions button").find(button => button.textContent.includes("Excel"));
        await excel.click(); await env.flush();
        const exported = env.calls.map(call => new URL(call.url)).find(url => url.pathname.endsWith("/export"));
        assert.equal(exported.searchParams.get("startDate"), "2026-11-01");
        assert.equal(exported.searchParams.get("endDate"), "2026-11-10");
    } finally { env.close(); }
});

test("Error HTTP elimina datos anteriores, muestra mensaje y desactiva Excel", async () => {
    let failed = false;
    const env = await openHtmlPage(frontend, "clients", { storage: signedStorage(), query: dates, fixture: (url, options) => failed && url.pathname === "/api/reports/clients" ? response(null, { status: 503, code: "REPORT_UNAVAILABLE", message: "Servicio temporalmente fuera de servicio." }) : fixture(url, options) });
    try {
        assert.equal(env.document.querySelectorAll("#clientsRows tr").length, 2);
        failed = true;
        await env.document.querySelector("#clientsFilters").emit("submit"); await env.flush();
        assert.equal(env.document.querySelectorAll("#clientsRows tr").length, 0);
        assert.match(env.document.querySelector("#clientsStatus").textContent, /fuera de servicio/);
        assert.equal(env.document.querySelectorAll("#clientsActions button").find(button => button.textContent.includes("Excel")).disabled, true);
    } finally { env.close(); }
});

test("Retiros: únicamente la fila con alerta permite abrir su detalle", async () => {
    const env = await openHtmlPage(frontend, "withdrawals", { fixture, storage: signedStorage(), query: dates });
    try {
        const rows = env.document.querySelectorAll("#withdrawalsRows tr");
        assert.equal(rows.length, 2);
        assert.equal(rows[0].querySelectorAll("button").length, 0);
        const detail = rows[1].querySelectorAll("button").find(button => button.textContent === "Detalles de alerta");
        await detail.click();
        const dialog = env.document.querySelector("dialog[open]");
        assert.match(dialog.getAttribute("aria-label"), /retiro-B/);
        assert.match(dialog.textContent, /Superó el umbral configurado/);
        await dialog.querySelector("button").click();
        assert.equal(env.document.querySelector("dialog[open]"), null);
    } finally { env.close(); }
});

test("Validaciones conserva filtro y columna de origen manual", async () => {
    const env = await openHtmlPage(frontend, "validations", { fixture, storage: signedStorage(), query: dates + "&source=manual" });
    try {
        assert.match(env.document.querySelector("#validationsRows").textContent, /Verificación manual/);
        assert.match(env.document.querySelector("#validationsHeaders").textContent, /Origen/);
        assert.equal(env.document.querySelector("#source").value, "manual");
        assert.ok(env.calls.some(call => new URL(call.url).searchParams.get("source") === "manual"));
    } finally { env.close(); }
});

test("Una página sin permiso no consulta su endpoint", async () => {
    const env = await openHtmlPage(frontend, "audit", { storage: signedStorage(), fixture: (url, options) => url.pathname === "/api/auth/me" ? response({ user: { ...operator, role: "user" } }) : fixture(url, options) });
    try {
        assert.ok(!env.calls.some(call => new URL(call.url).pathname === "/api/audit"));
        assert.match(env.document.body.textContent, /No tienes permiso/);
        assert.equal(env.document.querySelector("#mainContent").textContent, "");
    } finally { env.close(); }
});

test("MFA: el reto nunca se guarda como sesión y el código completa el mismo login", async () => {
    const storage = new Map();
    const challenge = "a".repeat(64);
    let attempts = 0;
    const env = await openHtmlPage(frontend, "index", { storage, fixture: (url, options) => {
        if (url.pathname === "/api/auth/login") return response({ challengeToken: challenge, expiresAt: new Date(Date.now() + 60000).toISOString() }, { code: "MFA_REQUIRED" });
        if (url.pathname === "/api/auth/login/mfa") {
            assert.equal(JSON.parse(options.body).challengeToken, challenge);
            attempts++;
            return attempts === 1 ? response(null, { status: 401, code: "MFA_CODE_INVALID", message: "Código incorrecto." }) : response({ token: "final-token", user: operator }, { code: "SIGNED_IN" });
        }
        return fixture(url, options);
    } });
    try {
        env.document.querySelector("#username").value = "operador";
        env.document.querySelector("#password").value = "synthetic-password";
        const pending = env.document.querySelector("#loginForm").emit("submit");
        await env.flush();
        assert.equal(storage.has("backoffice_token"), false);
        const form = env.document.querySelector("dialog[open] form");
        form.querySelector("input").value = "000000";
        await form.emit("submit");
        assert.equal(storage.has("backoffice_token"), false);
        assert.match(env.document.querySelector("dialog[open]").textContent, /Código incorrecto/);
        form.querySelector("input").value = "123456";
        await form.emit("submit"); await pending; await env.flush();
        assert.equal(storage.get("backoffice_token"), "final-token");
        assert.equal(env.document.querySelector("dialog[open]"), null);
        assert.deepEqual(env.navigation, ["dashboard.html"]);
        assert.equal(attempts, 2);
    } finally { env.close(); }
});

test("MFA: cancelar el reto limpia el diálogo y no crea sesión", async () => {
    const storage = new Map();
    const env = await openHtmlPage(frontend, "index", { storage, fixture: (url, options) => url.pathname === "/api/auth/login" ? response({ challengeToken: "b".repeat(64), expiresAt: new Date(Date.now() + 60000).toISOString() }, { code: "MFA_REQUIRED" }) : fixture(url, options) });
    try {
        env.document.querySelector("#username").value = "operador";
        env.document.querySelector("#password").value = "synthetic-password";
        const pending = env.document.querySelector("#loginForm").emit("submit");
        await env.flush();
        await env.document.querySelector("dialog[open]").querySelectorAll("button").find(button => button.textContent === "Cerrar").click();
        await pending;
        assert.equal(storage.has("backoffice_token"), false);
        assert.equal(env.navigation.length, 0);
        assert.equal(env.document.querySelector("#loginError").textContent, "");
        assert.equal(env.document.querySelector("#loginButton").disabled, false);
    } finally { env.close(); }
});
