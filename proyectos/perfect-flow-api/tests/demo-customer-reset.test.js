import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import DemoResetAudit from "../src/models/DemoResetAudit.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { seedMerchant, authorizeProcessor, ProcessorAuthorization } from "./helpers/authFixtures.js";
import { demoCustomerDataModels, resetDemoCustomerData } from "../src/services/demoCustomerReset.service.js";
import Profile from "../src/models/WithdrawalProfile.js";
import Verification from "../src/models/AccountVerification.js";
import Retry from "../src/models/AccountValidationRetry.js";
import StpPennyTest from "../src/models/StpPennyTest.js";
import StpCallback from "../src/models/StpCallback.js";
import ProcessEvent from "../src/models/ProcessEvent.js";
import WithdrawalRiskLock from "../src/models/WithdrawalRiskLock.js";
import MerchantApiCredential from "../src/models/MerchantApiCredential.js";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import BillingEvent from "../src/models/BillingEvent.js";
import BackofficeBridgeCredential from "../src/models/BackofficeBridgeCredential.js";
import BankAccountControl from "../src/models/BankAccountControl.js";
import ProviderBillingAttempt from "../src/models/ProviderBillingAttempt.js";
import RiskAlert from "../src/models/RiskAlert.js";
import { defaultRiskPolicy } from "../src/services/risk/riskPolicy.js";

let memory, server, base;
const labDb = "perfectflow_demo_test";
const directSecret = "secreto-ficticio-de-reinicio-de-pruebas";
const labEnv = {
    NODE_ENV: "test",
    MONGO_URI: "mongodb://127.0.0.1:27028/" + labDb,
    DEMO_LAB_RESET_CLIENT_ID: "tenant",
    DEMO_LAB_RESET_DB_NAME: labDb,
    DEMO_LAB_DEDICATED: "true",
    DEMO_DIRECT_RESET_ENABLED: "true",
    DEMO_DIRECT_RESET_SECRET: directSecret,
    DEMO_BANK_VALIDATION_SIMULATION: "false",
    DEMO_BANK_VALIDATION_PROVIDER: "",
};
const previousLabEnv = [...Object.keys(labEnv), "DEMO_LAB_RESET_TEST_USER_IDS", "DEMO_LAB_RESET_SCOPE"]
    .map(key => [key, process.env[key]]);
