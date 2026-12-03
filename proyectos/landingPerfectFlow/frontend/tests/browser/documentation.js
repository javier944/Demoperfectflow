/**
 * Pruebas en Chromium de los bundles publicados y Express de Landing.
 * Enterprise se sustituye por un servidor local de autenticación; no usa .env,
 * MongoDB ni proveedores. Requiere build previo y Playwright con Chromium.
 * PF_PLAYWRIGHT_MODULE permite utilizar una instalación de pruebas externa.
 */
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PF_PLAYWRIGHT_MODULE || "playwright");
const { guide } = await import(new URL("../../src/guide-data.js", import.meta.url));
process.env.NODE_ENV = "test";
process.env.DOTENV_CONFIG_PATH = fileURLToPath(
    new URL("../../NO_CARGAR_CREDENCIALES.env", import.meta.url),
);
const results = [],
    errors = [],
    network = [];
const check = async (name, callback) => {
    try {
        await callback();
        results.push({
            name,
            state: "PASS",
        });
    } catch (error) {
        results.push({
            name,
            state: "FAIL",
            error: error.message,
        });
    }
    console.log(results.at(-1).state, name, results.at(-1).error || "");
};
const listen = async (server) => {
    server.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    return `http://127.0.0.1:${server.address().port}`;
};
const enterprise = createServer((req, res) => {
    const allowed = req.headers.authorization === "Bearer browser-test-session";
    res.writeHead(allowed ? 200 : 401, {
        "Content-Type": "application/json",
    });
    res.end(
        JSON.stringify({
            success: allowed,
            code: allowed ? "ACCESS_GRANTED" : "ACCESS_DENIED",
            message: "Sesión de prueba",
            requestId: "enterprise-test",
            data: allowed
                ? {
                      id: "test-reader",
                      status: "approved",
                      email: "reader@example.test",
                  }
                : null,
        }),
    );
});
process.env.ENTERPRISE_API_URL = await listen(enterprise);
let app;
const server = createServer((req, res) => app(req, res));
const base = await listen(server);
process.env.FRONTEND_URL = base;
process.env.LANDING_DIST_PATH = fileURLToPath(new URL("../../dist", import.meta.url));
app = require("../../../backend/build/app.js").default;
const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    headless: true,
    args: ["--no-sandbox"],
});
const context = await browser.newContext({
    viewport: {
        width: 1440,
        height: 1000,
    },
});
await context.addCookies([
    {
        name: "pf_docs_session",
        value: "browser-test-session",
        url: base,
        httpOnly: true,
        sameSite: "Lax",
    },
]);
await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: base,
});
await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (!["127.0.0.1", "localhost"].includes(url.hostname)) {
        network.push(url.origin);
        return route.abort();
    }
    return route.continue();
});
const page = await context.newPage();
page.on("pageerror", (error) => errors.push(error.message));
page.setDefaultTimeout(10000);
const json = async (selector) => {
    await page
        .locator(selector)
        .filter({
            hasText: /[\{\[]/,
        })
        .waitFor({
            state: "attached",
        });
    return JSON.parse(await page.locator(selector).textContent());
};

try {
    await check("Landing conserva la vista de retiro y acceso a documentación", async () => {
        await page.goto(base + "/");
        await page.frameLocator("iframe.journey-preview").locator(".session-progress__steps").waitFor();
        assert.equal(await page.frameLocator("iframe.journey-preview").locator(".session-progress__steps li").count(), 5);
        await page.getByRole("link", { name: "Ver documentación →", exact: true }).click();
        await page.waitForURL(/\/documentation\.html(?:[?#]|$)/);
    });
    const documentationResponse = await page.goto(base + "/documentation.html");
    assert.equal(documentationResponse.status(), 200);
    for (const [index, endpoint] of guide.endpoints.entries()) {
        await check(`Contrato documentado: ${endpoint.id}`, async () => {
            await page.locator("#routeMenu button").nth(index).click();
            assert.equal(await page.locator("#endpointPath").textContent(), endpoint.path);
            assert.ok(!JSON.stringify(await json("#docResponse")).includes("{{"));
            const headers = await json("#docHeaders");
            if (endpoint.id === "instalacion") {
                assert.equal(headers["X-Backoffice-Secret"], "SECRETO_DE_INFRAESTRUCTURA");
                assert.equal(headers["X-API-Key"], undefined);
            } else {
                assert.equal(headers["X-API-Key"], "TU_API_KEY");
            }
            if (endpoint.id === "rfc") assert.ok(headers["Idempotency-Key"]);
            if (endpoint.id === "cuentas-compartidas") assert.ok(headers.Authorization);
        });
    }
    await check("Tabla de facturación muestra los seis conceptos y no factura KYC", async () => {
        const text = await page.locator("#facturacion").textContent();
        for (const event of [
            "rfc_calculation",
            "bank_account_verification",
            "manual_bank_account_verification",
            "withdrawal_management",
            "pld_identity_verification",
            "fiscal_rfc_validation",
        ])
            assert.ok(text.includes(event));
        assert.match(text, /KYC no añade otro concepto/);
        assert.ok(!text.includes("Tras procesar un resultado final"));
        assert.equal(await page.locator("#facturacion tbody tr").count(), 6);
    });
    await check("Documentación móvil y enlaces a los contratos", async () => {
        await page.setViewportSize({
            width: 360,
            height: 844,
        });
        assert.ok(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        );
        if (process.env.PF_BROWSER_SCREENSHOTS)
            await page.screenshot({
                path: process.env.PF_BROWSER_SCREENSHOTS + "/documentation-mobile.png",
            });
        const links = page.locator("#popupExamples a");
        assert.ok(await links.count());
        await links.first().click();
        await page.waitForURL("**/documentation.html?endpoint=*#rutas");
    });
    await check("Fallo de sesión informa error sin dejar la página en blanco", async () => {
        await page.route("**/portal-api/me", (route) =>
            route.fulfill({
                status: 503,
                contentType: "application/json",
                body: JSON.stringify({
                    success: false,
                    message: "No disponible",
                }),
            }),
        );
        await page.reload();
        await page.locator(".portal-access-warning").waitFor();
        assert.equal(
            await page.evaluate(() => getComputedStyle(document.documentElement).visibility),
            "visible",
        );
        await page.unroute("**/portal-api/me");
    });
    await check("Cerrar sesión borra cookie y documentos/bundles quedan protegidos", async () => {
        await page.locator("[data-portal-logout]").click();
        await page.waitForURL("**/portal.html");
        assert.ok(!(await context.cookies()).some((row) => row.name === "pf_docs_session"));
        const js = await context.request.get(base + "/documentation.js", {
            maxRedirects: 0,
        });
        assert.equal(js.status(), 302);
        assert.equal(js.headers().location, "/portal.html");
        await page.goto(base + "/documentation.html");
        assert.match(page.url(), /portal.html$/);
    });
    await check("Sin errores JavaScript ni solicitudes bancarias externas", async () => {
        assert.deepEqual(errors, []);
        assert.deepEqual(
            network.filter((origin) => origin !== "https://fonts.googleapis.com"),
            [],
        );
    });
} finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => enterprise.close(resolve));
}
const report = {
    browser: "Chromium " + browser.version(),
    scope: "Landing/HTML/CSS/JS reales; Enterprise simulado por HTTP local; Google Fonts bloqueado con fuente alternativa",
    tests: results.length,
    pass: results.filter((row) => row.state === "PASS").length,
    fail: results.filter((row) => row.state === "FAIL").length,
    results,
};
if (process.env.PF_BROWSER_RESULTS)
    writeFileSync(process.env.PF_BROWSER_RESULTS, JSON.stringify(report, null, 2));
console.log(
    JSON.stringify({
        tests: report.tests,
        pass: report.pass,
        fail: report.fail,
    }),
);
process.exitCode = report.fail ? 1 : 0;
