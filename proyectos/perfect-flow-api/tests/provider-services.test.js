import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import BankValidationPolicy from "../src/models/BankValidationPolicy.js";
import BankValidationPolicyChange from "../src/models/BankValidationPolicyChange.js";
import IdentityProviderPolicy from "../src/models/IdentityProviderPolicy.js";
import IdentityProviderPolicyChange from "../src/models/IdentityProviderPolicyChange.js";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { defaultBankProviderPolicy } from "../src/utils/bankProviderPolicy.js";
import { AWS_LIVENESS_CAPTURE_INTEGRATED } from "../src/utils/identityProviderConfiguration.js";
import { getBankProviderConfiguration, validateBankProviderActivation } from "../src/utils/bankProviderConfiguration.js";
import { buildProviderServicesOverview } from "../src/services/providerServices.service.js";
import { readBankProviderPolicy, saveBankProviderPolicy } from "../src/services/bankProviderPolicy.service.js";
import { getProviderServices } from "../src/controllers/providerServices.controller.js";
import { requireInfrastructure } from "../src/backoffice/internalAuth.js";
import internalRoutes from "../src/backoffice/internal.routes.js";

// Datos sintéticos. No se consulta ningún endpoint de proveedores.
const stpEnv = {
    NODE_ENV: "development",
    STP_ENABLED: "true",
    STP_EMPRESA: "TEST",
    STP_CUENTA_ORDENANTE: "000000000000000000",
    STP_NOMBRE_ORDENANTE: "ORDENANTE DE PRUEBA",
    STP_RFC_CURP_ORDENANTE: "AAA010101AAA",
    STP_PRIVATE_KEY_PATH: path.join(tmpdir(), randomUUID(), "fixture-not-a-key.pem"),
    STP_INSTITUTIONS_JSON: '{"721":"90721"}',
    STP_LATITUDE: "19.4",
    STP_LONGITUDE: "-99.1",
};
const configured = {
    ...stpEnv,
    VERIFICAMEX_API_KEY: "token-sintetico-no-publicar",
    PLD_EVIDENCE_KEY: "f".repeat(64),
    PLD_IDENTITY_ENABLED: "true",
    AWS_ACCESS_KEY_ID: "candidato-sintetico",
    ADOBE_SIGN_API_KEY: "candidato-sintetico",
};
const findService = (data, id) => data.services.find(row => row.id === id);
const findProvider = (data, id) => data.catalog.find(row => row.id === id);
const vmexPrimary = () => {
    const policy = defaultBankProviderPolicy();
    policy.primaryProvider = "verificamex";
    policy.providers.stp.enabled = false;
    policy.providers.verificamex.enabled = true;
    return policy;
};

test("catálogo de solo lectura describe integración y candidatos sin declarar éxito remoto", () => {
    const policy = defaultBankProviderPolicy();
    const data = buildProviderServicesOverview(policy, {});
    assert.equal(data.configurationVersion, 0);
    assert.equal(findService(data, "bank_validation").primaryProvider, "stp");
    assert.equal(findService(data, "bank_validation").configured, false);
    assert.equal(findService(data, "bank_validation").editable, true);
    assert.ok(data.warnings.some(warning => warning.code === "BANK_PRIMARY_UNCONFIGURED"));
    assert.ok(data.warnings.some(warning => warning.code === "STP_TEST_ENDPOINTS"));
    const awsProvider = findProvider(data, "aws");
    assert.equal(awsProvider.status, "integrated");
    assert.equal(awsProvider.active, false);
    assert.equal(awsProvider.configured, false);
    assert.equal(awsProvider.activatable, false);
    assert.equal(awsProvider.captureIntegrated, AWS_LIVENESS_CAPTURE_INTEGRATED);
    assert.ok(data.warnings.some(warning => warning.code === "AWS_LIVENESS_CAPTURE_UNAVAILABLE"));
    assert.equal(awsProvider.capabilities.find(capability => capability.id === "face_liveness").integrated, AWS_LIVENESS_CAPTURE_INTEGRATED);
    assert.ok(awsProvider.capabilities.some(capability => capability.integrated));
    const adobe = findProvider(data, "adobe-sign");
    assert.equal(adobe.status, "candidate");
    assert.equal(adobe.active, false);
    assert.equal(adobe.configured, false);
    assert.ok(adobe.capabilities.every(capability => !capability.integrated));
    assert.equal(findService(data, "document_reading").enabled, false);
    assert.equal(findService(data, "electronic_signature").primaryProvider, null);
    assert.equal(findService(data, "email_verification").editable, false);
});