const previousLabDb = mongoose.connection.name;
before(async () => {
    const app = (await import("../src/app.js")).default;
    memory = installMemoryDatabase(Object.values(mongoose.models));
    server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(() => {
    memory.clear();
    Object.assign(process.env, labEnv);
    delete process.env.DEMO_LAB_RESET_TEST_USER_IDS;
    delete process.env.DEMO_LAB_RESET_SCOPE;
    mongoose.connection.name = labDb;
});
after(async () => {
    await new Promise(resolve => server.close(resolve));
    memory.restore();
    mongoose.connection.name = previousLabDb;
    for (const [key, value] of previousLabEnv) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
});

// Centinelas válidos para comprobar que ninguna colección operativa queda fuera del reinicio.
async function fixture(Model, clientId, websiteUsernameId) {
    const doc = new Model({ clientId, websiteUsernameId });
    const tag = `${clientId}-${websiteUsernameId}-${Model.modelName}`;
    for (const path of Model.schema.requiredPaths()) {
        if (doc.get(path) != null) continue;
        const type = Model.schema.path(path);
        doc.set(path, type.schema ? {} : type.enumValues?.[0] ?? ({ String: tag, Number: 1, Date: new Date(), ObjectId: new mongoose.Types.ObjectId() })[type.instance]);
    }
    if (Model.schema.path("clabe")) doc.set("clabe", "014180140430065410");
    if (Model.schema.path("createdDate")) doc.set("createdDate", "2026-11-16");
    if (Model.schema.path("createdTime")) doc.set("createdTime", "12:00:00");
    if (Model.schema.path("startDate")) doc.set("startDate", "2026-11-16");
    if (Model.schema.path("endDate")) doc.set("endDate", "2026-11-16");
    if (Model.schema.path("claveRastreo")) doc.set("claveRastreo", ("AUDIT" + websiteUsernameId + clientId).replace(/[^A-Za-z0-9]/g, ""));
    if (Model.schema.path("operatorRole")) doc.set("operatorRole", "admin");
    return doc.save();
}

test("borra las colecciones operativas del cliente y conserva otros clientes, comercios y configuraciones", async () => {
    await seedMerchant("tenant", "test-key");
    await authorizeProcessor("tenant", "test");
    await BackofficeBridgeCredential.create({ clientId: "tenant", secretHash: "a".repeat(64) });
    await MerchantRiskPolicy.create({ clientId: "tenant", settings: defaultRiskPolicy(), updatedBy: "test-admin" });
    await BankAccountControl.create({ _id: "configured-block", clientId: "tenant", clabe: "014180140430065410", blocked: true });
    for (const Model of demoCustomerDataModels) {
        await fixture(Model, "tenant", "selected");
        await fixture(Model, "tenant", "other");
        await fixture(Model, "other-tenant", "selected");
    }
    const verification = await Verification.findOne({ clientId: "tenant", websiteUsernameId: "selected" });
    await Retry.create({ clientId: "tenant", verificationId: verification._id, transactionId: "retry-deposit", previousTrackingCode: "tracking", previousProviderStatus: "pending", status: "created" });
    const attempt = await StpPennyTest.findOne({ clientId: "tenant", websiteUsernameId: "selected" });
    await StpCallback.create({ fingerprint: "selected", attemptId: attempt._id, kind: "state" });
    const lockId = createHash("sha256").update(JSON.stringify(["tenant", "selected"])).digest("hex");
    await WithdrawalRiskLock.create({ _id: lockId });
    await ProcessEvent.create({ eventId: "selected-error", clientId: "tenant", websiteUsernameId: "selected", severity: "error", status: "error", code: "PROVIDER_ERROR", process: "bank_validation", phase: "incident", message: "Error de prueba" });
    const result = await resetDemoCustomerData("tenant", "selected");
    assert.ok(result.deletedCount > demoCustomerDataModels.length);
    for (const Model of demoCustomerDataModels) {
        assert.equal(await Model.countDocuments({ clientId: "tenant", websiteUsernameId: "selected" }), 0, Model.modelName);
        assert.equal(await Model.countDocuments({ clientId: "tenant", websiteUsernameId: "other" }), 1, Model.modelName);
        assert.equal(await Model.countDocuments({ clientId: "other-tenant", websiteUsernameId: "selected" }), 1, Model.modelName);
    }
    assert.equal(await Retry.countDocuments({}), 0);
    assert.equal(await StpCallback.countDocuments({}), 0);
    assert.equal(await WithdrawalRiskLock.countDocuments({ _id: lockId }), 0);
    assert.equal(await ProcessEvent.countDocuments({ clientId: "tenant", websiteUsernameId: "selected" }), 0);
    assert.equal(await MerchantApiCredential.countDocuments({ clientId: "tenant" }), 1);
    assert.equal(await MerchantRiskPolicy.countDocuments({ clientId: "tenant" }), 1);
    assert.equal(await BackofficeBridgeCredential.countDocuments({ clientId: "tenant" }), 1);
    assert.equal(await BankAccountControl.countDocuments({ clientId: "tenant" }), 1);
    assert.equal((await resetDemoCustomerData("tenant", "selected")).deletedCount, 0);
});

test("una falla intermedia revierte el borrado completo", async () => {
    await fixture(Profile, "tenant", "selected");
    await fixture(Verification, "tenant", "selected");
    const original = Profile.deleteMany;
    Profile.deleteMany = async () => { throw new Error("injected failure"); };
    try { await assert.rejects(resetDemoCustomerData("tenant", "selected"), /injected failure/); }
    finally { Profile.deleteMany = original; }
    assert.equal(await Verification.countDocuments({}), 1);
    assert.equal(await Profile.countDocuments({}), 1);
});

test("requiere autenticación y confirmación; funciona sin JWT y el monitor no recrea el perfil", async () => {
    await seedMerchant("tenant", "test-key");
    await fixture(Profile, "tenant", "selected");
    const headers = { "Content-Type": "application/json", "X-Client-Id": "tenant", "X-API-Key": "test-key", "X-Demo-Direct-Reset-Secret": directSecret };
    const reset = (body, head = headers) => fetch(base + "/api/v1/demo-lab/customer/reset", { method: "POST", headers: head, body: JSON.stringify(body) });
    assert.equal((await reset({ confirm: true, websiteUsernameId: "selected" }, { "Content-Type": "application/json" })).status, 401);
    assert.equal((await reset({ websiteUsernameId: "selected" })).status, 400);
    assert.equal((await reset({ confirm: true, websiteUsernameId: { $ne: null } })).status, 400);
    process.env.NODE_ENV = "production";
    assert.equal((await reset({ confirm: true, websiteUsernameId: "selected" }, { ...headers, "X-Demo-Direct-Reset-Secret": "incorrecto" })).status, 403);
    const response = await reset({ confirm: true, websiteUsernameId: "selected" }, { ...headers, "X-Forwarded-For": "192.0.2.10" });
    assert.equal(response.status, 200);
    assert.equal(await Profile.countDocuments({}), 0);
    const aggregate = ProcessEvent.aggregate;
    ProcessEvent.aggregate = async () => [];
    try {
        const events = await fetch(base + "/api/v1/customers/selected/events?customerName=Demo", { headers });
        assert.equal(events.status, 200);
    } finally { ProcessEvent.aggregate = aggregate; }
    assert.equal(await Profile.countDocuments({}), 0);
    const kyc = await fetch(base + "/api/v1/customers/selected/kyc-status?customerName=Demo", { headers });
    assert.equal(kyc.status, 200);
    assert.equal((await kyc.json()).alreadyVerified, false);
    assert.equal(await Profile.countDocuments({}), 0);
});

test("el reinicio individual exige el comercio y la base dedicada configurados", async () => {
    await seedMerchant("tenant", "test-key");
    await seedMerchant("other-tenant", "other-key");
    await fixture(Profile, "tenant", "selected");
    await fixture(Profile, "other-tenant", "selected");
    const reset = (clientId = "tenant", key = "test-key") => fetch(base + "/api/v1/demo-lab/customer/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Client-Id": clientId, "X-API-Key": key, "X-Demo-Direct-Reset-Secret": directSecret },
        body: JSON.stringify({ confirm: true, websiteUsernameId: "selected" }),
    });
    assert.equal((await reset("other-tenant", "other-key")).status, 403);
    mongoose.connection.name = "unrelated_db";
    assert.equal((await reset()).status, 403);
    mongoose.connection.name = labDb;
    process.env.MONGO_URI = "mongodb://mongo.example.invalid:27028/otra_base";
    assert.equal((await reset()).status, 403);
    assert.equal(await Profile.countDocuments({}), 2);
});

