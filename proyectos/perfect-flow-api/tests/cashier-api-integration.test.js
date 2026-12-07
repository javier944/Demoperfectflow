import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import { refreshCustomerRisk } from "../src/services/risk/customerRisk.service.js";
import { defaultRiskPolicy } from "../src/services/risk/riskPolicy.js";
import CustomerRiskChange from "../src/models/CustomerRiskChange.js";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import MerchantAction from "../src/models/MerchantAction.js";
import {
    acknowledgeRiskAlert,
    attendRiskAlert,
} from "../src/services/risk/riskAdministration.service.js";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import mongoose from "mongoose";
import api from "../src/app.js";
import { demoProjectFile } from "./helpers/projectPaths.js";
const demo = (await import(demoProjectFile("Demo/client-demo-backend/src/app.js"))).default;
import DepositTransaction from "../src/models/DepositTransaction.js";
import { reconcileFirstDeposit } from "../src/services/risk/firstDeposit.service.js";
import { inTransaction } from "../src/utils/mongoTransaction.js";
import { applyVerificamexEvidence } from "../src/services/verificamexResult.service.js";
import RiskAlert from "../src/models/RiskAlert.js";
import { listRiskAlerts } from "../src/services/risk/riskAdministration.service.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { seedMerchant, authorizeProcessor } from "./helpers/authFixtures.js";

