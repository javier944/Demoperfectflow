/** Comprueba la página real de proveedores (3 columnas identidad + banco) con respuestas sintéticas. */
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { openHtmlPage } from "./helpers/html-dom.js";

const frontend = fileURLToPath(new URL("..", import.meta.url));
const catalogFor = clientId => ({
    catalog: [
        { id: "stp", name: `STP ${clientId}`, status: "integrated", configured: true, active: true, capabilities: [{ id: "bank_validation", label: "Validación bancaria", integrated: true }] },
        { id: "aws", name: "Amazon AWS", status: "integrated", configured: true, active: true, capabilities: [{ id: "aws_face_liveness", label: "Face Liveness", integrated: true }] },
        { id: "adobe-sign", name: "Adobe Sign", status: "candidate", configured: false, active: false, capabilities: [{ id: "electronic_signature", label: "Firma electrónica", integrated: false }] }
    ],
    services: [
        { id: "bank_validation", label: "Validación bancaria", required: true, primaryProvider: "stp", complementaryProviders: [], fallbackProvider: null, enabled: true, configured: true, editable: true, reason: "Política vigente" },
        { id: "identity_pld", label: "Identidad PLD", required: clientId !== "merchant-b", primaryProvider: "aws", complementaryProviders: ["verificamex", "gridfs"], fallbackProvider: "verificamex", enabled: clientId !== "merchant-b", configured: true, editable: clientId !== "merchant-b", reason: "Modo híbrido" },
        { id: "electronic_signature", label: "Firma electrónica", required: false, primaryProvider: null, complementaryProviders: [], fallbackProvider: null, enabled: false, configured: false, editable: false, reason: "Sin integración" }
    ],
    warnings: [{ code: "SIGNATURE_PENDING", message: "Firma electrónica pendiente" }], configurationVersion: 3
});
const bank = {
    policy: { version: 3, primaryProvider: "stp", fallbackEnabled: false, providers: { stp: { enabled: true, timeoutSeconds: 15, intervalSeconds: 60, observationMinutes: 5 }, verificamex: { enabled: false, timeoutSeconds: 15, intervalSeconds: 15, observationMinutes: 5 } } },
    configured: { stp: true, stpEnvironmentEnabled: true, verificamex: false }
};
const identity = {
    pldEnabled: true,
    policy: {
        version: 2,
        primaryProvider: "aws",
        officialComplement: "verificamex",
        fallbackEnabled: true,
        providers: {
            aws: { enabled: true, timeoutSeconds: 15 },
            verificamex: { enabled: true, timeoutSeconds: 15 }
        }
    },
    configured: {
        aws: true,
        awsCaptureReady: true,
        awsLivenessCaptureIntegrated: true,
        awsRegion: "us-east-2",
        awsLivenessRegion: "us-east-1",
        awsLivenessRegionSupported: true,
        verificamex: true
    }
};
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
        if (url.pathname === "/api/identity-providers") return response({ ...identity, pldEnabled: url.searchParams.get("clientId") !== "merchant-b" });
        if (url.pathname === "/api/identity-providers/history") return response({ rows: [], total: 0, page: 1, pageSize: 20 });
        if (url.pathname === "/api/provider-services") return response(catalogFor(url.searchParams.get("clientId")));
        throw new Error("Petición inesperada: " + url.pathname);
    }
});

