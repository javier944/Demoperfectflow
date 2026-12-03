/** Comprueba la página real con respuestas sintéticas, sin credenciales ni conectores. */
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { openHtmlPage } from "./helpers/html-dom.js";

const frontend = fileURLToPath(new URL("..", import.meta.url));
const catalogFor = clientId => ({
    catalog: [
        { id: "stp", name: `STP ${clientId}`, status: "integrated", configured: true, active: true, capabilities: [{ id: "bank_validation", label: "Validación bancaria", integrated: true }] },
        { id: "aws", name: "AWS", status: "candidate", configured: false, active: false, capabilities: [{ id: "document_reading", label: "Lectura documental", integrated: false }] }
    ],
    services: [
        { id: "bank_validation", label: "Validación bancaria", required: true, primaryProvider: "stp", complementaryProviders: [], fallbackProvider: null, enabled: true, configured: true, editable: true, reason: "Política vigente" },
        { id: "document_reading", label: "Lectura documental", required: false, primaryProvider: null, complementaryProviders: [], fallbackProvider: null, enabled: false, configured: false, editable: false, reason: "Sin integración" }
    ],
    warnings: [{ code: "DOCUMENT_PENDING", message: "Lectura documental pendiente" }], configurationVersion: 3
});
const bank = { policy: { version: 3, primaryProvider: "stp", fallbackEnabled: false, providers: { stp: { enabled: true, timeoutSeconds: 15, intervalSeconds: 60, observationMinutes: 5 }, verificamex: { enabled: false, timeoutSeconds: 15, intervalSeconds: 15, observationMinutes: 5 } } }, configured: { stp: true, stpEnvironmentEnabled: true, verificamex: false } };
const response = (data, status = 200, message = "") => ({ status, ok: status >= 200 && status < 300, headers: { get: name => name.toLowerCase() === "content-type" ? "application/json" : null }, json: async () => ({ success: status < 400, data, message }) });
const open = async (query, override = () => undefined, role = "systems") => openHtmlPage(frontend, "validation-providers", {
    query, storage: new Map([["backoffice_token", "synthetic-token"]]),
    fixture: async (url, options) => {
        const special = override(url, options);
        if (special) return special;
        if (url.pathname === "/api/auth/ready") return response({ ready: true });
        if (url.pathname === "/api/auth/me") return response({ user: { id: "systems-test", username: "sistemas", role, mfaEnabled: true } });
        if (url.pathname === "/api/validation-providers") return response(bank);
        if (url.pathname === "/api/validation-providers/history") return response({ rows: [], total: 0, page: 1, pageSize: 20 });
        if (url.pathname === "/api/provider-services") return response(catalogFor(url.searchParams.get("clientId")));
        if (url.pathname === "/api/provider-costs") return response({ clientId: url.searchParams.get("clientId"), rows: [], warnings: [], startDate: url.searchParams.get("startDate"), endDate: url.searchParams.get("endDate") });
        throw new Error("Petición inesperada: " + url.pathname);
    }
});

test("catálogo muestra candidatos sin controles de activación, asignaciones y advertencias del comercio", async () => {
    const env = await open("clientId=merchant-a");
    try {
        const catalog = env.document.querySelector("#providerCatalogRows");
        assert.match(catalog.textContent, /STP merchant-a/);
        assert.match(catalog.textContent, /Activo \/ configurado/);
        assert.match(catalog.textContent, /AWS.*Pendiente de integración/);
        assert.equal(catalog.querySelectorAll("input, button, select").length, 0);
        assert.match(env.document.querySelector("#providerServiceRows").textContent, /Sin respaldo/);
        assert.match(env.document.querySelector("#providerWarnings").textContent, /Lectura documental pendiente/);
        assert.equal(env.document.querySelector("#providerSettings").disabled, true);
        assert.equal(env.document.querySelector("#providerCosts").hidden, true);
        assert.equal(env.document.querySelector("#providerBillingLink").hidden, true);
        assert.equal(env.calls.some(call => new URL(call.url).pathname === "/api/provider-costs"), false);
    } finally { env.close(); }
});

test("selección explícita y cambio de comercio limpian resultados anteriores antes de consultar", async () => {
    const env = await open("");
    try {
        assert.equal(env.calls.filter(call => new URL(call.url).pathname === "/api/provider-services").length, 0);
        const field = env.document.querySelector("#providerClientId");
        field.value = "merchant-a";
        await field.emit("input");
        await env.document.querySelector("#reloadProviders").click();
        assert.match(env.document.querySelector("#providerCatalogRows").textContent, /merchant-a/);
        field.value = "merchant-b";
        await field.emit("input");
        assert.equal(env.document.querySelector("#providerCatalogRows").textContent, "");
        assert.equal(env.document.querySelector("#providerServiceRows").textContent, "");
        await env.document.querySelector("#reloadProviders").click();
        assert.match(env.document.querySelector("#providerCatalogRows").textContent, /merchant-b/);
        assert.doesNotMatch(env.document.querySelector("#providerCatalogRows").textContent, /merchant-a/);
    } finally { env.close(); }
});

test("respuesta tardía o caída del servicio no muestra datos de otra selección", async () => {
    let release;
    const delayed = new Promise(resolve => { release = resolve; });
    const env = await open("", url => {
        if (url.pathname !== "/api/provider-services") return undefined;
        if (url.searchParams.get("clientId") === "merchant-a") return delayed;
        return response(null, 502, "No fue posible consultar el despliegue.");
    });
    try {
        const field = env.document.querySelector("#providerClientId");
        field.value = "merchant-a";
        await field.emit("input");
        const pending = env.document.querySelector("#reloadProviders").click();
        await env.flush();
        field.value = "merchant-b";
        await field.emit("input");
        await env.document.querySelector("#reloadProviders").click();
        release(response(catalogFor("merchant-a")));
        await pending;
        assert.equal(env.document.querySelector("#providerCatalogRows").textContent, "");
        assert.match(env.document.querySelector("#providerCatalog").textContent, /No fue posible consultar el despliegue/);
    } finally { env.close(); }
});

test("STP histórico no compatible conserva su estado visible y permite retirarlo sin ofrecer reactivación", async () => {
    const env = await open("clientId=merchant-a", url => {
        if (url.pathname === "/api/validation-providers") return response({
            ...bank, policy: { ...bank.policy, providers: { ...bank.policy.providers, verificamex: { ...bank.policy.providers.verificamex, enabled: true } } },
            configured: { ...bank.configured, verificamex: true, stpEnvironmentSupported: false }
        });
        if (url.pathname === "/api/provider-services") {
            const data = catalogFor("merchant-a");
            data.catalog[0].environmentSupported = false;
            data.catalog[0].active = false;
            return response(data);
        }
        return undefined;
    }, "admin");
    try {
        const stp = env.document.querySelector("#stpEnabled");
        const primary = env.document.querySelector("#primaryProvider");
        assert.equal(stp.checked, true);
        assert.equal(stp.disabled, false);
        assert.equal(primary.value, "stp");
        assert.equal(primary.querySelectorAll("option").find(item => item.value === "stp").disabled, true);
        assert.match(env.document.querySelector("#stpConfiguration").textContent, /No disponible en este entorno/);
        assert.match(env.document.querySelector("#providerCatalogRows").textContent, /No compatible en este entorno/);
        stp.checked = false;
        await stp.emit("change");
        assert.equal(stp.disabled, true);
        assert.equal(primary.value, "verificamex");
    } finally { env.close(); }
});