test("reinicio general exige credencial, confirmación exacta, autorización de operador y base y comercio designados", async () => {
    await seedMerchant("tenant", "test-key");
    await seedMerchant("other", "other-key");
    await fixture(Profile, "tenant", "custom-demo");
    const headers = { "Content-Type": "application/json", "X-Client-Id": "tenant", "X-API-Key": "test-key", "X-Demo-Direct-Reset-Secret": directSecret };
    const reset = (body, head = headers) => fetch(base + "/api/v1/demo-lab/reset", {
        method: "POST", headers: head, body: JSON.stringify(body)
    });
    const confirmation = { confirmation: "REINICIAR PRUEBAS" };
    const previous = {
        db: mongoose.connection.name,
        clientId: process.env.DEMO_LAB_RESET_CLIENT_ID,
        dbName: process.env.DEMO_LAB_RESET_DB_NAME
    };
    try {
        process.env.DEMO_LAB_RESET_CLIENT_ID = "tenant";
        process.env.DEMO_LAB_RESET_DB_NAME = "perfectflow_demo_test";
        mongoose.connection.name = "unrelated_db";
        assert.equal((await reset(confirmation, { "Content-Type": "application/json" })).status, 401);
        assert.equal((await reset({ confirm: true })).status, 400);
        assert.equal((await reset(confirmation)).status, 403);

        mongoose.connection.name = "perfectflow_demo_test";
        assert.equal((await reset(confirmation, { ...headers, "X-Client-Id": "other", "X-API-Key": "other-key", "X-Demo-Direct-Reset-Secret": directSecret })).status, 403);
        assert.equal((await reset(confirmation, { ...headers, "X-Demo-Direct-Reset-Secret": "incorrecto" })).status, 403);
        process.env.DEMO_DIRECT_RESET_ENABLED = "false";
        assert.equal((await reset(confirmation)).status, 403);
        assert.equal(await Profile.countDocuments({ clientId: "tenant" }), 1);
    } finally {
        process.env.NODE_ENV = "test";
        mongoose.connection.name = previous.db;
        for (const [key, value] of [
            ["DEMO_LAB_RESET_CLIENT_ID", previous.clientId],
            ["DEMO_LAB_RESET_DB_NAME", previous.dbName]
        ]) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
    }
});

test("reinicio general borra todos los usuarios del laboratorio, incluidas cuentas capturadas", async () => {
    const previous = {
        db: mongoose.connection.name,
        clientId: process.env.DEMO_LAB_RESET_CLIENT_ID,
        dbName: process.env.DEMO_LAB_RESET_DB_NAME
    };
    mongoose.connection.name = "perfectflow_demo_test";
    process.env.DEMO_LAB_RESET_CLIENT_ID = "tenant";
    process.env.DEMO_LAB_RESET_DB_NAME = mongoose.connection.name;
    try {
        await seedMerchant("tenant", "test-key");
        await seedMerchant("different", "unrelated-key");
        await authorizeProcessor("tenant", "test");
        await MerchantRiskPolicy.create({ clientId: "tenant", settings: defaultRiskPolicy(), updatedBy: "test-admin" });
        await BankAccountControl.create({ _id: "configured-block", clientId: "tenant", clabe: "014180140430065410", blocked: true });
        for (const Model of demoCustomerDataModels) {
            await fixture(Model, "tenant", "pf-lab-confirmed");
            await fixture(Model, "tenant", "adquirido-custom");
            await fixture(Model, "different", "adquirido-custom");
        }
        for (const clientId of ["tenant", "different"]) {
            const websiteUsernameId = "adquirido-custom";
            const verification = await Verification.findOne({ clientId, websiteUsernameId });
            await Retry.create({ clientId, verificationId: verification._id, transactionId: "retry",
                previousTrackingCode: "tracking", previousProviderStatus: "pending", status: "created" });
            const attempt = await StpPennyTest.findOne({ clientId, websiteUsernameId });
            await StpCallback.create({ fingerprint: clientId, attemptId: attempt._id, kind: "state" });
            const lockId = createHash("sha256").update(JSON.stringify([clientId, websiteUsernameId])).digest("hex");
            await WithdrawalRiskLock.create({ _id: lockId });
            await fixture(ProcessEvent, clientId, websiteUsernameId);
        }
        const reset = () => fetch(base + "/api/v1/demo-lab/reset", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Client-Id": "tenant", "X-API-Key": "test-key", "X-Demo-Direct-Reset-Secret": directSecret },
            body: JSON.stringify({ confirmation: "REINICIAR PRUEBAS", clientId: "different" })
        });
        const deleteProfiles = Profile.deleteMany;
        Profile.deleteMany = async () => { throw new Error("injected failure"); };
        try {
            assert.equal((await reset()).status, 500);
            assert.equal(await StpCallback.countDocuments({ fingerprint: "tenant" }), 1);
            assert.equal(await Verification.countDocuments({ clientId: "tenant" }), 2);
        } finally {
            Profile.deleteMany = deleteProfiles;
        }

        const response = await reset();
        const result = await response.json();
        assert.equal(response.status, 200);
        assert.equal(result.code, "DEMO_LAB_RESET");
        assert.equal(result.data.clientId, "tenant");
        assert.ok(result.data.deletedCount > demoCustomerDataModels.length * 2);
        for (const Model of [...demoCustomerDataModels, Retry, ProcessEvent]) {
            assert.equal(await Model.countDocuments({ clientId: "tenant" }), 0, Model.modelName);
            assert.equal(await Model.countDocuments({ clientId: "different" }), 1, Model.modelName);
        }
        assert.equal(await StpCallback.countDocuments({ fingerprint: "different" }), 1);
        assert.equal(await StpCallback.countDocuments({}), 1);
        assert.equal(await WithdrawalRiskLock.countDocuments({}), 1);
        assert.equal(await MerchantApiCredential.countDocuments({ clientId: "tenant" }), 1);
        assert.equal(await MerchantRiskPolicy.countDocuments({ clientId: "tenant" }), 1);
        assert.equal(await BankAccountControl.countDocuments({ clientId: "tenant" }), 1);
        assert.equal((await (await reset()).json()).data.deletedCount, 0);
    } finally {
        mongoose.connection.name = previous.db;
        for (const [key, value] of [
            ["DEMO_LAB_RESET_CLIENT_ID", previous.clientId],
            ["DEMO_LAB_RESET_DB_NAME", previous.dbName]
        ]) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
    }
});