test("catálogo, identidad PLD 3 columnas sin costos internos y bloqueo para rol sistemas", async () => {
    const env = await open("clientId=merchant-a");
    try {
        const catalog = env.document.querySelector("#providerCatalogRows");
        assert.match(catalog.textContent, /STP merchant-a/);
        assert.match(catalog.textContent, /Amazon AWS.*Activo · configuración local/);
        assert.match(catalog.textContent, /Adobe Sign.*Pendiente de integración/);
        assert.equal(catalog.querySelectorAll("input, button, select").length, 0);
        assert.match(env.document.querySelector("#providerServiceRows").textContent, /Identidad PLD/);
        assert.equal(env.document.querySelector("#providerSettings").disabled, true);
        assert.equal(env.document.querySelector("#identityProviderSettings").disabled, true);
        assert.equal(env.document.querySelector("#providerCosts"), null);
        assert.equal(env.document.querySelector("#providerBillingLink").hidden, true);
        assert.equal(env.calls.some(call => new URL(call.url).pathname === "/api/provider-costs"), false);
        assert.match(env.document.querySelector("#identityCoverageTitle").textContent, /Controles previstos · evidencia pendiente/);
        assert.match(env.document.querySelector("#identityBillingHint").textContent, /pld_identity_verification_aws/);
    } finally { env.close(); }
});

test("modo solo un proveedor AWS advierte servicios descubiertos en vivo y sin umbrales", async () => {
    const env = await open("clientId=merchant-a", () => undefined, "admin");
    try {
        assert.equal(env.document.querySelector("#awsIdentityInputs").querySelectorAll("input").length, 1);
        assert.equal(env.document.querySelector("#verificamexIdentityInputs").querySelectorAll("input").length, 1);
        const verCheck = env.document.querySelector("#verificamexIdentityEnabled");
        verCheck.checked = false;
        await verCheck.emit("change");
        assert.match(env.document.querySelector("#identityOrderSummary").textContent, /Solo un proveedor: Amazon AWS/);
        assert.match(env.document.querySelector("#identityCoverageTitle").textContent, /Cobertura incompleta/);
        const coverageText = env.document.querySelector("#identityCoverageList").textContent;
        assert.match(coverageText, /INE \(Lista Nominal\)/);
        assert.match(coverageText, /CURP \(RENAPO\)/);
        assert.match(coverageText, /Respaldo automático/);
        assert.equal(env.document.querySelectorAll("#identityCoverageList .providers__item--critical").length, 2);
        assert.match(coverageText, /Evidencia no disponible: Video completo/);
    } finally { env.close(); }
});