/** Recorre ambos servidores Express con repositorios aislados, sin credenciales de banco. */
test("Cajero, perfil, KYC, depósitos y sesiones", async (t) => {
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const central = api.listen(0, "127.0.0.1");
    const cashier = demo.listen(0, "127.0.0.1");
    const portal = createServer((req, res) => {
        assert.equal(req.url, "/portal-api/me");
        assert.equal(req.headers.cookie, "pf_docs_session=approved.test");
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ success: true, code: "ACCESS_GRANTED",
            data: { id: "operator", email: "operator@example.invalid", status: "approved" } }));
    });
    portal.listen(0, "127.0.0.1");
    t.after(async () => {
        await Promise.all(
            [central, cashier, portal].map((server) => new Promise((resolve) => server.close(resolve))),
        );
        memory.restore();
    });
    await Promise.all([once(central, "listening"), once(cashier, "listening"), once(portal, "listening")]);
    mongoose.connection.name = "perfectflow_demo_test";
    Object.assign(process.env, {
        NODE_ENV: "production",
        MONGO_URI: "mongodb://127.0.0.1:27017/perfectflow_demo_test",
        STP_ENABLED: "false",
        DEMO_LAB_DEDICATED: "true",
        DEMO_LAB_RESET_CLIENT_ID: "merchant-suite",
        DEMO_LAB_RESET_DB_NAME: "perfectflow_demo_test",
        DEMO_BANK_VALIDATION_SIMULATION: "false",
        DEMO_SANDBOX_KYC: "true",
        DEMO_PORTAL_API_URL: "http://127.0.0.1:" + portal.address().port,
        PERFECT_FLOW_API_URL: "http://127.0.0.1:" + central.address().port,
        PERFECT_FLOW_PUBLIC_URL: "http://127.0.0.1:" + central.address().port,
        PERFECT_FLOW_CLIENT_ID: "merchant-suite",
        PERFECT_FLOW_API_KEY: "integration-key",
        DEMO_WEBSITE_USERNAME_ID: "demo-1001",
        DEMO_CUSTOMER_NAME: "JUAN PEREZ LOPEZ",
        DEMO_CUSTOMER_PHONE: "+12025550123", DEMO_CUSTOMER_EMAIL: "player@example.test",
        DEMO_FISCAL_NOMBRES: "JUAN",
        DEMO_FISCAL_APELLIDO_PATERNO: "PEREZ",
        DEMO_FISCAL_APELLIDO_MATERNO: "LOPEZ",
        DEMO_FISCAL_FECHA_NACIMIENTO: "1987-08-27",
        DEMO_FISCAL_RFC: "",
        DEMO_PAYMENT_PROCESSOR: "merchant_gateway",
        DEMO_BANK_ACCOUNT_HOLDER: "JUAN PEREZ LOPEZ",
        DEMO_BANK_CLABE: "722969010877618364",
    });
    await seedMerchant("merchant-suite", "integration-key");
    await authorizeProcessor("merchant-suite", "merchant_gateway");

    async function requestDemo(path, body, key, scenario, context) {
        const headers = { "Content-Type": "application/json", "X-Demo-Portal": "1", Cookie: "pf_demo_session=approved.test" };
        if (key) headers["Idempotency-Key"] = key;
        if (path === "profile/register" || key === "operation-001") headers["X-Demo-Device-Id"] = "fixture-browser";
        if (scenario) headers["X-Demo-Scenario"] = scenario;
        if (context) headers["X-Demo-Context"] = context;
        const response = await fetch(
            "http://127.0.0.1:" + cashier.address().port + "/client-api/" + path,
            {
                method: body ? "POST" : "GET",
                headers,
                body: body ? JSON.stringify(body) : undefined,
            },
        );
        return { status: response.status, data: await response.json() };
    }

    async function request(path, body, key) {
        return (await requestDemo(path, body, key)).data;
    }

    const directDeposit = (amount, key, confirmedData = false) => request("deposits", {
        transactionId: "receipt-" + key, currency: "MXN", paymentProcessor: "merchant_gateway",
        amount, beneficiaryName: process.env.DEMO_BANK_ACCOUNT_HOLDER,
        clabe: process.env.DEMO_BANK_CLABE, confirmedData
    }, key);

    await t.test("Demo registra IP y dispositivo observados para el jugador activo", async () => {
        const result = await requestDemo("profile/register", { registrationIp: "198.51.100.12" });
        assert.equal(result.status, 201, JSON.stringify(result.data));
        const profile = await WithdrawalProfile.findOne({ clientId: "merchant-suite", websiteUsernameId: "demo-1001" })
            .select("+registrationIp +registrationDeviceId +registrationDeviceMac +phone +email").lean();
        assert.match(profile.registrationIp, /127\.0\.0\.1|7f00:1/);
        assert.equal(profile.registrationDeviceId, "fixture-browser");
        assert.equal(profile.registrationDeviceMac == null, true);
        assert.equal(profile.phone, "+12025550123");
        assert.equal(profile.email, "player@example.test");
    });
    await t.test("Mercado Pago recibe monto y solo crea o recupera el perfil", async () => {
        assert.equal(
            (await request("profiles/mercado-pago", { amount: -1 })).code,
            "INVALID_AMOUNT",
        );
        for (const amount of [100, 250]) {
            const result = await request("profiles/mercado-pago", { amount });
            assert.equal(result.profile.websiteUsernameId, "demo-1001");
        }
        assert.equal(await DepositTransaction.countDocuments({}), 0);
        assert.equal(await RiskAlert.countDocuments({}), 0);
    });

    await t.test("La identidad del Demo se registra mediante /api/v1/rfc/profile y habilita sesiones", async () => {
        assert.equal((await request("kyc/status")).alreadyVerified, false);
        const kyc = await request("kyc/sandbox/approve", { simulationConfirmed: true });
        assert.equal(kyc.status, "verified", kyc.message);
        assert.equal((await request("kyc/status")).alreadyVerified, true);
        assert.equal(
            (await request("kyc/sandbox/approve", { simulationConfirmed: true })).alreadyVerified,
            true,
        );
    });

    await t.test("El cajero registra el primer depósito mediante la API real y crea un solo aviso", async () => {
        const result = await request("deposits/unconfirmed", { amount: 100 }, "operation-001");
        assert.equal(result.deposit.status, "recorded", result.message);
        assert.equal(result.deposit.isFirstDeposit, true);
        assert.equal(result.perfectFlowRequest.confirmedData, false);
        const report = await listRiskAlerts("merchant-suite", { websiteUsernameId: "demo-1001" });
        assert.equal(report.total, 1);
        assert.equal(report.rows[0].noticeType, "first_deposit");
        assert.equal(report.rows[0].relatedDepositId, result.deposit.transactionId);
    });
    await t.test("Reintento y conflicto de recibo conservan una sola referencia y aviso", async () => {
        const replay = await request("deposits/unconfirmed", { amount: 100 }, "operation-001");
        assert.equal(replay.deposit.alreadyRegistered, true);
        assert.equal(replay.deposit.isFirstDeposit, true);
        assert.equal((await request("deposits/unconfirmed", { amount: 200 }, "operation-001")).code, "DEPOSIT_IDEMPOTENCY_CONFLICT");
        const second = await request("deposits/unconfirmed", { amount: 200 }, "operation-002");
        assert.equal(second.deposit.status, "recorded");
        assert.equal(second.deposit.isFirstDeposit, false);
        assert.equal(await RiskAlert.countDocuments({ noticeType: "first_deposit" }), 1);
    });

    await t.test("Las dos sesiones siguen abriendo sus portales", async () => {
        const withdrawal = await request("withdrawals/session", {
            withdrawalAmount: 300,
            currency: "MXN",
            paymentMethod: "bank_transfer",
        });
        assert.match(withdrawal.withdrawalUrl, /\/withdrawal\//);
        const bank = await request("accounts/verification-session", {});
        assert.match(bank.verificationUrl, /\/account-verification\//);
    });

    await t.test(
        "El histórico recupera el aviso original sin recalcular el riesgo ni duplicarlo",
        async () => {
            const identity = { clientId: "merchant-suite", websiteUsernameId: "demo-1001" };
            await RiskAlert.deleteMany(identity);
            assert.equal(await reconcileFirstDeposit(identity, null, false), "pending");
            assert.equal(await RiskAlert.countDocuments(identity), 0);
            assert.equal(
                await inTransaction((session) => reconcileFirstDeposit(identity, session, true)),
                "repaired",
            );
            assert.equal(
                await inTransaction((session) => reconcileFirstDeposit(identity, session, true)),
                "complete",
            );
            const report = await listRiskAlerts("merchant-suite", {});
            assert.equal(report.total, 1);
            assert.equal(report.rows[0].relatedDepositId, "spei-demo-operation-001");
        },
    );

    await t.test(
        "Reconstruir el score del perfil usa el historial y conserva una sola revisión",
        async () => {
            const identity = { clientId: "merchant-suite", websiteUsernameId: "demo-1001" };
            const settings = defaultRiskPolicy();
            settings.enabled = true;
            settings.engine = "rules";
            settings.rules.depositFrequency = { enabled: true, action: "notify" };
            settings.depositCount = 2;
            settings.depositTotalMinimum = 1;
            await MerchantRiskPolicy.create({
                clientId: identity.clientId,
                settings,
                version: 1,
                updatedBy: "admin",
            });
            await refreshCustomerRisk(identity);
            await refreshCustomerRisk(identity);
            const rows = await CustomerRiskChange.find(identity).lean();
            assert.equal(rows.length, 1);
            assert.equal(rows[0].score, 15);
            assert.equal(Object.values(rows[0].evaluation.metrics.depositSources).reduce((a,b) => a+b, 0), 2);
            await MerchantRiskPolicy.deleteMany({ clientId: identity.clientId });
        },
    );

    await t.test("Dos operadores tienen lecturas independientes y atención auditable", async () => {
        const notice = await RiskAlert.findOne({
            clientId: "merchant-suite",
            noticeType: "first_deposit",
        });
        for (const operator of ["ana", "ana", "luis"])
            await acknowledgeRiskAlert(notice.clientId, notice.id, operator, operator);
        const read = await RiskAlert.findById(notice.id);
        assert.equal(read.state, "acknowledged");
        assert.equal(read.reads.length, 2);
        assert.equal(read.resolvedBy, undefined);
        await attendRiskAlert(
            notice.clientId,
            notice.id,
            "ana",
            "ana",
            "Se revisó el movimiento registrado.",
        );
        assert.equal((await RiskAlert.findById(notice.id)).state, "resolved");
        assert.equal(await MerchantAction.countDocuments({ entityId: notice.id }), 3);
    });

    await t.test(
        "Dos depósitos simultáneos del mismo usuario tienen exactamente un primero",
        async () => {
            process.env.DEMO_WEBSITE_USERNAME_ID = "demo-1002";
            await request("profiles/mercado-pago", { amount: 100 });
            const results = await Promise.all([
                directDeposit(200, "parallel-ref-a"),
                directDeposit(300, "parallel-ref-b"),
            ]);
            const first = results.filter((result) => result.isFirstDeposit === true);
            assert.equal(first.length, 1);
            const report = await listRiskAlerts("merchant-suite", {
                websiteUsernameId: "demo-1002",
            });
            assert.equal(report.total, 1);
            assert.equal(report.rows[0].relatedDepositId, first[0].transactionId);
            assert.equal(report.rows[0].evaluation.score, 0);
        },
    );

    await t.test("El mismo usuario en otro comercio tiene su propio primer depósito", async () => {
        await seedMerchant("other-merchant", "other-key");
        await authorizeProcessor("other-merchant", "merchant_gateway");
        process.env.PERFECT_FLOW_CLIENT_ID = "other-merchant";
        process.env.PERFECT_FLOW_API_KEY = "other-key";
        const unauthorized = await requestDemo("deposits/unconfirmed", { amount: 100 }, "parallel-ref-a");
        assert.equal(unauthorized.status, 403);
        assert.equal(unauthorized.data.code, "DEMO_LAB_SCOPE_REQUIRED");
        process.env.DEMO_LAB_RESET_CLIENT_ID = "other-merchant";
        const result = await request("deposits/unconfirmed", { amount: 100 }, "parallel-ref-a");
        assert.equal(result.deposit.isFirstDeposit, true, result.message);
        assert.equal((await listRiskAlerts("other-merchant", {})).total, 1);
        assert.equal((await listRiskAlerts("merchant-suite", {})).total, 2);
    });

    await t.test("Las banderas antiguas del laboratorio no habilitan validaciones bancarias simuladas", async () => {
        const flags = { DEMO_BANK_VALIDATION_SIMULATION: "true", DEMO_BANK_VALIDATION_PROVIDER: "verificamex" };
        const prior = Object.fromEntries(Object.keys(flags).map(key => [key, process.env[key]]));
        try {
            Object.assign(process.env, flags);
            const owner = { clientId: process.env.PERFECT_FLOW_CLIENT_ID, websiteUsernameId: "historical-fixture" };
            const { demoBankValidationMode, recordDemoBankValidation } = await import("../src/services/demoBankValidation.service.js");
            assert.equal(demoBankValidationMode(owner.clientId, owner.websiteUsernameId), null);
            assert.equal(recordDemoBankValidation, undefined);
            assert.equal(await mongoose.models.AccountVerification.countDocuments({ ...owner, source: "demo_validation" }), 0);
        } finally {
            for (const [key, value] of Object.entries(prior)) {
                if (value === undefined) delete process.env[key]; else process.env[key] = value;
            }
        }
    });
    await t.test("Demo aporta MAC declarada opcional sin inventar hardware y conserva IP del servidor", async () => {
        process.env.DEMO_WEBSITE_USERNAME_ID = "demo-mac-contract";
        const config = {
            scenarioId: "bank-validation", customerName: "JUAN PEREZ LOPEZ", paymentProcessor: "merchant_gateway",
            beneficiaryName: "JUAN PEREZ LOPEZ", clabe: "002010000000002009", phone: "+12025550123", email: "demo@example.test",
            registrationDeviceMac: "02-34-56-78-9a-bc", deviceMac: "063456789abc"
        };
        const invalid = await requestDemo("demo/config", { ...config, deviceMac: "not-a-mac" });
        assert.equal(invalid.status, 400);
        assert.equal(invalid.data.code, "DEMO_SCENARIO_FIELDS_INVALID");
        const configured = await requestDemo("demo/config", config);
        assert.equal(configured.status, 200, JSON.stringify(configured.data));
        const { scenarioId, sessionContext } = configured.data;
        assert.ok(scenarioId);
        assert.ok(sessionContext);
        const created = await requestDemo("profile/register", { registrationIp: "198.51.100.12", registrationDeviceMac: "00:11:22:33:44:55" },
            undefined, scenarioId, sessionContext);
        assert.equal(created.status, 201, JSON.stringify(created.data));
        const owner = { clientId: process.env.PERFECT_FLOW_CLIENT_ID, websiteUsernameId: "demo-mac-contract" };
        const profile = await WithdrawalProfile.findOne(owner).select("+registrationIp +registrationDeviceMac").lean();
        assert.match(profile.registrationIp, /127\.0\.0\.1|7f00:1/);
        assert.equal(profile.registrationDeviceMac, "02:34:56:78:9A:BC");
        const deposited = await requestDemo("deposits", { transactionId: "mac-http-deposit", amount: 50,
            gameIp: "198.51.100.13", deviceMac: "00:11:22:33:44:55" }, undefined, scenarioId, sessionContext);
        assert.equal(deposited.status, 201, JSON.stringify(deposited.data));
        const saved = await DepositTransaction.findOne({ ...owner, transactionId: "mac-http-deposit" }).select("+clientIp +deviceMac").lean();
        assert.match(saved.clientIp, /127\.0\.0\.1|7f00:1/);
        assert.equal(saved.deviceMac, "06:34:56:78:9A:BC");
    });
});

