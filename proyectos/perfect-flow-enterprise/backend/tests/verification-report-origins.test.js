/**
 * Prueba los servidores HTTP reales de Enterprise y Backoffice con persistencia aislada.
 * Verifica origen de evidencia, reutilización, filtros, conteos, proyección y Excel.
 * Las sesiones son accesos al portal: nunca se suman como verificaciones nuevas.
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import jwt from "jsonwebtoken";
import ExcelJS from "exceljs";
import { memoryStore } from "./helpers/commercialMemory.js";
import { attachReportReadModel } from "./helpers/reportReadModel.js";
process.env.ENTERPRISE_JWT_SECRET = "test-enterprise-report-origins-0123456789";
process.env.BACKOFFICE_JWT_SECRET = "test-backoffice-report-origins-0123456789";
process.env.ENTERPRISE_REPORTING_SECRET = "test-reporting-origins-internal-0123456789";
process.env.ENTERPRISE_AUTO_BILLING_ENABLED = "false";
process.env.BACKOFFICE_CLIENT_ID = "1";
const store = memoryStore();
const apps = [];
const adminId = "507f1f77bcf86cd799439011";
const auditorId = "507f1f77bcf86cd799439012";
const clabe = "014180140430065410";
const origins = {
    manual: "Verificación manual",
    external_validation: "Automática (validate)",
    payment_processor: "Datos con certeza del procesador",
    withdrawal: "Automática desde retiro",
};
const states = ["initiating", "pending", "verified", "review", "rejected", "error"];
const evidence = store.list("accountverifications");

/** Crea datos sintéticos, incluidos campos privados que la proyección debe excluir. */
const row = (id, source, overrides = {}) =>
    Object.assign(
        {},
        {
            _id: id,
            clientId: "1",
            websiteUsernameId: "matrix",
            clabe,
            source,
            status: "verified",
            trackingCode: `tracking-${id}`,
            createdDate: "2026-10-15",
            createdTime: "10:00:00",
            completedDate: "2026-10-15",
            completedTime: "10:05:00",
            sessionId: "test-capability-must-not-be-exported",
            providerResponse: {
                private: true,
            },
        },
        overrides,
    );
for (const clientId of ["1", "2"])
    for (const source of Object.keys(origins)) {
        for (const status of states)
            evidence.push(
                row(`${clientId}-${source}-${status}`, source, {
                    clientId,
                    status,
                }),
            );
    }
evidence.push(
    row("auto-with-popup", "external_validation", {
        websiteUsernameId: "reused",
    }),
    row("manual-with-deposit", "manual", {
        websiteUsernameId: "reused",
    }),
    row("old-manual", "manual", {
        createdDate: "2026-09-30",
    }),
    row("future-manual", "manual", {
        createdDate: "2026-11-01",
    }),
    row("legacy-unknown", "legacy_unknown", {
        websiteUsernameId: "legacy",
    }),
);
for (let i = 0; i < 102; i++)
    evidence.push(
        row(`bulk-${String(i).padStart(3, "0")}`, "manual", {
            websiteUsernameId: "bulk",
        }),
    );