test("reinicio de pruebas en base compartida borra solo usuarios registrados y conserva operaciones bancarias", async () => {
    mongoose.connection.name = "perfectflow";
    process.env.MONGO_URI = "mongodb+srv://test.invalid/perfectflow";
    process.env.DEMO_LAB_RESET_DB_NAME = "perfectflow";
    process.env.DEMO_LAB_RESET_TEST_USER_IDS = "pf-lab-confirmed,pf-lab-bank-validation";
    await seedMerchant("tenant", "test-key");
    await seedMerchant("other-tenant", "other-key");

    const fixtureOwners = [
        { clientId: "tenant", websiteUsernameId: "pf-lab-confirmed" },
        { clientId: "tenant", websiteUsernameId: "pf-lab-bank-validation" },
        { clientId: "tenant", websiteUsernameId: "pf-lab-unregistered" },
        { clientId: "tenant", websiteUsernameId: "customer-operational" },
        { clientId: "other-tenant", websiteUsernameId: "pf-lab-confirmed" },
    ];
    const [resettable, protectedOwner, ...preservedOwners] = fixtureOwners;
    for (const { clientId, websiteUsernameId } of fixtureOwners) {
        await fixture(Profile, clientId, websiteUsernameId);
        await fixture(RiskAlert, clientId, websiteUsernameId);
        await fixture(ProcessEvent, clientId, websiteUsernameId);
    }
    const resettableProfile = await Profile.findOne(resettable);
    const foreignEvent = await ProcessEvent.findOne({ clientId: "tenant", websiteUsernameId: "customer-operational" });
    foreignEvent.operationId = String(resettableProfile._id);
    await foreignEvent.save();
    const openBillingEvent = await fixture(BillingEvent, resettable.clientId, resettable.websiteUsernameId);
    assert.equal(openBillingEvent.status, "billable");
    assert.equal(openBillingEvent.billedDate, null);
    const accepted = await fixture(ProviderBillingAttempt, protectedOwner.clientId, protectedOwner.websiteUsernameId);
    accepted.bankProvider = "verificamex";
    accepted.orderAccepted = true;
    accepted.status = "accepted";
    await accepted.save();

    const confirmation = { confirmation: "REINICIAR PRUEBAS", websiteUsernameIds: ["customer-operational"] };
    const response = await fetch(base + "/api/v1/demo-lab/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Client-Id": "tenant", "X-API-Key": "test-key", "X-Demo-Direct-Reset-Secret": directSecret },
        body: JSON.stringify(confirmation),
    });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.code, "DEMO_LAB_RESET");
    assert.equal(result.data.scope, "registered_test_users");
    assert.equal(result.data.skippedCount, 1);
    assert.ok(result.data.deletedCount >= 3);
    assert.equal(result.data.counts[Profile.collection.name], 1);
    for (const Model of [Profile, RiskAlert, ProcessEvent]) {
        assert.equal(await Model.countDocuments(resettable), 0, Model.modelName);
        for (const owner of [protectedOwner, ...preservedOwners]) {
            assert.equal(await Model.countDocuments(owner), 1, Model.modelName);
        }
    }
    assert.equal(await ProviderBillingAttempt.countDocuments(protectedOwner), 1);
    assert.equal(await BillingEvent.countDocuments({ ...resettable, _id: openBillingEvent._id }), 1);
    assert.equal(await MerchantApiCredential.countDocuments({ clientId: "tenant" }), 1);
});

