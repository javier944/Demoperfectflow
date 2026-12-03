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
        DEMO_PAYMENT_PROCESSOR: "test",
        DEMO_BANK_ACCOUNT_HOLDER: "JUAN PEREZ LOPEZ",
        DEMO_BANK_CLABE: "722969010877618364",
    });
    await seedMerchant("merchant-suite", "integration-key");
    await authorizeProcessor("merchant-suite", "test");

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

    await t.test(
        "KYC del sandbox conserva la confirmación y admite volver a consultar",
        async () => {
            assert.equal((await request("kyc/status")).alreadyVerified, false);
            const kyc = await request("kyc/sandbox/approve", { simulationConfirmed: true });
            assert.equal(kyc.status, "verified", kyc.message);
            assert.equal((await request("kyc/status")).alreadyVerified, true);
            assert.equal(
                (await request("kyc/sandbox/approve", { simulationConfirmed: true }))
                    .alreadyVerified,
                true,
            );
        },
    );

    await t.test(
        "El primer depósito permanece registrado y visible cuando STP no admite órdenes de producción",
        async () => {
            const result = await request("deposits/unconfirmed", { amount: 100 }, "operation-001");
            assert.equal(result.code, "STP_PRODUCTION_UNSUPPORTED", result.message);
            assert.equal(result.validation.validationStarted, false);
            assert.equal(result.validation.trackingCode, undefined);
            assert.equal(result.validation.billable, false);
            assert.equal(result.deposit.isFirstDeposit, true);
            assert.equal(result.deposit.status, "recorded");
            assert.equal(result.providerResponse, null);
            const submitted = result.perfectFlowRequest;
            assert.equal(submitted.transactionId, result.deposit.transactionId);
            assert.match(submitted.gameIp, /127\.0\.0\.1|7f00:1/);
            assert.equal(submitted.deviceId, "fixture-browser");
            assert.equal(submitted.deviceMac, undefined);
            assert.equal(submitted.confirmedData, false);
            assert.equal(submitted.email, null);
            assert.equal(submitted.rfc, null);
            assert.equal(submitted.beneficiaryName, process.env.DEMO_BANK_ACCOUNT_HOLDER);
            assert.equal(submitted.clabe, process.env.DEMO_BANK_CLABE);
            assert.equal(submitted.paymentProcessor, "test");
            assert.equal(submitted.currency, "MXN");
            assert.equal(submitted.amount, 100);
            const report = await listRiskAlerts("merchant-suite", {
                websiteUsernameId: "demo-1001",
            });
            assert.equal(report.total, 1);
            assert.equal(report.rows[0].noticeType, "first_deposit");
            assert.equal(report.rows[0].relatedDepositId, submitted.transactionId);
        },
    );

    await t.test(
        "Reintento y conflicto conservan una sola referencia y un solo aviso",
        async () => {
            const replay = await request("deposits/unconfirmed", { amount: 100 }, "operation-001");
            assert.equal(replay.deposit.alreadyRegistered, true);
            assert.equal(replay.deposit.isFirstDeposit, true);
            const conflict = await request(
                "deposits/unconfirmed",
                { amount: 200 },
                "operation-001",
            );
            assert.equal(conflict.code, "DEPOSIT_IDEMPOTENCY_CONFLICT");
            const known = await request("deposits/simulate", { amount: 200, confirmedData: true });
            assert.equal(known.deposit.status, "recorded", known.message);
            assert.equal(known.deposit.isFirstDeposit, false);
            assert.equal(await RiskAlert.countDocuments({ noticeType: "first_deposit" }), 1);
        },
    );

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
            assert.equal(rows[0].evaluation.metrics.depositSources.sandbox, 2);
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
                request("deposits/unconfirmed", { amount: 200 }, "parallel-ref-a"),
                request("deposits/unconfirmed", { amount: 300 }, "parallel-ref-b"),
            ]);
            const first = results.filter((result) => result.deposit.isFirstDeposit === true);
            assert.equal(first.length, 1);
            const report = await listRiskAlerts("merchant-suite", {
                websiteUsernameId: "demo-1002",
            });
            assert.equal(report.total, 1);
            assert.equal(report.rows[0].relatedDepositId, first[0].deposit.transactionId);
            assert.equal(report.rows[0].evaluation.score, 0);
        },
    );

    await t.test("El mismo usuario en otro comercio tiene su propio primer depósito", async () => {
        await seedMerchant("other-merchant", "other-key");
        process.env.PERFECT_FLOW_CLIENT_ID = "other-merchant";
        process.env.PERFECT_FLOW_API_KEY = "other-key";
        const unauthorized = await requestDemo("deposits/unconfirmed", { amount: 100 }, "parallel-ref-a");
        assert.equal(unauthorized.status, 403);
        assert.equal(unauthorized.data.code, "DEMO_LAB_SCOPE_REQUIRED");
        process.env.DEMO_LAB_RESET_CLIENT_ID = "other-merchant";
        const result = await request("deposits/unconfirmed", { amount: 100 }, "parallel-ref-a");
        assert.equal(result.deposit.isFirstDeposit, true);
        assert.equal((await listRiskAlerts("other-merchant", {})).total, 1);
        assert.equal((await listRiskAlerts("merchant-suite", {})).total, 2);
    });

    await t.test("La validación del cajero se consulta en el laboratorio y abre su sesión", async (t) => {
        const { AccountVerification, BillingEvent, ProcessEvent, ProviderBillingAttempt, StpPennyTest, VerificamexEvidence } = mongoose.models;
        const owner = { clientId: "merchant-suite", websiteUsernameId: "pf-lab-bank-validation" };
        const scenario = "bank-validation";
        const labDb = "perfectflow_demo_test";
        const testProviderToken = "verificamex-test-token";
        const labEnv = {
            DEMO_BANK_VALIDATION_SIMULATION: "true",
            DEMO_BANK_VALIDATION_PROVIDER: "",
            DEMO_LAB_RESET_CLIENT_ID: owner.clientId,
            DEMO_LAB_RESET_DB_NAME: labDb,
            DEMO_LAB_PAYMENT_PROCESSOR: "test",
            PERFECT_FLOW_CLIENT_ID: owner.clientId,
            PERFECT_FLOW_API_KEY: "integration-key",
            VERIFICAMEX_API_KEY: testProviderToken,
            MONGO_URI: "mongodb://127.0.0.1:27017/" + labDb,
        };
        const previousEnv = Object.fromEntries(Object.keys(labEnv).map(key => [key, process.env[key]]));
        const previousDb = mongoose.connection.name;
        t.after(() => {
            mongoose.connection.name = previousDb;
            for (const [key, value] of Object.entries(previousEnv)) {
                if (value === undefined) delete process.env[key];
                else process.env[key] = value;
            }
        });
        Object.assign(process.env, labEnv);

        const deposit = (key) => requestDemo("deposits/simulate", { amount: 100 }, key, scenario);
        mongoose.connection.name = "unrelated_db";
        const outsideLab = await deposit("operation-other-database");
        assert.equal(outsideLab.status, 403);
        assert.equal(outsideLab.data.code, "DEMO_LAB_SCOPE_REQUIRED");

        mongoose.connection.name = labDb;
        const operationId = "operation-lab-validation";
        const { status, data } = await deposit(operationId);
        assert.equal(status, 200, data.message);
        assert.equal(data.code, "DEMO_BANK_VALIDATION");
        assert.equal(data.deposit.status, "recorded");
        assert.equal(data.route, "/api/v1/accounts/validation");
        assert.equal(data.operationStage, "validation_responded");
        const trackingCode = data.validation.trackingCode;
        assert.ok(trackingCode);

        const trackingPath = "accounts/validation/" + encodeURIComponent(trackingCode);
        const tracking = await requestDemo(trackingPath, undefined, undefined, scenario);
        assert.equal(tracking.status, 200, tracking.data.message);
        assert.equal(tracking.data.code, "OK");
        assert.equal(tracking.data.trackingCode, trackingCode);
        assert.equal(tracking.data.transactionId, data.deposit.transactionId);
        for (const validation of [data.validation, tracking.data]) {
            assert.equal(validation.simulation, true);
            assert.equal(validation.status, "review");
            assert.equal(validation.billable, false);
            assert.equal(validation.canWithdraw, false);
            assert.equal(validation.bankEvidenceConfirmed, false);
        }
        // Ambos escenarios del Demo representan al mismo jugador; el otro usuario real sigue aislado.
        const sameCustomer = await requestDemo(trackingPath, undefined, undefined, "processor-confirmed");
        assert.equal(sameCustomer.status, 200);
        assert.equal(sameCustomer.data.trackingCode, trackingCode);
        const otherCustomer = await fetch(process.env.PERFECT_FLOW_API_URL + "/api/v1/" + trackingPath + "?websiteUsernameId=otro-jugador-fixture", {
            headers: { "X-Client-Id": owner.clientId, "X-Api-Key": "integration-key" }
        });
        assert.equal(otherCustomer.status, 404);

        // La nueva apertura exige KYC; seguir una operación explícita conserva acceso de consulta.
        const newSession = await requestDemo("accounts/verification-session", {}, undefined, scenario);
        assert.equal(newSession.status, 403);
        assert.equal(newSession.data.code, "CUSTOMER_IDENTITY_REQUIRED");
        const session = await requestDemo("accounts/verification-session", { trackingCode }, undefined, scenario);
        assert.equal(session.status, 201, session.data.message);
        assert.match(session.data.verificationUrl, /\/account-verification\//);
        assert.equal(session.data.readOnly, true);
        assert.equal(session.data.trackingCode, trackingCode);
        const state = await fetch(process.env.PERFECT_FLOW_API_URL + "/account-verification-api/" + session.data.sessionId + "/state");
        assert.equal(state.status, 200);
        const portal = await state.json();
        assert.equal(portal.scenario, "linked_validation");
        assert.equal(portal.simulation, true);
        assert.equal(portal.status, "review");
        assert.equal(portal.trackingCode, trackingCode);

        const replay = await deposit(operationId);
        assert.equal(replay.status, 200, replay.data.message);
        assert.equal(replay.data.deposit.alreadyRegistered, true);
        assert.equal(replay.data.validation.trackingCode, trackingCode);
        assert.equal(replay.data.validation.simulation, true);

        process.env.DEMO_BANK_VALIDATION_SIMULATION = "false";
        const withoutSimulation = await deposit("operation-after-simulation");
        assert.equal(withoutSimulation.status, 503);
        assert.equal(withoutSimulation.data.validation.trackingCode, undefined);

        assert.equal(await AccountVerification.countDocuments(owner), 1);
        assert.equal(await DepositTransaction.countDocuments({ ...owner, transactionId: data.deposit.transactionId }), 1);
        assert.equal(await BillingEvent.countDocuments(owner), 0);
        assert.equal(await ProviderBillingAttempt.countDocuments(owner), 0);
        assert.equal(await StpPennyTest.countDocuments(owner), 0);
        assert.equal(await VerificamexEvidence.countDocuments(owner), 0);

        await t.test("El modo Verificamex conserva el UUID y evita reenviar la operación", async (t) => {
            process.env.DEMO_BANK_VALIDATION_PROVIDER = "verificamex";
            const providerUrl = "https://api.verificamex.com/identity/v1/penny-tests";
            const providerUuid = "d647404c-47a8-4c8c-bdb0-56bcc7124a1f";
            const providerTrackingPath = "accounts/validation/" + providerUuid;
            const providerRequests = [];
            const localFetch = globalThis.fetch;
            t.mock.method(globalThis, "fetch", (target, options) => {
                const url = new URL(target);
                if (url.href === providerUrl && options?.method === "POST") {
                    providerRequests.push({
                        authorization: new Headers(options.headers).get("authorization"),
                        body: JSON.parse(options.body),
                    });
                    return Response.json({ data: { uuid: providerUuid, status: "PENDING" } }, { status: 201 });
                }
                assert.equal(url.hostname, "127.0.0.1", "Cualquier otra llamada debe ser local");
                return localFetch(target, options);
            });

            mongoose.connection.name = "unrelated_db";
            const outsideProviderScope = await deposit("operation-provider-outside-lab");
            assert.equal(outsideProviderScope.status, 403);
            assert.equal(outsideProviderScope.data.code, "DEMO_LAB_SCOPE_REQUIRED");
            assert.equal(providerRequests.length, 0);

            mongoose.connection.name = labDb;
            const providerOperation = "operation-lab-provider";
            const submitted = await deposit(providerOperation);
            assert.equal(submitted.status, 202, submitted.data.message);
            assert.equal(submitted.data.validation.bankProvider, "verificamex");
            assert.equal(submitted.data.validation.trackingCode, providerUuid);
            assert.equal(submitted.data.validation.status, "pending");
            assert.equal(submitted.data.validation.billable, false);
            assert.notEqual(submitted.data.validation.simulation, true);

            const repeated = await deposit(providerOperation);
            assert.equal(repeated.status, 202, repeated.data.message);
            assert.equal(repeated.data.deposit.alreadyRegistered, true);
            assert.equal(repeated.data.validation.trackingCode, providerUuid);

            const statusCheck = await requestDemo(providerTrackingPath, undefined, undefined, scenario);
            assert.equal(statusCheck.status, 200);
            assert.equal(statusCheck.data.accountVerificationId, submitted.data.validation.accountVerificationId);
            assert.equal(statusCheck.data.trackingCode, providerUuid);
            assert.equal(statusCheck.data.status, "pending");
            assert.equal(statusCheck.data.billable, false);
            assert.equal(await BillingEvent.countDocuments(owner), 0);

            const bankSession = await requestDemo("accounts/verification-session", { trackingCode: providerUuid }, undefined, scenario);
            assert.equal(bankSession.status, 201, bankSession.data.message);
            assert.equal(bankSession.data.readOnly, true);
            assert.equal(bankSession.data.trackingCode, providerUuid);
            const portalStateUrl = process.env.PERFECT_FLOW_API_URL + "/account-verification-api/" + bankSession.data.sessionId + "/state";
            const portalState = await fetch(portalStateUrl);
            assert.equal(portalState.status, 200);
            const linked = await portalState.json();
            assert.equal(linked.scenario, "linked_validation");
            assert.equal(linked.status, "pending");
            assert.equal(linked.trackingCode, providerUuid);
            assert.notEqual(linked.simulation, true);

            const olderTracking = await requestDemo(trackingPath, undefined, undefined, scenario);
            assert.equal(olderTracking.status, 200);
            assert.equal(olderTracking.data.trackingCode, trackingCode);
            assert.equal(olderTracking.data.status, "review");
            assert.equal(olderTracking.data.simulation, true);

            const attempts = await ProviderBillingAttempt.find(owner);
            assert.equal(attempts.length, 1);
            const [attempt] = attempts;
            assert.equal(attempt.trackingCode, providerUuid);
            assert.equal(attempt.orderAccepted, true);
            assert.equal(attempt.billingState, "pending");

            const verificationId = submitted.data.validation.accountVerificationId;
            await AccountVerification.updateOne({ _id: verificationId }, {
                $set: { createdAt: new Date(Date.now() - 300_000) },
            });
            const expired = await requestDemo(providerTrackingPath, undefined, undefined, scenario);
            assert.equal(expired.status, 200);
            assert.equal(expired.data.accountVerificationId, verificationId);
            assert.equal(expired.data.trackingCode, providerUuid);
            assert.equal(expired.data.status, "error");
            assert.equal(expired.data.errorCode, "BANK_VALIDATION_TIMEOUT_5M");
            assert.equal(expired.data.errorCategory, "time_out");
            assert.equal(expired.data.billable, false);
            assert.equal(expired.data.retryAllowed, true);
            assert.equal(expired.data.reconciliationRequired, true);
            assert.equal(expired.data.canWithdraw, false);

            const expiredPortalResponse = await fetch(portalStateUrl);
            assert.equal(expiredPortalResponse.status, 200);
            const expiredPortal = await expiredPortalResponse.json();
            assert.equal(expiredPortal.scenario, "linked_validation");
            assert.equal(expiredPortal.trackingCode, providerUuid);
            assert.equal(expiredPortal.status, "error");
            assert.equal(expiredPortal.errorCategory, "time_out");
            assert.equal(expiredPortal.billable, false);
            assert.equal(expiredPortal.readOnly, true);

            // La conciliación puede registrar evidencia terminal tardía sin reabrir el intento.
            await VerificamexEvidence.create({
                ...owner,
                attemptId: attempt.id,
                trackingCode: providerUuid,
                source: "authenticated_provider_query",
                status: "FINISHED",
                clabe: attempt.clabe,
                beneficiaryName: submitted.data.perfectFlowRequest.beneficiaryName,
                receivedAt: new Date(),
            });
            const reconciled = await applyVerificamexEvidence(attempt.id);
            assert.equal(reconciled.status, "error");
            assert.equal(reconciled.errorCode, "BANK_VALIDATION_TIMEOUT_5M");
            assert.equal(reconciled.reconciliationRequired, false);
            assert.equal(reconciled.bankEvidenceConfirmed, false);
            const lateStatus = await requestDemo(providerTrackingPath, undefined, undefined, scenario);
            assert.equal(lateStatus.status, 200);
            assert.equal(lateStatus.data.trackingCode, providerUuid);
            assert.equal(lateStatus.data.errorCategory, "time_out");
            assert.equal(lateStatus.data.canWithdraw, false);
            assert.equal(lateStatus.data.billable, false);

            const incident = { ...owner, operationId: attempt.id, phase: "incident", code: "BANK_VALIDATION_TIMEOUT_5M" };
            assert.equal(await ProcessEvent.countDocuments(incident), 1);
            const event = await ProcessEvent.findOne(incident);
            assert.equal(event.severity, "error");
            assert.equal(event.durationMs, 300_000);
            assert.equal((await ProviderBillingAttempt.findOne({ id: attempt.id })).billingState, "not_billable");
            assert.equal(await BillingEvent.countDocuments(owner), 0);
            assert.equal(await StpPennyTest.countDocuments(owner), 0);
            assert.deepEqual(providerRequests, [{
                authorization: "Bearer " + testProviderToken,
                body: { query: "002010000000002009" },
            }]);
        });
    });
    await t.test("Demo aporta MAC declarada opcional sin inventar hardware y conserva IP del servidor", async () => {
        process.env.DEMO_WEBSITE_USERNAME_ID = "demo-mac-contract";
        const config = {
            scenarioId: "bank-validation", customerName: "JUAN PEREZ LOPEZ", paymentProcessor: "test",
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
        const recorded = await requestDemo("deposits", { transactionId: "mac-http-deposit", amount: 50, gameIp: "198.51.100.13",
            deviceMac: "00:11:22:33:44:55" }, undefined, scenarioId, sessionContext);
        assert.equal(recorded.status, 201, JSON.stringify(recorded.data));
        const stored = await DepositTransaction.findOne({ ...owner, transactionId: "mac-http-deposit" }).select("+clientIp +deviceMac").lean();
        assert.match(stored.clientIp, /127\.0\.0\.1|7f00:1/);
        assert.equal(stored.deviceMac, "06:34:56:78:9A:BC");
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