test("selección explícita y cambio de comercio limpian resultados anteriores antes de consultar", async () => {
    const env = await open("");
    try {
        assert.equal(env.calls.filter(call => new URL(call.url).pathname === "/api/provider-services").length, 0);
        assert.equal(env.calls.filter(call => new URL(call.url).pathname === "/api/identity-providers").length, 0);
        const field = env.document.querySelector("#providerClientId");
        field.value = "merchant-a";
        await field.emit("input");
        await env.document.querySelector("#reloadProviders").click();
        assert.match(env.document.querySelector("#providerCatalogRows").textContent, /merchant-a/);
        field.value = "merchant-b";
        await field.emit("input");
        assert.equal(env.document.querySelector("#providerCatalogRows").textContent, "");
        assert.equal(env.document.querySelector("#providerServiceRows").textContent, "");
        assert.equal(env.document.querySelector("#stpTimeout").value, "");
        assert.equal(env.document.querySelector("#awsIdentityTimeout").value, "");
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

test("pestañas conservan formularios y deep links sin consultas duplicadas", async () => {
    const env = await open("clientId=merchant-a#providerIdentityTitle", () => undefined, "admin");
    try {
        const tab = id => env.document.querySelector("#" + id);
        assert.equal(tab("providerIdentityTab").getAttribute("aria-selected"), "true");
        assert.equal(tab("providerIdentityPanel").hidden, false);
        assert.equal(tab("providerCatalog").hidden, true);
        const calls = env.calls.length;
        tab("identityChangeReason").value = "Motivo pendiente de guardar";
        await tab("providerAuditTab").click();
        assert.equal(tab("providerAuditPanel").hidden, false);
        await tab("providerAuditTab").emit("keydown", { key: "Home" });
        assert.equal(tab("providerCatalog").hidden, false);
        await tab("providerIdentityTab").click();
        assert.equal(tab("identityChangeReason").value, "Motivo pendiente de guardar");
        assert.equal(env.calls.length, calls);
    } finally { env.close(); }
});

test("captura AWS pendiente: configuración histórica no se puede reactivar ni guardar como apta", async () => {
    const env = await open("clientId=merchant-a#providerIdentityTitle", url => {
        if (url.pathname === "/api/identity-providers") return response({ ...identity, configured: { ...identity.configured, awsCaptureReady: false, awsLivenessCaptureIntegrated: false } });
        if (url.pathname === "/api/provider-services") {
            const data = catalogFor("merchant-a");
            const aws = data.catalog.find(item => item.id === "aws");
            Object.assign(aws, { configured: false, captureIntegrated: false, activatable: false });
            data.services[1].coverage = { completeCoverage: false, uncoveredServices: [{ label: "Captura Face Liveness pendiente" }] };
            data.services[1].configured = false;
            return response(data);
        }
    }, "admin");
    try {
        const aws = env.document.querySelector("#awsIdentityEnabled");
        const primary = env.document.querySelector("#identityPrimaryProvider");
        const save = env.document.querySelector("#saveIdentityProviders");
        assert.equal(aws.checked, true);
        assert.equal(aws.disabled, false);
        assert.equal(primary.value, "aws");
        assert.equal(primary.querySelectorAll("option").find(option => option.value === "aws").disabled, true);
        assert.equal(save.disabled, true);
        assert.match(env.document.querySelector("#identityCoverageTitle").textContent, /Cobertura incompleta/);
        assert.match(env.document.querySelector("#awsIdentityConfiguration").textContent, /Captura oficial/);
        assert.match(env.document.querySelector("#providerCatalogRows").textContent, /captura pendiente/);
        assert.match(env.document.querySelector("#providerServiceRows").textContent, /Captura Face Liveness pendiente/);
        aws.checked = false;
        await aws.emit("change");
        assert.equal(aws.disabled, true);
        assert.equal(primary.value, "verificamex");
        assert.equal(save.disabled, false);
        assert.match(env.document.querySelector("#identityCoverageTitle").textContent, /Controles previstos/);
    } finally { env.close(); }
});

test("matriz completa: asignaciones heredadas, control deshabilitado y combinaciones no ejecutables bloquean guardado", async () => {
    const env = await open("clientId=merchant-a", () => undefined, "admin");
    try {
        const select = id => env.document.querySelector("#identityAssignment_" + id);
        const save = env.document.querySelector("#saveIdentityProviders");
        assert.equal(env.document.querySelector("#identityAssignmentRows").querySelectorAll("tr").length, 6);
        for (const id of ["ine_ocr_front", "ine_ocr_back", "face_comparison", "face_liveness"]) assert.equal(select(id).value, "aws");
        for (const id of ["ine_nominal", "curp_renapo"]) assert.equal(select(id).value, "verificamex");
        const assign = async (id, value) => {
            select(id).value = value;
            await select(id).emit("change");
        };
        await assign("ine_nominal", "none");
        env.document.querySelector("#identityChangeReason").value = "No enviar un borrador incompleto";
        await env.document.querySelector("#identityProvidersForm").emit("submit");
        assert.match(env.document.querySelector("#identityProviderFeedback").textContent, /Sin proveedor/);
        assert.equal(save.disabled, true);
        assert.match(env.document.querySelector("#identityCoverageList").textContent, /Sin proveedor/);
        await assign("ine_nominal", "aws");
        assert.equal(save.disabled, true);
        assert.match(env.document.querySelector("#identityCoverageList").textContent, /Amazon AWS no realiza esta comprobación oficial/);
        await assign("ine_nominal", "verificamex");
        await assign("face_comparison", "verificamex");
        assert.equal(save.disabled, true);
        assert.match(env.document.querySelector("#identityCoverageList").textContent, /no admite dividir estas etapas/);
        await assign("face_comparison", "aws");
        assert.equal(save.disabled, false);
        const primary = env.document.querySelector("#identityPrimaryProvider");
        primary.value = "verificamex";
        await primary.emit("change");
        for (const row of env.document.querySelector("#identityAssignmentRows").querySelectorAll("select")) assert.equal(row.value, "verificamex");
        assert.equal(save.disabled, true);
        assert.match(env.document.querySelector("#identityCoverageList").textContent, /AWS no sustituye a Verificamex/);
        const fallback = env.document.querySelector("#identityFallback");
        fallback.checked = false;
        await fallback.emit("change");
        assert.equal(save.disabled, false);
        assert.equal(env.calls.filter(call => call.options?.method === "PUT").length, 0);
    } finally { env.close(); }
});

test("matriz explícita de política previa incompatible no oculta controles faltantes ni habilita guardado", async () => {
    const serviceAssignments = {
        ine_ocr_front: "aws", ine_ocr_back: "aws", face_comparison: "aws", face_liveness: "aws",
        ine_nominal: "none", curp_renapo: "verificamex"
    };
    const env = await open("clientId=merchant-a", url => {
        if (url.pathname === "/api/identity-providers") return response({
            ...identity, policy: { ...identity.policy, serviceAssignments }
        });
    }, "admin");
    try {
        assert.equal(env.document.querySelector("#identityAssignment_ine_nominal").value, "none");
        assert.equal(env.document.querySelector("#saveIdentityProviders").disabled, true);
        assert.match(env.document.querySelector("#identityCoverageTitle").textContent, /Cobertura incompleta/);
        const field = env.document.querySelector("#providerClientId");
        field.value = "merchant-b";
        await field.emit("input");
        for (const select of env.document.querySelector("#identityAssignmentRows").querySelectorAll("select")) {
            assert.equal(select.value, "");
            assert.equal(select.disabled, true);
        }
    } finally { env.close(); }
});
test("PLD desactivado: campo de configuración bloqueado para admin sin impedir el banco", async () => {
    const env = await open("clientId=merchant-b", () => undefined, "admin");
    try {
        const fields = env.document.querySelector("#identityProviderSettings");
        const save = env.document.querySelector("#saveIdentityProviders");
        assert.equal(fields.disabled, true);
        assert.equal(save.disabled, true);
        assert.equal(env.document.querySelector("#providerSettings").disabled, false);
        assert.match(env.document.querySelector("#providerIdentityTab").textContent, /Identidad PLD · desactivado/);
        env.document.querySelector("#identityChangeReason").value = "Intento de guardado con PLD desactivado";
        await env.document.querySelector("#identityProvidersForm").emit("submit");
        assert.equal(env.calls.filter(call => new URL(call.url).pathname === "/api/identity-providers" && call.options?.method === "PUT").length, 0);
        const field = env.document.querySelector("#providerClientId");
        field.value = "merchant-a";
        await field.emit("input");
        assert.equal(fields.disabled, true);
        await env.document.querySelector("#reloadProviders").click();
        assert.equal(fields.disabled, false);
        assert.equal(save.disabled, false);
        assert.equal(env.document.querySelector("#providerIdentityTab").textContent.trim(), "Identidad PLD");
    } finally { env.close(); }
});

test("no habilita el formulario PLD sin confirmación explícita de estado activo", async () => {
    const env = await open("clientId=merchant-a", url => {
        if (url.pathname === "/api/identity-providers") {
            const { pldEnabled, ...withoutStatus } = identity;
            return response(withoutStatus);
        }
    }, "admin");
    try {
        assert.equal(env.document.querySelector("#identityProviderSettings").disabled, true);
        env.document.querySelector("#identityChangeReason").value = "No se confirma la activación de PLD";
        await env.document.querySelector("#identityProvidersForm").emit("submit");
        assert.equal(env.calls.filter(call => new URL(call.url).pathname === "/api/identity-providers" && call.options?.method === "PUT").length, 0);
    } finally { env.close(); }
});