test("el alcance operativo exige autenticación, base y comercio designados y confirmación explícita", async () => {
    mongoose.connection.name = "perfectflow";
    Object.assign(process.env, {
        MONGO_URI: "mongodb+srv://test.invalid/perfectflow",
        DEMO_LAB_RESET_DB_NAME: "perfectflow",
        DEMO_LAB_RESET_SCOPE: "merchant_operational",
    });
    await seedMerchant("tenant", "test-key");
    await seedMerchant("other-tenant", "other-key");
    await fixture(Profile, "tenant", "customer-operational");

    const url = base + "/api/v1/demo-lab/reset";
    const auth = { "X-Client-Id": "tenant", "X-API-Key": "test-key", "X-Demo-Direct-Reset-Secret": directSecret };
    const otherAuth = { "X-Client-Id": "other-tenant", "X-API-Key": "other-key", "X-Demo-Direct-Reset-Secret": directSecret };
    const confirmation = "BORRAR HISTORIAL COMERCIO tenant";
    const reset = (value, headers = auth) => fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ confirmation: value }),
    });
    assert.equal((await fetch(url)).status, 401);
    const preview = await fetch(url, { headers: auth });
    const previewBody = await preview.json();
    assert.equal(preview.status, 200, JSON.stringify(previewBody));
    assert.equal(previewBody.code, "DEMO_LAB_RESET_SCOPE");
    assert.equal(previewBody.data.scope, "merchant_operational");
    assert.equal(previewBody.data.clientId, "tenant");
    assert.equal((await reset("REINICIAR PRUEBAS")).status, 400);
    assert.equal((await reset(confirmation + " ")).status, 400);
    assert.equal((await reset("BORRAR HISTORIAL COMERCIO other-tenant", otherAuth)).status, 403);

    mongoose.connection.name = "otra_base";
    assert.equal((await reset(confirmation)).status, 403);
    mongoose.connection.name = "perfectflow";
    process.env.MONGO_URI = "mongodb+srv://test.invalid/otra_base";
    assert.equal((await reset(confirmation)).status, 403);
    process.env.MONGO_URI = "mongodb+srv://test.invalid/perfectflow";
    process.env.DEMO_DIRECT_RESET_ENABLED = "false";
    assert.equal((await reset(confirmation)).status, 403);
    process.env.NODE_ENV = "test";
    assert.equal(await Profile.countDocuments({ clientId: "tenant" }), 1);
});

test("reinicio operativo borra historia bancaria y facturación de todo el comercio autenticado", async () => {
    mongoose.connection.name = "perfectflow";
    Object.assign(process.env, {
        MONGO_URI: "mongodb+srv://test.invalid/perfectflow",
        DEMO_LAB_RESET_DB_NAME: "perfectflow",
        DEMO_LAB_RESET_SCOPE: "merchant_operational",
        DEMO_LAB_RESET_TEST_USER_IDS: "pf-lab-confirmed",
    });
    await seedMerchant("tenant", "test-key");
    await seedMerchant("other-tenant", "other-key");
    await authorizeProcessor("tenant", "test");
    await BackofficeBridgeCredential.create({ clientId: "tenant", secretHash: "a".repeat(64) });
    await MerchantRiskPolicy.create({ clientId: "tenant", settings: defaultRiskPolicy(), updatedBy: "test-admin" });
    await BankAccountControl.create({ _id: "configured-block", clientId: "tenant", clabe: "014180140430065410", blocked: true });
    for (const Model of [...demoCustomerDataModels, ProcessEvent]) {
        await fixture(Model, "tenant", "pf-lab-confirmed");
        await fixture(Model, "tenant", "buyer-op");
        await fixture(Model, "other-tenant", "buyer-op");
    }
    for (const clientId of ["tenant", "other-tenant"]) {
        const owner = { clientId, websiteUsernameId: "buyer-op" };
        const verification = await Verification.findOne(owner);
        verification.bankProvider = "verificamex";
        verification.bankEvidenceConfirmed = true;
        await verification.save();
        const billingEvent = await BillingEvent.findOne(owner);
        billingEvent.billedDate = "2026-11-16";
        billingEvent.commercialStatementId = "closing-" + clientId;
        await billingEvent.save();
        const providerAttempt = await ProviderBillingAttempt.findOne(owner);
        providerAttempt.bankProvider = "verificamex";
        providerAttempt.orderAccepted = true;
        providerAttempt.status = "completed";
        await providerAttempt.save();
        const stpAttempt = await StpPennyTest.findOne(owner);
        stpAttempt.stpOrderId = "stp-" + clientId;
        stpAttempt.status = "liquidated";
        await stpAttempt.save();
        await Retry.create({ clientId, verificationId: verification._id, transactionId: "retry-" + clientId,
            previousTrackingCode: "tracking", previousProviderStatus: "pending", status: "created" });
        await StpCallback.create({ fingerprint: clientId, attemptId: stpAttempt._id, kind: "state" });
    }
    const reset = () => fetch(base + "/api/v1/demo-lab/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Client-Id": "tenant", "X-API-Key": "test-key", "X-Demo-Direct-Reset-Secret": directSecret },
        body: JSON.stringify({ confirmation: "BORRAR HISTORIAL COMERCIO tenant", clientId: "other-tenant" }),
    });

    const deleteProfiles = Profile.deleteMany;
    Profile.deleteMany = async () => { throw new Error("injected failure"); };
    try {
        assert.equal((await reset()).status, 500);
        assert.equal(await Verification.countDocuments({ clientId: "tenant" }), 2);
        assert.equal(await StpCallback.countDocuments({ fingerprint: "tenant" }), 1);
    } finally {
        Profile.deleteMany = deleteProfiles;
    }

    const response = await reset();
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.code, "DEMO_LAB_RESET");
    assert.equal(result.data.clientId, "tenant");
    assert.equal(result.data.scope, "merchant_operational");
    assert.equal(result.data.counts[BillingEvent.collection.name], 2);
    assert.equal(result.data.deletedCount, Object.values(result.data.counts).reduce((sum, count) => sum + count, 0));
    for (const Model of [...demoCustomerDataModels, Retry, ProcessEvent]) {
        assert.equal(await Model.countDocuments({ clientId: "tenant" }), 0, Model.modelName);
        assert.equal(await Model.countDocuments({ clientId: "other-tenant" }), 1, Model.modelName);
    }
    assert.equal(await StpCallback.countDocuments({ fingerprint: "tenant" }), 0);
    assert.equal(await StpCallback.countDocuments({ fingerprint: "other-tenant" }), 1);
    for (const Model of [MerchantApiCredential, BackofficeBridgeCredential, MerchantRiskPolicy, BankAccountControl, ProcessorAuthorization]) {
        assert.equal(await Model.countDocuments({ clientId: "tenant" }), 1, Model.modelName);
    }
    assert.equal((await (await reset()).json()).data.deletedCount, 0);
});