test("refleja política de banco y respaldo sin publicar valores de configuración ni activar candidatos", () => {
    const policy = vmexPrimary();
    policy.version = 5;
    policy.providers.stp.enabled = true;
    policy.fallbackEnabled = true;
    const data = buildProviderServicesOverview(policy, configured, { pldEnabled: true });
    assert.equal(data.configurationVersion, 5);
    const bank = findService(data, "bank_validation");
    assert.equal(bank.primaryProvider, "verificamex");
    assert.equal(bank.fallbackProvider, "stp");
    assert.equal(bank.configured, true);
    assert.equal(findProvider(data, "stp").active, false);
    assert.equal(findProvider(data, "verificamex").active, true);
    assert.equal(findService(data, "identity_pld").configured, true);
    assert.ok(findService(data, "identity_pld").complementaryProviders.includes("gridfs"));
    assert.equal(findService(data, "identity_pld").editable, true);
    const encoded = JSON.stringify(data);
    for (const privateValue of [configured.VERIFICAMEX_API_KEY, configured.PLD_EVIDENCE_KEY,
        configured.STP_PRIVATE_KEY_PATH, configured.STP_CUENTA_ORDENANTE, configured.AWS_ACCESS_KEY_ID]) {
        assert.ok(!encoded.includes(privateValue));
    }
    assert.equal(findProvider(data, "aws").active, false);
    assert.equal(findProvider(data, "adobe-sign").configured, false);
    assert.equal(findService(data, "rfc_calculation").primaryProvider, "perfectflow");
});

test("respaldo no configurado no reemplaza al principal ni aparece como ruta activa", () => {
    const policy = vmexPrimary();
    policy.providers.stp.enabled = true;
    policy.fallbackEnabled = true;
    const data = buildProviderServicesOverview(policy, { ...configured, STP_ENABLED: "false" }, {});
    const bank = findService(data, "bank_validation");
    assert.equal(bank.fallbackProvider, "stp");
    assert.equal(bank.configured, true);
    assert.equal(findProvider(data, "stp").active, false);
    assert.ok(data.warnings.some(warning => warning.code === "BANK_FALLBACK_UNCONFIGURED"));
});

test("STP de pruebas no se presenta como apto para producción aunque tenga los requisitos locales", () => {
    const policy = defaultBankProviderPolicy();
    policy.providers.verificamex.enabled = true;
    policy.fallbackEnabled = true;
    const env = { ...configured, NODE_ENV: "production" };
    const local = getBankProviderConfiguration(env);
    assert.equal(local.stp, true);
    assert.equal(local.stpEnvironmentSupported, false);
    assert.match(validateBankProviderActivation(policy, local)[0], /pruebas/);
    const data = buildProviderServicesOverview(policy, env, {});
    const stp = findProvider(data, "stp");
    assert.equal(stp.configured, true);
    assert.equal(stp.environmentSupported, false);
    assert.equal(stp.active, false);
    assert.equal(findService(data, "bank_validation").primaryProvider, "stp");
    assert.equal(findService(data, "bank_validation").configured, false);
    assert.ok(data.warnings.some(warning => warning.code === "STP_PRODUCTION_UNSUPPORTED"));
});

test("PLD depende de entorno y política y exige el archivo seguro y webhook válido", () => {
    const policy = vmexPrimary();
    const disabled = buildProviderServicesOverview(policy, configured, { pldEnabled: false });
    assert.equal(findService(disabled, "identity_pld").enabled, false);
    assert.equal(findService(disabled, "identity_pld").required, false);
    assert.equal(findService(disabled, "identity_pld").editable, false);
    assert.equal(findService(disabled, "identity_pld").activatable, false);
    assert.equal(findService(disabled, "bank_validation").editable, true);
    for (const environment of [{ ...configured, PLD_IDENTITY_ENABLED: "false" }, { ...configured, PLD_IDENTITY_ENABLED: undefined }]) {
        const off = buildProviderServicesOverview(policy, environment, { pldEnabled: true });
        assert.equal(findService(off, "identity_pld").editable, false);
    }
    assert.equal(findService(disabled, "pld_evidence_storage").enabled, true);
    const invalid = buildProviderServicesOverview(policy, {
        ...configured, PLD_EVIDENCE_KEY: "incorrecta", VERIFICAMEX_WEBHOOK_URL: "http://invalid.test",
    }, { pldEnabled: true });
    assert.equal(findService(invalid, "identity_pld").configured, false);
    assert.equal(findService(invalid, "pld_evidence_storage").configured, false);
    assert.ok(invalid.warnings.some(warning => warning.code === "IDENTITY_PLD_UNCONFIGURED"));
    assert.ok(invalid.warnings.some(warning => warning.code === "PLD_STORAGE_UNCONFIGURED"));
});

