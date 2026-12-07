import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { memoryStore } from "./helpers/commercialMemory.js";
process.env.ENTERPRISE_JWT_SECRET = "test-enterprise-secret-not-for-production-0123456789";
process.env.BACKOFFICE_JWT_SECRET = "test-backoffice-secret-not-for-production-0123456789";
process.env.ENTERPRISE_REPORTING_SECRET = "test-internal-secret-not-for-production-0123456789";
process.env.BACKOFFICE_CLIENT_ID = "1";
process.env.ENTERPRISE_AUTO_BILLING_ENABLED = "false";
process.env.ENTERPRISE_JWT_EXPIRES_IN = "24h";
const store = memoryStore();
let server, backofficeServer, base, backofficeBase, adminToken, auditorToken, backofficeToken;
let closingId;
const month = "2026-09";
const adminId = "507f1f77bcf86cd799439011";
const auditId = "507f1f77bcf86cd799439012";
const api = async (method, path, body, token = adminToken, origin = base) => {
    const response = await fetch(
        origin + path,
        Object.assign(
            {},
            {
                method,
                headers: Object.assign(
                    {},
                    {
                        "Content-Type": "application/json",
                    },
                    token
                        ? {
                              Authorization: `Bearer ${token}`,
                          }
                        : {},
                ),
            },
            body
                ? {
                      body: JSON.stringify(body),
                  }
                : {},
        ),
    );
    return {
        status: response.status,
        body: await response.json(),
    };
};
const listen = (app) =>
    new Promise((resolve) => {
        const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
    });