test("reinicio compartido exige configuración, base efectiva y un cliente individual registrado", async () => {
    mongoose.connection.name = "perfectflow";
    process.env.MONGO_URI = "mongodb+srv://test.invalid/perfectflow";
    process.env.DEMO_LAB_RESET_DB_NAME = "perfectflow";
    process.env.DEMO_LAB_DEDICATED = "false";
    await seedMerchant("tenant", "test-key");
    await seedMerchant("other-tenant", "other-key");
    await fixture(Profile, "tenant", "pf-lab-confirmed");
    await fixture(Profile, "tenant", "pf-lab-unregistered");

    const confirmation = { confirmation: "REINICIAR PRUEBAS" };
    const request = (route, body, clientId = "tenant", key = "test-key") => fetch(base + "/api/v1/demo-lab/" + route, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Client-Id": clientId, "X-API-Key": key, "X-Demo-Direct-Reset-Secret": directSecret },
        body: JSON.stringify(body),
    });
    assert.equal((await request("reset", confirmation)).status, 403);
    process.env.DEMO_LAB_RESET_TEST_USER_IDS = "pf-lab-*";
    assert.equal((await request("reset", confirmation)).status, 403);

    process.env.DEMO_LAB_RESET_TEST_USER_IDS = "pf-lab-confirmed";
    assert.equal((await request("reset", confirmation, "other-tenant", "other-key")).status, 403);
    process.env.MONGO_URI = "mongodb+srv://test.invalid/otra_base";
    assert.equal((await request("reset", confirmation)).status, 403);
    process.env.MONGO_URI = "mongodb+srv://test.invalid/perfectflow";
    process.env.NODE_ENV = "production";

    const individual = websiteUsernameId => request("customer/reset", { confirm: true, websiteUsernameId });
    const blocked = await individual("pf-lab-unregistered");
    assert.equal(blocked.status, 403);
    assert.equal((await blocked.json()).code, "DEMO_RESET_DISABLED");
    assert.equal(await Profile.countDocuments({ clientId: "tenant" }), 2);

    const enabled = await individual("pf-lab-confirmed");
    assert.equal(enabled.status, 200, await enabled.clone().text());
    assert.equal((await enabled.json()).code, "DEMO_CUSTOMER_RESET");
    assert.equal(await Profile.countDocuments({ clientId: "tenant", websiteUsernameId: "pf-lab-confirmed" }), 0);
    assert.equal(await Profile.countDocuments({ clientId: "tenant", websiteUsernameId: "pf-lab-unregistered" }), 1);
});

test("reinicio compartido de un único cliente protegido responde conflicto y conserva el historial", async () => {
    mongoose.connection.name = "perfectflow";
    process.env.MONGO_URI = "mongodb+srv://test.invalid/perfectflow";
    process.env.DEMO_LAB_RESET_DB_NAME = "perfectflow";
    process.env.DEMO_LAB_RESET_TEST_USER_IDS = "pf-lab-bank-validation";
    await seedMerchant("tenant", "test-key");
    const owner = { clientId: "tenant", websiteUsernameId: "pf-lab-bank-validation" };
    await fixture(Profile, owner.clientId, owner.websiteUsernameId);
    const attempt = await fixture(ProviderBillingAttempt, owner.clientId, owner.websiteUsernameId);
    attempt.bankProvider = "stp";
    attempt.status = "uncertain";
    await attempt.save();

    const response = await fetch(base + "/api/v1/demo-lab/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Client-Id": "tenant", "X-API-Key": "test-key", "X-Demo-Direct-Reset-Secret": directSecret },
        body: JSON.stringify({ confirmation: "REINICIAR PRUEBAS" }),
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "DEMO_RESET_BANK_VALIDATION_PROTECTED");
    assert.equal(await Profile.countDocuments(owner), 1);
    assert.equal(await ProviderBillingAttempt.countDocuments(owner), 1);
});