const failedCustomer = { clientId: "1", websiteUsernameId: "technical-errors" };
evidence.push(row("persisted-error", "external_validation", {
    ...failedCustomer, status: "error", errorCode: "PROVIDER_ERROR", errorRequestId: "persisted-request",
}));
store.list("accountverificationsessions").push({
    ...failedCustomer, _id: "manual-error", sessionId: "manual-error-session", clabe,
    lastErrorCode: "BANK_CONFIGURATION", lastErrorRequestId: "manual-error-request",
    createdDate: "2026-10-15", createdTime: "10:00:00",
});
const errorEvent = {
    ...failedCustomer,
    occurredAt: new Date("2026-10-15T16:00:00Z"),
    severity: "error", code: "DEPOSIT_DATA_CONFLICT", providerResponse: { private: true },
};
store.list("processevents").push(
    { ...errorEvent, _id: "validate-rejected", process: "POST /accounts/validation" },
    { ...errorEvent, _id: "validate-duplicate", process: "POST /accounts/validation", requestId: "persisted-request" },
    { ...errorEvent, _id: "manual-duplicate", process: "POST /:sessionId/verify-clabe", sessionId: "manual-error-session", requestId: "manual-error-request" },
    { ...errorEvent, _id: "withdrawal-rejected", process: "POST /:sessionId/verify-clabe", sessionId: "withdrawal-session" },
    { ...errorEvent, _id: "other-tenant-validate", clientId: "2", process: "POST /accounts/validation" },
);
for (const verification of evidence.filter((item) => item.websiteUsernameId === "reused")) {
    for (let i = 0; i < 3; i++)
        store.list("accountverificationsessions").push({
            sessionId: `test-session-${verification._id}-${i}`,
            clientId: verification.clientId,
            websiteUsernameId: verification.websiteUsernameId,
            clabe,
            trackingCode: verification.trackingCode,
            status: "verified",
        });
    const manual = verification.source === "manual";
    store.list("billingevents").push({
        _id: `billing-${verification._id}`,
        clientId: "1",
        websiteUsernameId: "reused",
        eventType: manual ? "manual_bank_account_verification" : "bank_account_verification",
        verificationSource: verification.source,
        accountVerificationId: verification._id,
        referenceId: verification._id,
        quantity: 1,
        status: "billable",
        createdDate: "2026-10-15",
        createdTime: "10:00:00",
        billedDate: null,
        commercialStatementId: null,
    });
}
const snapshot = JSON.stringify(evidence);