test("validaciones de activación local impiden marcar proveedores sin soporte o configuración", () => {
    const policy = vmexPrimary();
    assert.equal(validateBankProviderActivation(policy, getBankProviderConfiguration({})).length, 1);
    const config = getBankProviderConfiguration(configured);
    assert.deepEqual(validateBankProviderActivation(policy, config), []);
    policy.providers.stp.enabled = true;
    policy.fallbackEnabled = true;
    assert.equal(validateBankProviderActivation(policy, getBankProviderConfiguration({
        ...configured, STP_INSTITUTIONS_JSON: "mal-json",
    })).length, 1);
    policy.primaryProvider = "aws";
    assert.throws(() => buildProviderServicesOverview(policy, configured), { code: "BANK_PROVIDER_POLICY_INVALID" });
});

test("nueva ruta GET exige infraestructura y no existe PUT para capacidades no ejecutables", () => {
    const routes = internalRoutes.stack.filter(layer => layer.route?.path === "/provider-services");
    assert.equal(routes.length, 1);
    assert.deepEqual(routes[0].route.methods, { get: true });
    assert.ok(routes[0].route.stack.some(layer => layer.handle === requireInfrastructure));
    let passed = false;
    const response = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
    };
    requireInfrastructure({ backofficeAuthScope: "merchant" }, response, () => { passed = true; });
    assert.equal(passed, false);
    assert.equal(response.statusCode, 403);
});

test("versión y auditoría se conservan ante una activación inválida; los registros previos siguen consultables", async t => {
    const memory = installMemoryDatabase([BankValidationPolicy, BankValidationPolicyChange, IdentityProviderPolicy, IdentityProviderPolicyChange, MerchantRiskPolicy]);
    t.after(() => memory.restore());
    const keys = Object.keys(configured).concat(["VERIFICAMEX_WEBHOOK_URL", "VERIFICAMEX_WEBHOOK_SECRET", "PERFECT_FLOW_DEPLOYMENT_CLIENT_ID"]);
    const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    for (const key of keys) delete process.env[key];
    t.after(() => {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });
    const actor = { role: "admin", userId: "fixture", username: "operador" };
    const input = { ...vmexPrimary(), expectedVersion: 0, changeId: randomUUID(), reason: "Prueba de política" };
    const old = await readBankProviderPolicy();
    assert.equal(old.version, 0);
    assert.equal(old.primaryProvider, "stp");
    await assert.rejects(saveBankProviderPolicy(input, actor), { code: "BANK_PROVIDER_CONFIGURATION_REQUIRED" });
    assert.equal(await BankValidationPolicy.countDocuments({}), 0);
    assert.equal(await BankValidationPolicyChange.countDocuments({}), 0);
    // Sólo token sintético; la validación no llama al proveedor.
    process.env.VERIFICAMEX_API_KEY = configured.VERIFICAMEX_API_KEY;
    process.env.NODE_ENV = "production";
    const saved = await saveBankProviderPolicy(input, actor);
    assert.equal(saved.version, 1);
    assert.equal(saved.primaryProvider, "verificamex");
    const fallback = {
        ...vmexPrimary(), expectedVersion: 1, changeId: randomUUID(), reason: "Prueba de respaldo sin llave",
        fallbackEnabled: true, providers: { ...vmexPrimary().providers, stp: { ...vmexPrimary().providers.stp, enabled: true } },
    };
    await assert.rejects(saveBankProviderPolicy(fallback, actor), { code: "BANK_PROVIDER_CONFIGURATION_REQUIRED" });
    Object.assign(process.env, stpEnv);
    // El archivo inexistente de prueba no puede marcarse como listo en una política modificada.
    await assert.rejects(saveBankProviderPolicy(fallback, actor), { code: "BANK_PROVIDER_CONFIGURATION_REQUIRED" });
    process.env.NODE_ENV = "production";
    await assert.rejects(saveBankProviderPolicy(fallback, actor), {
        code: "BANK_PROVIDER_CONFIGURATION_REQUIRED",
        message: /pruebas/,
    });
    assert.equal((await readBankProviderPolicy()).version, 1);
    assert.equal(await BankValidationPolicyChange.countDocuments({}), 1);
    delete process.env.VERIFICAMEX_API_KEY;
    const replay = await saveBankProviderPolicy(input, actor);
    assert.equal(replay.alreadyApplied, true);
    const unchanged = await saveBankProviderPolicy({
        ...vmexPrimary(), expectedVersion: 1, changeId: randomUUID(), reason: "Prueba sin cambios",
    }, actor);
    assert.equal(unchanged.unchanged, true);
    const response = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
    };
    await getProviderServices({ query: {}, requestId: "fixture" }, response);
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.data.configurationVersion, 1);
    assert.equal(response.body.data.services.find(service => service.id === "bank_validation").configured, false);
});