before(async () => {
    const { adminConnection } = await import("../src/database/connections.js");
    const { adminModels } = await import("../src/models/index.js");
    const { sourceModels } = await import("../src/models/source/index.js");
    for (const model of Array.from(adminModels).concat(Array.from(Object.values(sourceModels))))
        store.attach(model);
    adminConnection.startSession = store.startSession;
    const passwordHash = await bcrypt.hash("Testing-password-2026", 4);
    store.list("adminusers").push(
        {
            _id: adminId,
            username: "admin",
            role: "admin",
            active: true,
            mfaEnabled: true,
            tokenVersion: 0,
            passwordHash,
        },
        {
            _id: auditId,
            username: "auditor",
            role: "auditor",
            active: true,
            mfaEnabled: true,
            tokenVersion: 0,
            passwordHash,
        },
    );
    store.list("merchantcompanies").push(
        {
            clientId: "1",
            active: true,
            mfaEnabled: true,
        },
        {
            clientId: "2",
            active: true,
            mfaEnabled: true,
        },
    );
    store.list("merchantbackofficesecrets").push({ clientId: "1", bridgeStatus: "active", reportingSecretHash: createHash("sha256").update(process.env.ENTERPRISE_REPORTING_SECRET).digest("hex") });
    const types = [
        "rfc_calculation",
        "bank_account_verification",
        "manual_bank_account_verification",
        "withdrawal_management",
    ];
    types.forEach((type, i) =>
        store.list("billingevents").push({
            _id: `event-${i}`,
            clientId: "1",
            websiteUsernameId: "demo-1001",
            eventType: type,
            status: "billable",
            quantity: 1,
            createdDate: "2026-09-15",
            createdTime: "10:00:00",
            billedDate: null,
            commercialStatementId: null,
        }),
    );
    store.list("billingevents").push({
        _id: "external-kyc",
        clientId: "1",
        eventType: "kyc_verification",
        status: "billable",
        quantity: 1,
        createdDate: "2026-09-15",
        createdTime: "10:00:00",
    });
    store.list("billingevents").push({
        _id: "another-company",
        clientId: "2",
        websiteUsernameId: "client-2",
        eventType: "rfc_calculation",
        status: "billable",
        quantity: 1,
        createdDate: "2026-09-15",
        createdTime: "10:00:00",
    });
    const app = (await import("../src/app.js")).default;
    server = await listen(app);
    base = `http://127.0.0.1:${server.address().port}`;
    adminToken = jwt.sign(
        {
            mfa: true,
            purpose: "access",
            version: 0,
        },
        process.env.ENTERPRISE_JWT_SECRET,
        {
            subject: adminId,
            issuer: "perfect-flow-enterprise",
            audience: "perfect-flow-admin",
            expiresIn: "1h",
        },
    );
    auditorToken = jwt.sign(
        {
            mfa: true,
            purpose: "access",
            version: 0,
        },
        process.env.ENTERPRISE_JWT_SECRET,
        {
            subject: auditId,
            issuer: "perfect-flow-enterprise",
            audience: "perfect-flow-admin",
            expiresIn: "1h",
        },
    );
    process.env.ENTERPRISE_REPORTING_URL = base;
    const { adminModels: backAdminModels } = await import(
        "../../../perfect-flow-backoffice/backend/src/models/index.js"
    );
    const { sourceModels: backSourceModels } = await import(
        "../../../perfect-flow-backoffice/backend/src/models/source/index.js"
    );
    for (const model of Array.from(backAdminModels).concat(
        Array.from(Object.values(backSourceModels)),
    ))
        store.attach(model);
    const backApp = (await import("../../../perfect-flow-backoffice/backend/src/app.js")).default;
    backofficeServer = await listen(backApp);
    backofficeBase = `http://127.0.0.1:${backofficeServer.address().port}`;
    backofficeToken = jwt.sign(
        {
            mfa: true,
            purpose: "access",
            version: 0,
        },
        process.env.BACKOFFICE_JWT_SECRET,
        {
            subject: adminId,
            issuer: "perfect-flow-backoffice",
            audience: "perfect-flow-admin",
            expiresIn: "1h",
        },
    );
});
after(async () => {
    for (const instance of [server, backofficeServer])
        if (instance) await new Promise((resolve) => instance.close(resolve));
});
test("HTTP real: autenticación requerida y rol auditor sin escritura", async () => {
    assert.equal((await api("GET", "/api/companies/1/billing-account", null, null)).status, 401);
    assert.equal(
        (
            await api(
                "POST",
                "/api/companies/1/billing-closings",
                {
                    month,
                },
                auditorToken,
            )
        ).status,
        403,
    );
});
test("login sin MFA en Enterprise limita el token al enrolamiento por diez minutos", async () => {
    const account = store.list("adminusers").find((user) => user.username === "admin");
    account.mfaEnabled = false;
    const response = await api(
        "POST",
        "/api/auth/login",
        {
            username: "admin",
            password: "Testing-password-2026",
        },
        null,
    );
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const decoded = jwt.decode(response.body.data.token);
    assert.equal(response.body.code, "MFA_ENROLLMENT_REQUIRED");
    assert.equal(decoded.purpose, "mfa_enrollment");
    assert.equal(decoded.mfa, false);
    assert.equal(decoded.exp - decoded.iat, 600);
    account.mfaEnabled = true;
});
test("tarifas solo USD, sin cobro KYC ni fecha de vigencia obligatoria", async () => {
    const route = "/api/companies/1/billing-rates";
    assert.equal(
        (
            await api("PUT", route, {
                eventType: "rfc_calculation",
                unitPrice: 1,
                currency: "MXN",
                active: true,
                mfaEnabled: true,
            })
        ).status,
        400,
    );
    assert.equal(
        (
            await api("PUT", route, {
                eventType: "kyc_verification",
                unitPrice: 1,
                currency: "USD",
                active: true,
                mfaEnabled: true,
            })
        ).status,
        400,
    );
    for (const eventType of [
        "rfc_calculation",
        "bank_account_verification",
        "manual_bank_account_verification",
        "withdrawal_management",
    ]) {
        const result = await api("PUT", route, {
            eventType,
            unitPrice: 1.25,
            currency: "USD",
            active: true,
            mfaEnabled: true,
        });
        assert.equal(result.status, 200, JSON.stringify(result.body));
    }
    assert.equal((await api("GET", route)).body.data.length, 4);
});
test("preview real excluye KYC y otros comercios, calcula 4 por 1.25 USD", async () => {
    const result = await api(
        "GET",
        "/api/companies/1/billing-preview?startDate=2026-09-01&endDate=2026-09-30",
    );
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.data.totals.amountUsd, 5);
    assert.equal(result.body.data.totals.events, 4);
});
test("rechaza mes en curso y período parcialmente superpuesto", async () => {
    const today = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Mexico_City",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).format(new Date());
    const result = await api("POST", "/api/companies/1/billing-closings", {
        month: today.slice(0, 7),
    });
    assert.equal(result.status, 409);
    assert.equal(result.body.code, "BILLING_MONTH_NOT_FINISHED");
    assert.equal(
        (
            await api("POST", "/api/companies/1/billing-closings", {
                startDate: "2026-09-15",
                endDate: "2026-10-14",
            })
        ).status,
        400,
    );
});
test("intento bancario incierto bloquea cierre; no se inventa resolución", async () => {
    store.list("providerbillingattempts").push({
        clientId: "1",
        date: "2026-09-15",
        billingState: "uncertain",
    });
    const result = await api("POST", "/api/companies/1/billing-closings", {
        month,
    });
    assert.equal(result.body.code, "PROVIDER_BILLING_UNRESOLVED");
    store.list("providerbillingattempts").length = 0;
});
test("dos solicitudes HTTP simultáneas devuelven el mismo cierre y cuatro reservas", async () => {
    const results = await Promise.all([
        api("POST", "/api/companies/1/billing-closings", {
            month,
        }),
        api("POST", "/api/companies/1/billing-closings", {
            month,
        }),
    ]);
    for (const result of results)
        assert.ok([200, 201].includes(result.status), JSON.stringify(result.body));
    assert.equal(results[0].body.data.id, results[1].body.data.id);
    closingId = results[0].body.data.id;
    assert.equal(store.list("billingusdclosingevents").length, 4);
    assert.equal(store.list("billingusdclosings").length, 1);
});
test("cambiar tarifa no revaloriza el cierre ni su preview histórico", async () => {
    await api("PUT", "/api/companies/1/billing-rates", {
        eventType: "rfc_calculation",
        unitPrice: 90,
        currency: "USD",
        active: true,
        mfaEnabled: true,
    });
    const preview = await api(
        "GET",
        "/api/companies/1/billing-preview?startDate=2026-09-01&endDate=2026-09-30",
    );
    assert.equal(preview.body.data.totals.amountUsd, 5);
    const account = await api("GET", "/api/companies/1/billing-account");
    assert.equal(account.body.data.remainingUsd, 5);
    assert.equal(account.body.data.closings[0].amountUsd, 5);
});
test("Backoffice consulta por canal autenticado únicamente su comercio", async () => {
    const result = await api(
        "GET",
        "/api/billing/account?clientId=2",
        null,
        backofficeToken,
        backofficeBase,
    );
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.data.clientId, "1");
    assert.equal(result.body.data.remainingUsd, 5);
    assert.equal(
        (
            await api(
                "POST",
                `/api/companies/1/billing-closings/${closingId}/paid`,
                {},
                backofficeToken,
                backofficeBase,
            )
        ).status,
        404,
    );
});
test("pago HTTP y reintento conservan datos y Backoffice ve saldo cero", async () => {
    const path = `/api/companies/1/billing-closings/${closingId}/paid`;
    const paid = await api("POST", path, {
        reference: "TEST-TRANSFER",
    });
    assert.equal(paid.status, 200);
    assert.equal(paid.body.data.status, "paid");
    const repeat = await api("POST", path, {
        reference: "DO-NOT-REPLACE",
    });
    assert.equal(repeat.body.data.alreadyRegistered, true);
    assert.equal(repeat.body.data.paymentReference, "TEST-TRANSFER");
    const result = await api("GET", "/api/billing/account", null, backofficeToken, backofficeBase);
    assert.equal(result.body.data.remainingUsd, 0);
    assert.equal(result.body.data.totalPaidUsd, 5);
    assert.equal(
        store.list("adminauditlogs").filter((x) => x.action === "usd_closing_paid").length,
        1,
    );
});
test("otros comercios, antiguos cierres MXN y rutas retiradas quedan protegidos", async () => {
    assert.equal(
        (await api("POST", `/api/companies/2/billing-closings/${closingId}/paid`, {})).status,
        404,
    );
    store.list("merchantbillingclosings").push({
        clientId: "2",
        startDate: "2026-09-01",
        endDate: "2026-09-30",
        amountMxn: 120,
    });
    const result = await api("POST", "/api/companies/2/billing-closings", {
        month,
    });
    assert.equal(result.body.code, "LEGACY_CLOSING_OVERLAP");
    const legacy = await api("POST", `/api/companies/1/billing-closings/${closingId}/statements`, {
        closingId,
    });
    assert.equal(legacy.status, 410, JSON.stringify(legacy.body));
    assert.equal(
        (
            await api("POST", "/api/companies/1/exchange-rates", {
                effectiveFrom: "2026-10-26",
                rate: 20,
            })
        ).status,
        410,
    );
});
test("cierre mensual continúa con otros comercios tras un error y no duplica el ya pagado", async () => {
    store.list("merchantcompanies").push({
        clientId: "3",
        active: true,
        mfaEnabled: true,
    });
    const { runMonthlyBilling } = await import("../src/services/monthlyBilling.service.js");
    const result = await runMonthlyBilling({
        operator: "test-automatic",
        today: "2026-10-01",
    });
    assert.equal(result.results.find((row) => row.clientId === "1").status, "already_closed");
    assert.equal(result.results.find((row) => row.clientId === "2").code, "LEGACY_CLOSING_OVERLAP");
    assert.equal(result.results.find((row) => row.clientId === "3").status, "closed");
    const first = store.list("billingusdclosings").find((row) => row.clientId === "1");
    assert.equal(first.status, "paid");
    assert.equal(store.list("billingusdclosings").filter((row) => row.clientId === "1").length, 1);
});
for (const eventType of [
    "rfc_calculation",
    "bank_account_verification",
    "manual_bank_account_verification",
    "withdrawal_management",
]) {
    test(`Reporte HTTP filtrado ${eventType}: importe y filas conservan el mismo alcance`, async () => {
        const query = `startDate=2026-09-01&endDate=2026-09-30&clientId=1&eventType=${eventType}`;
        for (const [origin, token] of [
            [base, adminToken],
            [backofficeBase, backofficeToken],
        ]) {
            const result = await api("GET", `/api/reports/billing?${query}`, null, token, origin);
            assert.equal(result.status, 200, JSON.stringify(result.body));
            assert.equal(result.body.data.total, 1);
            assert.equal(result.body.data.rows[0].eventType, eventType);
            assert.equal(result.body.data.billingTotals.events, 1);
            assert.equal(
                result.body.data.billingTotals.amountUsd,
                1.25,
                "el cierre conserva la tarifa original",
            );
            assert.match(result.body.data.billingTotalsLabel, /filtros/);
        }
    });
}
for (const filter of [
    "websiteUsernameId=another-player",
    "paymentProcessor=unknown-processor",
    "status=cancelled",
]) {
    test(`Reporte HTTP sin coincidencias ${filter}: no muestra el total de otros eventos`, async () => {
        const result = await api(
            "GET",
            `/api/reports/billing?startDate=2026-09-01&endDate=2026-09-30&clientId=1&${filter}`,
        );
        assert.equal(result.status, 200, JSON.stringify(result.body));
        assert.equal(result.body.data.total, 0);
        assert.equal(result.body.data.billingTotals.events, 0);
        assert.equal(result.body.data.billingTotals.amountUsd, 0);
    });
}
test("HTTP seis servicios incluyendo identidad PLD y SAT: cantidades diferentes, tarifa cero, preview variable, cierre congelado y pago", async () => {
    store.list("merchantbackofficesecrets").push({ clientId: "1", bridgeStatus: "active", reportingSecretHash: createHash("sha256").update(process.env.ENTERPRISE_REPORTING_SECRET).digest("hex") });
    const types = [
        "rfc_calculation",
        "bank_account_verification",
        "manual_bank_account_verification",
        "withdrawal_management",
        "pld_identity_verification",
        "fiscal_rfc_validation",
    ];
    const prices = [0, 0.01, 1.25, 10, 2.50, 0.50];
    const clientId = "matrix-company";
    store.list("merchantcompanies").push({
        clientId,
        active: true,
    });
    for (let i = 0; i < types.length; i++) {
        store.list("billingevents").push({
            _id: `matrix-${i}`,
            clientId,
            websiteUsernameId: "matrix-player",
            paymentProcessor: "matrix-processor",
            eventType: types[i],
            quantity: i + 1,
            status: "billable",
            createdDate: "2026-08-15",
            createdTime: "10:00:00",
            billedDate: null,
            commercialStatementId: null,
        });
        assert.equal(
            (
                await api("PUT", `/api/companies/${clientId}/billing-rates`, {
                    eventType: types[i],
                    unitPrice: prices[i],
                    currency: "USD",
                    active: true,
                })
            ).status,
            200,
        );
    }
    const previewPath = `/api/companies/${clientId}/billing-preview?startDate=2026-08-01&endDate=2026-08-31`;
    const first = await api("GET", previewPath);
    assert.equal(first.status, 200);
    assert.equal(first.body.data.totals.amountUsd, 59.27);
    const filtered = await api(
        "GET",
        `/api/reports/billing?startDate=2026-08-01&endDate=2026-08-31&clientId=${clientId}&paymentProcessor=matrix-processor&eventType=withdrawal_management`,
    );
    assert.equal(filtered.body.data.total, 1);
    assert.equal(filtered.body.data.billingTotals.amountUsd, 40);
    const pld = await api("GET", `/api/reports/billing?startDate=2026-08-01&endDate=2026-08-31&clientId=${clientId}&eventType=pld_identity_verification`);
    assert.equal(pld.body.data.total, 1);
    assert.equal(pld.body.data.billingTotals.amountUsd, 12.50);
    const sat = await api("GET", `/api/reports/billing?startDate=2026-08-01&endDate=2026-08-31&clientId=${clientId}&eventType=fiscal_rfc_validation`);
    assert.equal(sat.body.data.total, 1);
    assert.equal(sat.body.data.billingTotals.amountUsd, 3);
    assert.equal(
        store.list("billingusdclosings").filter((x) => x.clientId === clientId).length,
        0,
        "consultar no emite un cierre",
    );
    await api("PUT", `/api/companies/${clientId}/billing-rates`, {
        eventType: "rfc_calculation",
        unitPrice: 2,
        currency: "USD",
        active: true,
    });
    assert.equal(
        (await api("GET", previewPath)).body.data.totals.amountUsd,
        61.27,
        "un período sin cierre utiliza tarifa actual",
    );
    const closed = await api("POST", `/api/companies/${clientId}/billing-closings`, {
        month: "2026-08",
    });
    assert.ok([200, 201].includes(closed.status), JSON.stringify(closed.body));
    assert.equal(closed.body.data.amountUsd, 61.27);
    assert.equal(
        store.list("billingusdclosingevents").filter((x) => x.clientId === clientId).length,
        6,
    );
    assert.equal(
        store
            .list("billingevents")
            .filter((x) => x.clientId === clientId)
            .every((x) => x.billedDate === null),
        true,
        "Enterprise no escribe en los datos operativos",
    );
    for (const eventType of types)
        await api("PUT", `/api/companies/${clientId}/billing-rates`, {
            eventType,
            unitPrice: 100,
            currency: "USD",
            active: true,
        });
    assert.equal(
        (await api("GET", previewPath)).body.data.totals.amountUsd,
        61.27,
        "un cierre no cambia con tarifas posteriores",
    );
    const id = closed.body.data.id;
    const paid = await api("POST", `/api/companies/${clientId}/billing-closings/${id}/paid`, {
        reference: "MATRIX-PAYMENT",
    });
    assert.equal(paid.status, 200);
    assert.equal(paid.body.data.status, "paid");
    const account = await api("GET", `/api/companies/${clientId}/billing-account`);
    assert.equal(account.body.data.remainingUsd, 0);
    assert.equal(account.body.data.totalPaidUsd, 61.27);
});