/** Envía una consulta real con JWT sintético; Excel se abre con el lector de archivos real. */
const request = async (
    app,
    report = "validations",
    query = {},
    { exportFile = false, role = "admin" } = {},
) => {
    const params = new URLSearchParams(
        Object.assign(
            {},
            {
                startDate: "2026-10-01",
                endDate: "2026-10-31",
                clientId: "1",
                websiteUsernameId: "matrix",
            },
            query,
        ),
    );
    const response = await fetch(
        `${app.base}/api/reports/${report}${exportFile ? "/export" : ""}?${params}`,
        {
            headers: role
                ? {
                      Authorization: `Bearer ${app.tokens[role]}`,
                  }
                : {},
        },
    );
    if (!response.ok || !exportFile)
        return {
            status: response.status,
            body: await response.json(),
        };
    assert.match(response.headers.get("content-type"), /spreadsheetml/);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()));
    const sheet = workbook.worksheets[0];
    const headers = sheet.getRow(1).values;
    return {
        status: response.status,
        sheet,
        headers,
        values: (label) =>
            sheet
                .getRows(2, sheet.rowCount - 1)
                ?.map((item) => item.getCell(headers.indexOf(label)).value) || [],
    };
};
const data = async (...args) => {
    const result = await Reflect.apply(request, undefined, Array.from(args));
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body.data;
};
before(async () => {
    store.list("adminusers").push(
        {
            _id: adminId,
            username: "report-admin",
            role: "admin",
            active: true,
            mfaEnabled: true,
            tokenVersion: 0,
        },
        {
            _id: auditorId,
            username: "report-auditor",
            role: "auditor",
            active: true,
            mfaEnabled: true,
            tokenVersion: 0,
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
    for (const name of ["enterprise", "backoffice"]) {
        const path =
            name === "enterprise" ? "../src" : "../../../perfect-flow-backoffice/backend/src";
        const { adminModels } = await import(`${path}/models/index.js`);
        const { sourceModels } = await import(`${path}/models/source/index.js`);
        for (const Model of Array.from(adminModels).concat(Array.from(Object.values(sourceModels))))
            store.attach(Model);
        attachReportReadModel(sourceModels.accountverifications, evidence, name === "backoffice" ? store.list : undefined);
        for (const method of ["find", "countDocuments", "aggregate"]) {
            sourceModels.accountverificationsessions[method] = () => {
                throw new Error(
                    "Una sesión no debe sumarse ni usarse para reclasificar el reporte de evidencia",
                );
            };
        }
        const app = (await import(`${path}/app.js`)).default;
        const server = await new Promise((resolve) => {
            const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
        });
        const base = `http://127.0.0.1:${server.address().port}`;
        const secret = process.env[`${name.toUpperCase()}_JWT_SECRET`];
        const tokens = Object.fromEntries(
            [
                ["admin", adminId],
                ["auditor", auditorId],
            ].map(([role, id]) => [
                role,
                jwt.sign(
                    {
                        mfa: true,
                        purpose: "access",
                        version: 0,
                    },
                    secret,
                    {
                        subject: id,
                        issuer: `perfect-flow-${name}`,
                        audience: "perfect-flow-admin",
                        expiresIn: "1h",
                    },
                ),
            ]),
        );
        apps.push({
            name,
            server,
            base,
            tokens,
        });
        if (name === "enterprise") process.env.ENTERPRISE_REPORTING_URL = base;
    }
});
after(async () => {
    for (const app of apps) await new Promise((resolve) => app.server.close(resolve));
    assert.equal(
        JSON.stringify(evidence),
        snapshot,
        "Consultar y exportar no modifica el origen ni la evidencia",
    );
});
for (const name of ["enterprise", "backoffice"]) {
    const app = () => apps.find((item) => item.name === name);
    for (const source of Object.keys(origins))
        for (const status of states) {
            test(`${name}: origen ${source}, estado ${status}, mismo ID y CLABE`, async () => {
                const result = await data(app(), "validations", {
                    source,
                    status,
                    clabe,
                });
                assert.equal(result.total, 1);
                assert.deepEqual(
                    result.rows.map((item) => item._id),
                    [`1-${source}-${status}`],
                );
                assert.equal(result.rows[0].source, source);
                assert.equal(result.rows[0].providerResponse, undefined);
                assert.equal(result.rows[0].sessionId, undefined);
            });
        }
    test(`${name}: el reporte manual conserva el origen aunque el query pida otro`, async () => {
        const all = await data(app());
        assert.equal(all.total, 24);
        const manual = await data(app(), "manual_verifications", {
            source: "external_validation",
        });
        assert.equal(manual.total, name === "backoffice" ? 7 : 6);
        assert.equal(manual.rows.filter(item => item.source === "manual").length, 6);
        assert.deepEqual(manual.rows.filter(item => item.source !== "manual").map(item => item.status),
            name === "backoffice" ? ["error"] : []);
        assert.equal(
            manual.rows.find((item) => item.status === "verified").verificationDurationMinutes,
            5,
        );
    });
    test(`${name}: seis sesiones reutilizadas mantienen dos evidencias y dos consumos`, async () => {
        const all = await data(app(), "validations", {
            websiteUsernameId: "reused",
        });
        assert.equal(all.total, 2);
        const manual = await data(app(), "manual_verifications", {
            websiteUsernameId: "reused",
        });
        assert.deepEqual(
            manual.rows.map((item) => item._id),
            ["manual-with-deposit"],
        );
        const automatic = await data(app(), "validations", {
            websiteUsernameId: "reused",
            source: "external_validation",
        });
        assert.deepEqual(
            automatic.rows.map((item) => item._id),
            ["auto-with-popup"],
        );
        const billing = await data(app(), "billing", {
            websiteUsernameId: "reused",
        });
        assert.equal(billing.total, 2);
        assert.deepEqual(billing.rows.map((item) => item.eventType).sort(), [
            "bank_account_verification",
            "manual_bank_account_verification",
        ]);
    });
    test(`${name}: paginación no repite ni pierde verificaciones`, async () => {
        const ids = [];
        for (let page = 1; page <= 3; page++) {
            const result = await data(app(), "validations", {
                source: "manual",
                limit: "2",
                page: String(page),
            });
            assert.equal(result.total, 6);
            assert.equal(result.rows.length, 2);
            for (const _item of result.rows.map((item) => item._id)) {
                ids.push(_item);
            }
        }
        assert.equal(new Set(ids).size, 6);
    });
    for (const source of Object.keys(origins)) {
        test(`${name}: Excel respeta filtro y etiqueta ${source}`, async () => {
            const result = await request(
                app(),
                "validations",
                {
                    source,
                },
                {
                    exportFile: true,
                },
            );
            assert.equal(result.status, 200);
            assert.equal(result.sheet.rowCount, 7);
            assert.deepEqual(result.values("Origen"), Array(6).fill(origins[source]));
            assert.ok(result.values("CLABE").every((value) => value === clabe));
            assert.ok(!result.headers.includes("sessionId"));
            assert.ok(!result.headers.includes("providerResponse"));
        });
    }
    test(`${name}: Excel manual exporta 102 filas sin repetir la primera página`, async () => {
        const result = await request(
            app(),
            "manual_verifications",
            {
                websiteUsernameId: "bulk",
            },
            {
                exportFile: true,
            },
        );
        assert.equal(result.status, 200);
        assert.equal(result.sheet.rowCount, 103);
        assert.equal(new Set(result.values("Referencia bancaria")).size, 102);
        assert.deepEqual(result.values("Origen"), Array(102).fill(origins.manual));
    });
    test(`${name}: auditor conserva el origen y recibe CLABE enmascarada en JSON y Excel`, async () => {
        const result = await data(
            app(),
            "validations",
            {
                source: "manual",
            },
            {
                role: "auditor",
            },
        );
        assert.ok(
            result.rows.every(
                (item) => item.source === "manual" && item.clabe === "•".repeat(14) + "5410",
            ),
        );
        const excel = await request(
            app(),
            "validations",
            {
                source: "manual",
            },
            {
                role: "auditor",
                exportFile: true,
            },
        );
        assert.ok(excel.values("CLABE").every((value) => value === "•".repeat(14) + "5410"));
    });
    test(`${name}: origen desconocido no se transforma en manual ni validate`, async () => {
        const result = await data(app(), "validations", {
            websiteUsernameId: "legacy",
        });
        assert.equal(result.rows[0].source, "legacy_unknown");
        assert.equal(
            (
                await data(app(), "manual_verifications", {
                    websiteUsernameId: "legacy",
                })
            ).total,
            0,
        );
        const excel = await request(
            app(),
            "validations",
            {
                websiteUsernameId: "legacy",
            },
            {
                exportFile: true,
            },
        );
        assert.deepEqual(excel.values("Origen"), ["legacy_unknown"]);
    });
    test(`${name}: fechas, usuario y autenticación limitan el reporte`, async () => {
        assert.equal(
            (
                await request(
                    app(),
                    "validations",
                    {},
                    {
                        role: null,
                    },
                )
            ).status,
            401,
        );
        assert.equal(
            (
                await data(app(), "validations", {
                    websiteUsernameId: "missing",
                })
            ).total,
            0,
        );
        assert.equal(
            (
                await request(app(), "validations", {
                    startDate: "2026-11-01",
                })
            ).status,
            400,
        );
    });
}
test("Backoffice incluye fallos previos a guardar la verificación y conserva origen, privacidad y exportación", async () => {
    const backoffice = apps.find(item => item.name === "backoffice");
    const query = { websiteUsernameId: failedCustomer.websiteUsernameId, status: "error" };
    const report = await data(backoffice, "manual_verifications", query, { role: "auditor" });
    assert.equal(report.total, 3);
    assert.deepEqual(report.rows.map(item => item._id).sort(), ["manual-error", "persisted-error", "validate-rejected"]);
    const byId = new Map(report.rows.map(item => [item._id, item]));
    assert.equal(byId.get("manual-error").source, "manual");
    assert.equal(byId.get("manual-error").clabe.slice(-4), "5410");
    assert.notEqual(byId.get("manual-error").clabe, clabe);
    assert.equal(byId.get("validate-rejected").source, "external_validation");
    assert.equal(byId.get("validate-rejected").clabe, undefined);
    assert.ok(report.rows.every(item => item.providerResponse === undefined));
    const file = await request(backoffice, "manual_verifications", query, { exportFile: true });
    assert.equal(file.status, 200);
    assert.deepEqual(file.values("Código de error").sort(), ["BANK_CONFIGURATION", "DEPOSIT_DATA_CONFLICT", "PROVIDER_ERROR"]);
});
test("Enterprise puede seleccionar otro comercio; Backoffice rechaza el cruce en JSON y Excel", async () => {
    const enterprise = apps[0],
        backoffice = apps[1];
    const result = await data(enterprise, "validations", {
        clientId: "2",
        source: "manual",
    });
    assert.equal(result.total, 6);
    assert.ok(result.rows.every((item) => item.clientId === "2"));
    for (const exportFile of [false, true]) {
        const denied = await request(
            backoffice,
            "validations",
            {
                clientId: "2",
            },
            {
                exportFile,
            },
        );
        assert.equal(denied.status, 403);
        assert.equal(denied.body.code, "CLIENT_SCOPE_FORBIDDEN");
    }
    const implicit = await data(backoffice, "validations", {
        clientId: "",
        source: "manual",
    });
    assert.equal(implicit.total, 6);
    assert.ok(implicit.rows.every((item) => item.clientId === "1"));
});