test("Verificamex permite reiniciar un cliente ficticio y protege el historial de operaciones reales", async () => {
    process.env.DEMO_BANK_VALIDATION_PROVIDER = "verificamex";
    await seedMerchant("tenant", "test-key");
    const fictional = { clientId: "tenant", websiteUsernameId: "selected" };
    const verificamex = { clientId: "tenant", websiteUsernameId: "real-verificamex" };
    const stp = { clientId: "tenant", websiteUsernameId: "real-stp" };
    const legacyStp = { clientId: "tenant", websiteUsernameId: "stp-legacy" };
    const uncertain = { clientId: "tenant", websiteUsernameId: "uncertain-verificamex" };
    const otherMerchant = { clientId: "other-tenant", websiteUsernameId: "selected" };
    const neighbors = [
        { clientId: "tenant", websiteUsernameId: "other" },
        otherMerchant,
    ];
    const protectedCustomers = [verificamex, stp, legacyStp, uncertain];
    const preserved = [...protectedCustomers, ...neighbors];
    for (const owner of [fictional, ...preserved]) {
        await fixture(Profile, owner.clientId, owner.websiteUsernameId);
        await fixture(RiskAlert, owner.clientId, owner.websiteUsernameId);
        await ProcessEvent.create({
            ...owner, eventId: owner.clientId + "-" + owner.websiteUsernameId,
            process: "bank_validation", phase: "incident", severity: "error", status: "error",
            code: "BANK_VALIDATION_TIMEOUT_5M", message: "Incidente de prueba",
        });
    }
    const simulated = await fixture(Verification, fictional.clientId, fictional.websiteUsernameId);
    simulated.source = "demo_validation";
    simulated.trackingCode = "demo_fixture";
    await simulated.save();
    const thirdPartyAttempt = await fixture(ProviderBillingAttempt, otherMerchant.clientId, otherMerchant.websiteUsernameId);
    Object.assign(thirdPartyAttempt, { bankProvider: "verificamex", orderAccepted: true, status: "accepted" });
    await thirdPartyAttempt.save();

    const request = (path, body) => fetch(base + "/api/v1/demo-lab/" + path, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Client-Id": "tenant", "X-API-Key": "test-key", "X-Demo-Direct-Reset-Secret": directSecret },
        body: JSON.stringify(body),
    });
    const assertProtected = async response => {
        assert.equal(response.status, 409);
        assert.equal((await response.json()).code, "DEMO_RESET_BANK_VALIDATION_PROTECTED");
    };
    const resetCustomer = websiteUsernameId => request("customer/reset", { confirm: true, websiteUsernameId });
    const resetLab = () => request("reset", { confirmation: "REINICIAR PRUEBAS" });

    await assertProtected(await resetLab());
    assert.equal(await Profile.countDocuments(fictional), 1);

    const reset = await resetCustomer(fictional.websiteUsernameId);
    assert.equal(reset.status, 200);
    const result = await reset.json();
    assert.equal(result.code, "DEMO_CUSTOMER_RESET");
    assert.equal(result.data.counts[RiskAlert.collection.name], 1);
    assert.equal(result.data.counts[ProcessEvent.collection.name], 1);
    assert.equal(await Verification.countDocuments(fictional), 0);
    assert.equal(await RiskAlert.countDocuments(fictional), 0);
    assert.equal(await ProcessEvent.countDocuments({ ...fictional, phase: "incident" }), 0);

    for (const [owner, provider] of [[verificamex, "verificamex"], [stp, "stp"]]) {
        const attempt = await fixture(ProviderBillingAttempt, owner.clientId, owner.websiteUsernameId);
        Object.assign(attempt, {
            bankProvider: provider, orderAccepted: true, providerResponded: true,
            status: "accepted", trackingCode: provider + "-order",
        });
        await attempt.save();
    }
    const legacyAttempt = await fixture(StpPennyTest, legacyStp.clientId, legacyStp.websiteUsernameId);
    legacyAttempt.stpOrderId = "legacy-stp-order";
    legacyAttempt.status = "registered";
    await legacyAttempt.save();
    const uncertainAttempt = await fixture(ProviderBillingAttempt, uncertain.clientId, uncertain.websiteUsernameId);
    Object.assign(uncertainAttempt, { bankProvider: "verificamex", status: "uncertain" });
    await uncertainAttempt.save();

    for (const owner of protectedCustomers) {
        await assertProtected(await resetCustomer(owner.websiteUsernameId));
    }
    process.env.DEMO_BANK_VALIDATION_PROVIDER = "";
    process.env.DEMO_BANK_VALIDATION_SIMULATION = "true";
    await assertProtected(await resetLab());
    for (const owner of protectedCustomers) {
        await assertProtected(await resetCustomer(owner.websiteUsernameId));
    }

    for (const owner of preserved) {
        assert.equal(await Profile.countDocuments(owner), 1);
        assert.equal(await RiskAlert.countDocuments(owner), 1);
        assert.equal(await ProcessEvent.countDocuments({ ...owner, phase: "incident" }), 1);
    }
    assert.equal(await ProviderBillingAttempt.countDocuments({ ...verificamex, bankProvider: "verificamex" }), 1);
    assert.equal(await ProviderBillingAttempt.countDocuments({ ...stp, bankProvider: "stp" }), 1);
    assert.equal(await ProviderBillingAttempt.countDocuments({ ...uncertain, status: "uncertain" }), 1);
    assert.equal(await ProviderBillingAttempt.countDocuments(otherMerchant), 1);
    assert.equal(await StpPennyTest.countDocuments(legacyStp), 1);
});