test("HTTP identidad AWS e híbrida: tarifa independiente, cierre inmutable e idempotente; duplicado tardío no se factura", async () => {
    const clientId = "aws-billing-company";
    store.list("merchantcompanies").push({ clientId, active: true });
    for (const [eventType, unitPrice] of [["pld_identity_verification", 2.50], ["pld_identity_verification_aws", 1.25]]) {
        assert.equal((await api("PUT", '/api/companies/' + clientId + "/billing-rates", {
            eventType, unitPrice, currency: "USD", active: true,
        })).status, 200);
    }
    for (const [id, eventType, source] of [
        ["aws-ev-1", "pld_identity_verification_aws", "aws_verificamex_hybrid"],
        ["aws-ev-2", "pld_identity_verification_aws", "aws_only"],
        ["vmx-ev-1", "pld_identity_verification", "verificamex_v3"]
    ]) {
        store.list("billingevents").push({
            _id: id, clientId, websiteUsernameId: "player-" + id, eventType,
            verificationSource: source, referenceType: "pld_identity_session",
            referenceId: "session-" + id, quantity: 1, status: "billable",
            createdDate: "2026-09-10", createdTime: "11:00:00",
            billedDate: null, commercialStatementId: null
        });
    }
    const previewPath = '/api/companies/' + clientId + "/billing-preview?startDate=2026-09-01&endDate=2026-09-30";
    assert.equal((await api("GET", previewPath)).body.data.totals.amountUsd, 5);
    const report = await api("GET", '/api/reports/billing?startDate=2026-09-01&endDate=2026-09-30&clientId=' + clientId + "&eventType=pld_identity_verification_aws");
    assert.equal(report.status, 200);
    assert.equal(report.body.data.total, 2);
    assert.equal(report.body.data.billingTotals.amountUsd, 2.50);
    assert.deepEqual(new Set(report.body.data.rows.map(row => row.verificationSource)), new Set(["aws_verificamex_hybrid", "aws_only"]));
    const closingPath = '/api/companies/' + clientId + "/billing-closings";
    const first = await api("POST", closingPath, { month: "2026-09" });
    assert.ok([200, 201].includes(first.status), JSON.stringify(first.body));
    assert.equal(first.body.data.eventCount, 3);
    assert.equal(first.body.data.amountUsd, 5);
    const same = await api("POST", closingPath, { month: "2026-09" });
    assert.equal(same.status, 200);
    assert.equal(same.body.data.id, first.body.data.id);
    assert.equal(store.list("billingusdclosingevents").filter(row => row.clientId === clientId).length, 3);
    assert.equal((await api("PUT", '/api/companies/' + clientId + "/billing-rates", {
        eventType: "pld_identity_verification_aws", unitPrice: 9, currency: "USD", active: true,
    })).status, 200);
    assert.equal((await api("GET", previewPath)).body.data.totals.amountUsd, 5);
    const paid = await api("POST", closingPath + "/" + first.body.data.id + "/paid", { reference: "AWS-FIXTURE-PAID" });
    assert.equal(paid.status, 200);
    assert.equal(paid.body.data.status, "paid");

    // Simula un registro histórico anómalo de una segunda modalidad para la misma sesión,
    // incluso si llega en otro período y se filtra por un solo concepto.
    store.list("billingevents").push({
        _id: "late-duplicate", clientId, websiteUsernameId: "player-aws-ev-1",
        referenceType: "pld_identity_session", referenceId: "session-aws-ev-1",
        eventType: "pld_identity_verification", quantity: 1, status: "billable",
        verificationSource: "verificamex_v3", createdDate: "2026-10-02", createdTime: "08:00:00",
        billedDate: null, commercialStatementId: null
    });
    const lateReport = await api("GET", '/api/reports/billing?startDate=2026-10-01&endDate=2026-10-31&clientId=' + clientId + "&eventType=pld_identity_verification");
    assert.equal(lateReport.status, 200);
    assert.equal(lateReport.body.data.rows[0].pricingIssue, "DUPLICATED_PLD_BILLING_SESSION");
    assert.equal(lateReport.body.data.rows[0].amountUsd, null);
    assert.equal(lateReport.body.data.billingTotals.unpricedEvents, 1);
    assert.equal((await api("GET", previewPath)).body.data.totals.amountUsd, 5, "el cierre pagado conserva sus importes");
    const blocked = await api("POST", closingPath, { month: "2026-10" });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, "DUPLICATED_PLD_BILLING_SESSION");
    assert.equal(store.list("billingusdclosingevents").filter(row => row.clientId === clientId).length, 3, "sin nuevos cargos");
});