test("Matriz de combinaciones inválidas y concurrencia optimista en política de proveedores", async t => {
    const memory = installMemoryDatabase([BankValidationPolicy, BankValidationPolicyChange]);
    t.after(() => memory.restore());
    const previousKey = process.env.VERIFICAMEX_API_KEY;
    process.env.VERIFICAMEX_API_KEY = configured.VERIFICAMEX_API_KEY;
    t.after(() => {
        if (previousKey === undefined) delete process.env.VERIFICAMEX_API_KEY;
        else process.env.VERIFICAMEX_API_KEY = previousKey;
    });
    const admin = { role: "admin", userId: "admin-1", username: "admin" };
    // Roles sin permiso de escritura
    for (const role of ["auditor", "systems", "operator"]) {
        await assert.rejects(
            saveBankProviderPolicy({ ...vmexPrimary(), expectedVersion: 0, changeId: randomUUID(), reason: "Cambio no permitido" }, { role, userId: "u1", username: role }),
            { code: "PROVIDER_ADMIN_REQUIRED", status: 403 }
        );
    }
    // Combinaciones inválidas de política
    const invalidCases = [
        { label: "ambos apagados", mutate: p => { p.providers.stp.enabled = false; p.providers.verificamex.enabled = false; } },
        { label: "principal apagado", mutate: p => { p.primaryProvider = "stp"; p.providers.stp.enabled = false; p.providers.verificamex.enabled = true; } },
        { label: "respaldo con un solo activo", mutate: p => { p.fallbackEnabled = true; } },
        { label: "timeout 0", mutate: p => { p.providers.verificamex.timeoutSeconds = 0; } },
        { label: "timeout 46", mutate: p => { p.providers.verificamex.timeoutSeconds = 46; } },
        { label: "intervalo STP < 37", mutate: p => { p.providers.stp.intervalSeconds = 36; } },
        { label: "intervalo Verificamex < 5", mutate: p => { p.providers.verificamex.intervalSeconds = 4; } },
        { label: "intervalo mayor a ventana", mutate: p => { p.providers.verificamex.observationMinutes = 1; p.providers.verificamex.intervalSeconds = 61; } },
        { label: "candidato AWS como principal", mutate: p => { p.primaryProvider = "aws"; } },
        { label: "candidato Adobe como principal", mutate: p => { p.primaryProvider = "adobe-sign"; } },
    ];
    for (const item of invalidCases) {
        const policy = vmexPrimary();
        item.mutate(policy);
        await assert.rejects(
            saveBankProviderPolicy({ ...policy, expectedVersion: 0, changeId: randomUUID(), reason: "Prueba inválida: " + item.label }, admin),
            { code: "INVALID_PROVIDER_POLICY", status: 400 },
            item.label
        );
    }
    // Frontera exacta del motivo: mínimo 10 caracteres y máximo 500
    for (const badReason of ["", "corto", "123456789", "a".repeat(501)]) {
        await assert.rejects(
            saveBankProviderPolicy({ ...vmexPrimary(), expectedVersion: 0, changeId: randomUUID(), reason: badReason }, admin),
            { code: "INVALID_PROVIDER_POLICY", status: 400 }
        );
    }
    // Guardado válido con exactamente 10 caracteres + conflicto de versión + conflicto de changeId con distinto payload
    const firstChangeId = randomUUID();
    const saved = await saveBankProviderPolicy({ ...vmexPrimary(), expectedVersion: 0, changeId: firstChangeId, reason: "1234567890" }, admin);
    assert.equal(saved.version, 1);
    await assert.rejects(
        saveBankProviderPolicy({ ...vmexPrimary(), expectedVersion: 0, changeId: randomUUID(), reason: "Versión desactualizada" }, admin),
        { code: "PROVIDER_POLICY_VERSION_CONFLICT", status: 409 }
    );
    await assert.rejects(
        saveBankProviderPolicy({ ...vmexPrimary(), expectedVersion: 0, changeId: firstChangeId, reason: "Mismo changeId distinto motivo" }, admin),
        { code: "PROVIDER_CHANGE_CONFLICT", status: 409 }
    );
    // Cambios concurrentes sobre la misma expectedVersion: exactamente uno avanza a versión 2 y el otro recibe 409
    const policyA = vmexPrimary();
    policyA.providers.verificamex.timeoutSeconds = 18;
    const policyB = vmexPrimary();
    policyB.providers.verificamex.timeoutSeconds = 22;
    const settled = await Promise.allSettled([
        saveBankProviderPolicy({ ...policyA, expectedVersion: 1, changeId: randomUUID(), reason: "Cambio concurrente A" }, admin),
        saveBankProviderPolicy({ ...policyB, expectedVersion: 1, changeId: randomUUID(), reason: "Cambio concurrente B" }, admin),
    ]);
    const fulfilled = settled.filter(item => item.status === "fulfilled");
    const rejected = settled.filter(item => item.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(fulfilled[0].value.version, 2);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, "PROVIDER_POLICY_VERSION_CONFLICT");
    assert.equal(rejected[0].reason.status, 409);
    assert.equal((await readBankProviderPolicy()).version, 2);
    assert.equal(await BankValidationPolicyChange.countDocuments({}), 2);
});

