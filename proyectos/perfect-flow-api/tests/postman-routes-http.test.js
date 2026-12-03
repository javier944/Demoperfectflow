/**
 * Recorre cada solicitud de Postman sobre los cinco servidores HTTP locales.
 * Comprueba rutas, autorización, entradas vacías y contrato de respuesta.
 * No demuestra el escenario exitoso de cada operación administrativa: esos flujos
 * se validan por separado. No conecta bases operativas ni proveedores externos.
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { seedMerchant } from "./helpers/authFixtures.js";
const require = createRequire(import.meta.url);
const collection = JSON.parse(
    readFileSync(process.env.PF_POSTMAN_DIRECTORY
        ? path.join(process.env.PF_POSTMAN_DIRECTORY, "Perfect_Flow.postman_collection.json")
        : new URL("../../postman/Perfect_Flow.postman_collection.json", import.meta.url)),
);
const flatten = (items) => items.flatMap((item) => (item.item ? flatten(item.item) : [item]));
const requests = flatten(collection.item);
const values = {
    clientId: "route-test",
    websiteUsernameId: "demo-1001",
    verificationId: "507f1f77bcf86cd799439011",
    userId: "507f1f77bcf86cd799439011",
    report: "validations",
    startDate: "2026-10-01",
    endDate: "2026-10-31",
    verificationSource: "manual",
    file: "documentation.html",
    landingAsset: "favicon.png",
};
const servers = [],
    bases = {},
    captures = [];
let memory;
process.env.NODE_ENV = "test";
process.env.VERIFICAMEX_WEBHOOK_SECRET = "whsec_Zml4dHVyZS10ZXN0LWtleQ==";
process.env.PERFECT_FLOW_ENABLE_POLLING = "false";
process.env.PERFECT_FLOW_ENABLE_SANDBOX = "false";
process.env.ENABLE_LEGACY_PAYMENT_DEMOS = "false";
process.env.PERFECT_FLOW_CLIENT_ID = "route-test";
process.env.PERFECT_FLOW_API_KEY = "route-test-key";
process.env.DEMO_WEBSITE_USERNAME_ID = "demo-1001";
process.env.DEMO_CUSTOMER_NAME = "ANA MARIA GARCIA LOPEZ";
process.env.PERFECT_FLOW_BACKOFFICE_TOKEN = "synthetic-route-test-operator";
process.env.PERFECT_FLOW_BACKOFFICE_OPERATOR_ID = "route-test-operator";
process.env.BACKOFFICE_CLIENT_ID = "route-test";
for (const key of [
    "PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET",
    "PERFECT_FLOW_COMMERCIAL_BILLING_SECRET",
    "ENTERPRISE_REPORTING_SECRET",
    "ENTERPRISE_BOOTSTRAP_SECRET",
    "BACKOFFICE_JWT_SECRET",
    "ENTERPRISE_JWT_SECRET",
    "STP_DISABLED_TEST_MARKER",
    "LEADS_ADMIN_TOKEN",
])
    process.env[key] = "synthetic-route-test-secret-0123456789";

/** Expone cada aplicación en un puerto efímero y conserva el cierre de sus sockets. */
const listen = async (key, app) => {
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    servers.push(server);
    bases[key] = `http://127.0.0.1:${server.address().port}`;
};
before(async () => {
    const api = (await import("../src/app.js")).default;
    memory = installMemoryDatabase(Object.values(mongoose.models));
    await seedMerchant("route-test", "route-test-key");
    await listen("apiUrl", api);
    bases.demoApiUrl = bases.apiUrl; // Mismo servidor de contrato en memoria; el entorno real usa otra instancia.
    process.env.PERFECT_FLOW_API_URL = bases.apiUrl;
    process.env.PERFECT_FLOW_PUBLIC_URL = bases.apiUrl;
    await listen(
        "enterpriseUrl",
        (await import("../../perfect-flow-enterprise/backend/src/app.js")).default,
    );
    process.env.ENTERPRISE_API_URL = bases.enterpriseUrl;
    await listen(
        "backofficeUrl",
        (await import("../../perfect-flow-backoffice/backend/src/app.js")).default,
    );
    const demoRoot = existsSync(new URL("../../Demo/client-demo-backend/src/app.js", import.meta.url)) ? new URL("../../", import.meta.url) : new URL("../../../Demoperfectflow/proyectos/", import.meta.url);
    await listen("demoUrl", (await import(new URL("Demo/client-demo-backend/src/app.js", demoRoot))).default);
    await listen("landingUrl", require(fileURLToPath(new URL("landingPerfectFlow/backend/build/app.js", demoRoot))).default);
});
after(async () => {
    for (const server of servers) await new Promise((resolve) => server.close(resolve));
    memory?.restore();
    if (process.env.PF_ROUTE_CAPTURE_PATH)
        writeFileSync(process.env.PF_ROUTE_CAPTURE_PATH, JSON.stringify(captures, null, 2));
});
for (const item of requests) {
    const request = item.request;
    const raw = typeof request.url === "string" ? request.url : request.url.raw;
    const project = raw.match(/^\{\{(\w+)\}\}/)?.[1];
    test(`Postman HTTP ${project}: ${request.method} ${raw.replace(/^\{\{\w+\}\}/, "").split("?")[0]}`, async () => {
        assert.ok(bases[project], `Servicio desconocido: ${project}`);
        const url = raw.replace(
            /\{\{([^}]+)\}\}/g,
            (_, key) => bases[key] || values[key] || "contract-missing",
        );
        const response = await fetch(
            url,
            Object.assign(
                {},
                {
                    method: request.method,
                    redirect: "manual",
                    headers: {
                        "Content-Type": "application/json",
                    },
                },
                ["POST", "PUT", "PATCH"].includes(request.method)
                    ? {
                          body: "{}",
                      }
                    : {},
                {
                    signal: AbortSignal.timeout(5000),
                },
            ),
        );
        const contentType = response.headers.get("content-type") || "";
        const pathname = new URL(url).pathname;
        const payload = request.method !== "HEAD" && /application\/json/.test(contentType) ? await response.json() : null;
        captures.push({
            project,
            method: request.method,
            template: raw,
            path: new URL(url).pathname,
            httpStatus: response.status,
            contentType,
            response: payload,
            location: response.headers.get("location"),
            requestId: response.headers.get("x-request-id"),
        });
        // Estas rutas son públicas y consultan una base real. Esta suite usa repositorios en memoria.
        const readiness = pathname === "/health/ready" && project === "apiUrl"
            ? "DATABASE_UNAVAILABLE"
            : pathname === "/api/auth/ready" && ["enterpriseUrl", "backofficeUrl"].includes(project)
                ? "AUTH_NOT_READY" : null;
        assert.ok(
            response.status < 500 || (readiness && response.status === 503 && payload?.code === readiness),
            JSON.stringify({
                raw,
                status: response.status,
                payload,
            }),
        );
        assert.notEqual(payload?.code, "ROUTE_NOT_FOUND", `${request.method} ${raw}`);
        const publicPage =
            project === "apiUrl" &&
            /^\/(withdrawal|account-verification)\//.test(new URL(url).pathname);
        const home = new URL(url).pathname === "/";
        const health = new URL(url).pathname === "/api/health";
        const landingAsset = project === "landingUrl" && /\.(html|js|css|png|svg|webp|jpg|woff2?)$/i.test(pathname);
        if (response.status === 302) {
            assert.equal(project, "landingUrl");
            assert.equal(response.headers.get("location"), "/portal.html");
        } else if (request.method === "HEAD") {
            assert.equal(payload, null);
        } else if (publicPage || (home && !payload)) assert.match(contentType, /text\/html/);
        else if (landingAsset && response.ok) {
            assert.ok(contentType && !contentType.includes("application/json"), raw);
        } else {
            assert.ok(payload && typeof payload === "object" && !(payload instanceof Array), raw);
            if (!["demoUrl"].includes(project)) {
                assert.equal(typeof payload.code, "string", raw);
                assert.equal(payload.success, response.status < 400, raw);
                if (payload.message !== undefined) assert.equal(typeof payload.message, "string", raw);
                if (payload.requestId !== undefined && response.headers.get("x-request-id")) {
                    assert.equal(payload.requestId, response.headers.get("x-request-id"), raw);
                }
            }
            if (response.status >= 400) {
                assert.notEqual(payload.success, true);
                assert.equal(typeof payload.message, "string");
                assert.ok(
                    !payload.stack && !payload.passwordHash && !payload.token,
                    "Un rechazo no debe exponer detalles ni emitir sesión",
                );
            }
        }
        // Sin JWT, las operaciones administrativas deben permanecer cerradas.
        if (
            ["enterpriseUrl", "backofficeUrl"].includes(project) &&
            !health && !readiness &&
            !/\/auth\/(login(?:\/mfa)?|signup|bootstrap)$|\/enterprise\/access\/(login|register)$/.test(
                new URL(url).pathname,
            )
        ) {
            assert.ok(
                [401, 403].includes(response.status),
                JSON.stringify({
                    raw,
                    status: response.status,
                    payload,
                }),
            );
        }
    });
}
for (const project of ["enterpriseUrl", "landingUrl"]) {
    test(`Login ${project}: valida correo y contraseña antes de acceder a MongoDB`, async () => {
        const path =
            project === "enterpriseUrl" ? "/api/enterprise/access/login" : "/portal-api/login";
        const invalid = [
            {},
            {
                email: "invalid",
                password: "secret",
            },
            {
                email: "ana@example.test",
                password: "",
            },
            {
                email: "ana@example.test",
                password: {
                    value: "secret",
                },
            },
            {
                email: "ana@example.test",
                password: "x".repeat(129),
            },
        ];
        for (const body of invalid) {
            const response = await fetch(bases[project] + path, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(2000),
            });
            const payload = await response.json();
            assert.equal(response.status, 400, JSON.stringify(payload));
            assert.equal(payload.success, false);
            assert.equal(payload.code, "LOGIN_DATA_REQUIRED");
            assert.equal(payload.requestId, response.headers.get("x-request-id"));
            assert.ok(!payload.token && !payload.data?.token);
            if (project === "landingUrl")
                assert.ok(
                    payload.upstreamRequestId && payload.upstreamRequestId !== payload.requestId,
                );
        }
    });
}