test("HTTP AWS sin tarifa no hereda precio Verificamex, cero explícito y reporte Backoffice por comercio", async () => {
    const clientId = "1";
    const range = "startDate=2026-07-01&endDate=2026-07-31&clientId=1&eventType=pld_identity_verification_aws";
    const path = "/api/reports/billing?" + range;
    for (const [id, client, status, eventType, source] of [
        ["aws-missing", "1", "billable", "pld_identity_verification_aws", "aws_verificamex_hybrid"],
        ["aws-cancelled", "1", "cancelled", "pld_identity_verification", "verificamex_v3"],
        ["aws-other-client", "2", "billable", "pld_identity_verification", "verificamex_v3"]
    ]) {
        store.list("billingevents").push({
            _id: id, clientId: client, websiteUsernameId: "player-" + id,
            referenceType: "pld_identity_session", referenceId: "shared-session-reference",
            eventType, verificationSource: source, quantity: 1, status,
            createdDate: "2026-07-10", createdTime: "10:00:00", billedDate: null,
            commercialStatementId: null
        });
    }
    assert.equal((await api("PUT", "/api/companies/1/billing-rates", {
        eventType: "pld_identity_verification", unitPrice: 2, currency: "USD", active: true
    })).status, 200);
    for (const [origin, token] of [[base, adminToken], [backofficeBase, backofficeToken]]) {
        const result = await api("GET", path, null, token, origin);
        assert.equal(result.status, 200, JSON.stringify(result.body));
        assert.equal(result.body.data.total, 1);
        assert.equal(result.body.data.rows[0].eventType, "pld_identity_verification_aws");
        assert.equal(result.body.data.rows[0].pricingIssue, "RATE_NOT_AVAILABLE");
        assert.equal(result.body.data.rows[0].amountUsd, null);
        assert.equal(result.body.data.billingTotals.unpricedEvents, 1);
    }
    const blocked = await api("POST", "/api/companies/1/billing-closings", { month: "2026-07" });
    assert.equal(blocked.status, 422);
    assert.equal(blocked.body.code, "BILLING_NOT_CONFIRMED");
    assert.equal((await api("PUT", "/api/companies/1/billing-rates", {
        eventType: "pld_identity_verification_aws", unitPrice: 0, currency: "USD", active: true
    })).status, 200);
    const result = await api("GET", path, null, backofficeToken, backofficeBase);
    assert.equal(result.body.data.rows[0].amountUsd, 0);
    assert.equal(result.body.data.rows[0].pricingIssue, null);
    assert.equal(result.body.data.billingTotals.unpricedEvents, 0);
    const closed = await api("POST", "/api/companies/1/billing-closings", { month: "2026-07" });
    assert.ok([200, 201].includes(closed.status), JSON.stringify(closed.body));
    assert.equal(closed.body.data.eventCount, 1);
    assert.equal(closed.body.data.amountUsd, 0);
});