test("Las dos páginas bancarias permiten solo los comercios configurados y las respuestas JSON siguen protegidas", async () => {
    const { securityHeaders, allowSessionFraming } = await import("../src/middlewares/http.middleware.js");
    const previous = process.env.PERFECT_FLOW_PORTAL_EMBED_ORIGINS;
    const headers = new Map();
    const res = {
        getHeader: name => headers.get(name),
        setHeader: (name, value) => headers.set(name, value),
        removeHeader: name => headers.delete(name),
    };
    try {
        process.env.PERFECT_FLOW_PORTAL_EMBED_ORIGINS = "https://cajero.example,https://*.example,http://externo.example,https://otro.example/ruta";
        securityHeaders({}, res, () => {});
        assert.equal(headers.get("X-Frame-Options"), "DENY");
        allowSessionFraming({}, res, () => {});
        assert.equal(headers.has("X-Frame-Options"), false);
        assert.equal(headers.get("Content-Security-Policy").split("frame-ancestors ")[1], "https://cajero.example");
        process.env.PERFECT_FLOW_PORTAL_EMBED_ORIGINS = "";
        securityHeaders({}, res, () => {});
        allowSessionFraming({}, res, () => {});
        assert.equal(headers.get("X-Frame-Options"), "DENY");
    } finally {
        if (previous === undefined) delete process.env.PERFECT_FLOW_PORTAL_EMBED_ORIGINS;
        else process.env.PERFECT_FLOW_PORTAL_EMBED_ORIGINS = previous;
    }
});