test("reinicio público solo acepta una cuenta aprobada y una confirmación vigente del alcance de prueba", async () => {
    const previousPortal = process.env.DEMO_PORTAL_API_URL;
    const portal = createServer((req, res) => {
        const approved = req.url === "/portal-api/me" && req.headers.cookie === "pf_docs_session=approved.token";
        res.writeHead(approved ? 200 : 403, { "Content-Type": "application/json" });
        res.end(JSON.stringify(approved ? {
            success: true, code: "ACCESS_GRANTED",
            data: { id: "portal-user", email: "test@example.invalid", status: "approved" }
        } : { success: false, code: "ACCESS_DENIED" }));
    });
    await new Promise(resolve => portal.listen(0, "127.0.0.1", resolve));
    try {
        Object.assign(process.env, {
            DEMO_PORTAL_API_URL: "http://127.0.0.1:" + portal.address().port,
            DEMO_LAB_RESET_DB_NAME: "perfectflow", DEMO_LAB_RESET_CLIENT_ID: "1",
            DEMO_LAB_RESET_SCOPE: "merchant_operational",
            DEMO_LAB_RESET_TEST_USER_IDS: "pf-lab-confirmed,pf-lab-bank-validation",
            MONGO_URI: "mongodb+srv://test.invalid/perfectflow"
        });
        mongoose.connection.name = "perfectflow";
        await seedMerchant("1", "test-key");
        await seedMerchant("2", "other-key");
        const allowed = { clientId: "1", websiteUsernameId: "pf-lab-confirmed" };
        const nextAllowed = { clientId: "1", websiteUsernameId: "pf-lab-bank-validation" };
        const real = { clientId: "1", websiteUsernameId: "real-customer" };
        const other = { clientId: "2", websiteUsernameId: "pf-lab-confirmed" };
        for (const owner of [allowed, nextAllowed, real, other]) {
            await fixture(Profile, owner.clientId, owner.websiteUsernameId);
        }

        const publicReset = base + "/api/v1/demo-lab/public/";
        const headers = { "X-Client-Id": "1", "X-API-Key": "test-key" };
        const approved = { ...headers, Cookie: "pf_docs_session=approved.token" };
        assert.equal((await fetch(publicReset + "reset", { headers })).status, 401);
        assert.equal((await fetch(publicReset + "reset", { headers: { ...headers, Cookie: "pf_docs_session=pending.token" } })).status, 401);
        assert.equal((await fetch(publicReset + "reset", {
            headers: { ...approved, "X-Client-Id": "2", "X-API-Key": "other-key" }
        })).status, 403);
        assert.equal((await fetch(publicReset + "customer/reset?websiteUsernameId=real-customer", { headers: approved })).status, 403);

        const send = (path, body) => fetch(publicReset + path, {
            method: "POST", headers: { ...approved, "Content-Type": "application/json" },
            body: JSON.stringify(body)
        });
        const preview = await fetch(publicReset + "customer/reset?websiteUsernameId=pf-lab-confirmed", { headers: approved });
        assert.equal(preview.status, 200);
        const { data: customerScope } = await preview.json();
        assert.deepEqual(customerScope.websiteUsernameIds, [allowed.websiteUsernameId]);
        assert.equal((await send("customer/reset", { confirm: true, websiteUsernameId: nextAllowed.websiteUsernameId,
            scopeToken: customerScope.scopeToken })).status, 409);
        const customerConfirmation = { confirm: true, websiteUsernameId: allowed.websiteUsernameId, scopeToken: customerScope.scopeToken };
        const individual = await send("customer/reset", customerConfirmation);
        assert.equal(individual.status, 200);
        assert.equal((await individual.json()).data.deletedCount, 1);
        await fixture(Profile, allowed.clientId, allowed.websiteUsernameId);
        assert.equal((await send("customer/reset", customerConfirmation)).status, 409);
        assert.equal(await Profile.countDocuments(allowed), 1);

        const { data: labScope } = await (await fetch(publicReset + "reset", { headers: approved })).json();
        assert.equal(labScope.database, "perfectflow");
        assert.equal(labScope.scope, "registered_test_users");
        assert.equal((await send("reset", { confirmation: "BORRAR HISTORIAL COMERCIO 1", scopeToken: labScope.scopeToken })).status, 400);
        memory.failNext(DemoResetAudit, "create");
        const labConfirmation = { confirmation: "REINICIAR PRUEBAS", scopeToken: labScope.scopeToken };
        assert.equal((await send("reset", labConfirmation)).status, 503);
        assert.equal(await Profile.countDocuments(allowed), 1);
        assert.equal(await Profile.countDocuments(nextAllowed), 1);

        const bulk = await send("reset", labConfirmation);
        assert.equal(bulk.status, 200);
        assert.equal((await bulk.json()).data.deletedCount, 2);
        assert.equal(await Profile.countDocuments(allowed), 0);
        assert.equal(await Profile.countDocuments(nextAllowed), 0);
        assert.equal(await Profile.countDocuments(real), 1);
        assert.equal(await Profile.countDocuments(other), 1);
        const audits = await DemoResetAudit.find({ operatorId: "portal-user" }).lean();
        assert.equal(audits.length, 2);
        assert.deepEqual(audits.map(item => item.deletedCount).sort(), [1, 2]);
        assert.ok(audits.every(item => item.operatorEmail === "test@example.invalid" && item.database === "perfectflow"));
    } finally {
        await new Promise(resolve => portal.close(resolve));
        if (previousPortal === undefined) delete process.env.DEMO_PORTAL_API_URL;
        else process.env.DEMO_PORTAL_API_URL = previousPortal;
    }
});