test("AWS histórico con región y credenciales presentes no equivale a captura operativa ni cobertura completa", () => {
    const identity = {
        version: 2, primaryProvider: "aws", officialComplement: "verificamex", fallbackEnabled: true,
        providers: { aws: { enabled: true, timeoutSeconds: 15 }, verificamex: { enabled: true, timeoutSeconds: 15 } }
    };
    const data = buildProviderServicesOverview(vmexPrimary(), {
        ...configured, AWS_SECRET_ACCESS_KEY: "fixture-secret", AWS_REGION: "us-east-2",
        AWS_REKOGNITION_LIVENESS_REGION: "us-east-1",
        AWS_LIVENESS_STREAM_ROLE_ARN: "arn:aws:iam::123456789012:role/perfectflow-liveness-fixture"
    }, { pldEnabled: true }, identity);
    const aws = findProvider(data, "aws"), pld = findService(data, "identity_pld");
    assert.equal(aws.backendConfigured, true);
    assert.equal(aws.configured, false);
    assert.equal(aws.active, false);
    assert.equal(pld.configured, false);
    assert.equal(pld.coverage.completeCoverage, false);
    assert.ok(pld.coverage.uncoveredServices.some(service => service.id === "face_liveness"));
    assert.ok(data.warnings.some(warning => warning.code === "AWS_LIVENESS_CAPTURE_UNAVAILABLE"));
});


test("OCR AWS independiente activo aunque PLD esté apagado y liveness no esté habilitado", () => {
    const independent = {
        policy: { version: 1, services: {
            ine_ocr_front: { enabled: true, primaryProvider: "aws", fallbackProvider: "verificamex" },
            face_liveness: { enabled: false, primaryProvider: "aws", fallbackProvider: null }
        } },
        configured: { ine_ocr_front: { aws: true, verificamex: true }, face_liveness: { aws: false } },
        warnings: []
    };
    const data = buildProviderServicesOverview(vmexPrimary(), { ...configured, PLD_IDENTITY_ENABLED: "false" },
        { pldEnabled: false }, undefined, independent);
    assert.equal(findService(data, "identity_pld").enabled, false);
    assert.equal(findService(data, "standalone_ine_ocr_front").enabled, true);
    assert.equal(findService(data, "standalone_ine_ocr_front").billingEventType, "identity_ocr_front");
    assert.equal(findService(data, "standalone_face_liveness").enabled, false);
    assert.equal(findProvider(data, "aws").active, true);
    assert.equal(findProvider(data, "aws").configured, true);
});