test("HTTP dos conceptos PLD en la misma sesión sin cerrar: ambos quedan sin importe hasta conciliación", async () => {
    const clientId = "pld-duplicate-company";
    store.list("merchantcompanies").push({ clientId, active: true });
    for (const [eventType, source] of [
        ["pld_identity_verification", "verificamex_v3"],
        ["pld_identity_verification_aws", "aws_verificamex_hybrid"]
    ]) {
        assert.equal((await api("PUT", "/api/companies/" + clientId + "/billing-rates", {
            eventType, unitPrice: 2, currency: "USD", active: true,
        })).status, 200);
        store.list("billingevents").push({
            _id: clientId + eventType, clientId, websiteUsernameId: "player-pld",
            referenceType: "pld_identity_session", referenceId: "conflicting-session",
            eventType, verificationSource: source, quantity: 1, status: "billable",
            createdDate: "2026-07-10", createdTime: "10:00:00",
            billedDate: null, commercialStatementId: null,
        });
    }
    const dates = "?startDate=2026-07-01&endDate=2026-07-31";
    const preview = await api("GET", "/api/companies/" + clientId + "/billing-preview" + dates);
    assert.equal(preview.status, 200);
    assert.equal(preview.body.data.totals.unpricedEvents, 2);
    assert.equal(preview.body.data.totals.amountUsd, 0);
    for (const eventType of ["pld_identity_verification", "pld_identity_verification_aws"]) {
        const report = await api("GET", "/api/reports/billing" + dates + "&clientId=" + clientId + "&eventType=" + eventType);
        assert.equal(report.status, 200);
        assert.equal(report.body.data.rows[0].pricingIssue, "DUPLICATED_PLD_BILLING_SESSION");
        assert.equal(report.body.data.rows[0].amountUsd, null);
    }
    const closed = await api("POST", "/api/companies/" + clientId + "/billing-closings", { month: "2026-07" });
    assert.equal(closed.status, 409);
    assert.equal(closed.body.code, "DUPLICATED_PLD_BILLING_SESSION");
    assert.equal(store.list("billingusdclosingevents").filter(row => row.clientId === clientId).length, 0);
});
