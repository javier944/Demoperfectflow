/** Pruebas de regresión QA Ciclo 2 (Enterprise backend): #29, #32, #34, #40. */
import test from "node:test";
import assert from "node:assert/strict";
import { buildProviderCostReport } from "../src/services/billingProviderCosts.service.js";
import { BILLING_EVENT_TYPES, BILLING_EVENT_LABELS } from "../src/config/billing.js";

test("#29 — dailyTrends conserva null/no estimable para días con costo desconocido o margen no comparable (nunca cero)", () => {
    const t1 = new Date("2026-12-05T12:00:00Z");
    const t2 = new Date("2026-12-06T12:00:00Z");
    const rates = [
        { provider: "aws", service: "ine_ocr_front", version: 1, active: true, unitCostMicros: 1500, effectiveAt: new Date("2026-01-01T00:00:00Z") }
    ];
    const events = [
        {
            _id: "ev-known",
            eventType: "identity_ocr_front",
            referenceType: "standalone_identity_operation",
            referenceId: "op-known",
            createdDate: "2026-12-05",
            createdAt: t1,
            quantity: 1,
            providerExecution: {
                providerMode: "standalone",
                fallbackUsed: false,
                steps: [{ provider: "aws", service: "ine_ocr_front", status: "accepted", quantity: 1, occurredAt: t1, engine: "textract", attemptRole: "primary" }]
            }
        },
        {
            _id: "ev-unknown",
            eventType: "identity_ocr_back",
            referenceType: "standalone_identity_operation",
            referenceId: "op-unknown",
            createdDate: "2026-12-06",
            createdAt: t2,
            quantity: 1,
            providerExecution: {
                providerMode: "standalone",
                fallbackUsed: false,
                // Sin tarifa Bedrock registrada -> costo desconocido (null), NO cero.
                steps: [{ provider: "aws", service: "ine_ocr_back", status: "accepted", quantity: 1, occurredAt: t2, engine: "bedrock", modelId: "us.amazon.nova-pro-v1:0", attemptRole: "primary", usage: { inputTokens: 1000, outputTokens: 200 } }]
            }
        }
    ];
    const sales = new Map([["ev-known", 0.5], ["ev-unknown", 0.5]]);
    const report = buildProviderCostReport({ events, rates, sales, startDate: "2026-12-05", endDate: "2026-12-06" });

    assert.equal(report.dailyTrends.length, 2);
    const dayKnown = report.dailyTrends.find(d => d.date === "2026-12-05");
    const dayUnknown = report.dailyTrends.find(d => d.date === "2026-12-06");

    assert.equal(dayKnown.costComplete, true);
    assert.equal(dayKnown.estimatedCostUsd, 0.0015);
    assert.equal(dayKnown.comparableSaleUsd, 0.5);
    assert.equal(dayKnown.comparableMarginUsd, 0.4985);

    assert.equal(dayUnknown.costComplete, false);
    assert.equal(dayUnknown.estimatedCostUsd, null, "Día con costo desconocido NO debe convertirse en 0");
    assert.equal(dayUnknown.knownCostUsd, null);
    assert.equal(dayUnknown.comparableSaleUsd, null);
    assert.equal(dayUnknown.comparableMarginUsd, null);
});

test("#32 — Fallback bancario STP -> Verificamex registra 1 primario + 1 respaldo (no 2 primarios)", () => {
    const t1 = new Date("2026-12-06T10:00:00Z");
    const t2 = new Date("2026-12-06T10:00:05Z");
    const rates = [
        { provider: "stp", service: "bank_validation", version: 1, active: true, unitCostMicros: 50000, effectiveAt: new Date("2026-01-01T00:00:00Z") },
        { provider: "verificamex", service: "bank_validation", version: 1, active: true, unitCostMicros: 80000, effectiveAt: new Date("2026-01-01T00:00:00Z") }
    ];
    const events = [{
        _id: "ev-bank-1",
        eventType: "bank_account_verification",
        referenceType: "account_verification",
        referenceId: "ver-1",
        providerAttemptId: "att-bank-1",
        createdDate: "2026-12-06",
        createdAt: t2,
        quantity: 1
    }];
    const attempts = [{
        id: "att-bank-1",
        date: "2026-12-06",
        inPeriod: true,
        fallbackUsed: true,
        orderAccepted: true,
        bankProvider: "verificamex",
        providerAttempts: [
            { id: "p-1", provider: "stp", status: "not_sent", notSentConfirmed: true, startedAt: t1 },
            { id: "p-2", provider: "verificamex", status: "accepted", trackingCode: "trk-vmx-1", startedAt: t2 }
        ]
    }];
    const eventLinks = [{ providerAttemptId: "att-bank-1" }];
    const report = buildProviderCostReport({ events, attempts, eventLinks, rates, sales: new Map([["ev-bank-1", 1.0]]), startDate: "2026-12-06", endDate: "2026-12-06" });

    assert.equal(report.totals.primarySteps, 1, "Debe contar exactamente 1 paso primario (STP)");
    assert.equal(report.totals.fallbackSteps, 1, "Debe contar exactamente 1 paso de respaldo (Verificamex)");
    assert.equal(report.totals.fallbackRows, 1);
    assert.equal(report.rows[0].steps[0].attemptRole, "primary");
    assert.equal(report.rows[0].steps[1].attemptRole, "fallback");
});

test("#34 y #40 — Paquete compuesto identity_verification_session: 1 venta, suma de costos técnicos y sin doble conteo de hijos package_step", () => {
    assert.ok(BILLING_EVENT_TYPES.includes("identity_verification_session"));
    assert.ok(BILLING_EVENT_LABELS.identity_verification_session);

    const t = new Date("2026-12-06T11:00:00Z");
    const rates = [
        { provider: "aws", service: "ine_ocr_front", version: 1, active: true, unitCostMicros: 1500, effectiveAt: new Date("2026-01-01T00:00:00Z") },
        { provider: "verificamex", service: "curp_renapo", version: 1, active: true, unitCostMicros: 50000, effectiveAt: new Date("2026-01-01T00:00:00Z") }
    ];
    const events = [{
        _id: "ev-pkg-1",
        eventType: "identity_verification_session",
        referenceType: "identity_verification_session",
        referenceId: "sess-pkg-1",
        createdDate: "2026-12-06",
        createdAt: t,
        quantity: 1,
        providerExecution: {
            providerMode: "composed_package",
            sessionReference: "identity_verification_session:sess-pkg-1",
            fallbackUsed: false,
            steps: [
                { provider: "aws", service: "ine_ocr_front", status: "accepted", quantity: 1, occurredAt: t, engine: "textract", attemptRole: "primary" },
                { provider: "verificamex", service: "curp_renapo", status: "accepted", quantity: 1, occurredAt: t, attemptRole: "primary" }
            ]
        }
    }];
    // Hijos técnicos de la sesión facturada (NO deben duplicarse) + hijo de otra sesión abandonada sin evento comercial (SÍ debe aparecer como intento técnico sin venta).
    const standaloneAttempts = [
        {
            operationId: "op-child-billed-1",
            serviceId: "ine_ocr_front",
            billingMode: "package_step",
            sessionReference: "identity_verification_session:sess-pkg-1",
            providerSteps: [{ provider: "aws", service: "ine_ocr_front", status: "accepted", quantity: 1, occurredAt: t }]
        },
        {
            operationId: "op-child-abandoned-2",
            serviceId: "ine_ocr_front",
            billingMode: "package_step",
            sessionReference: "identity_verification_session:sess-abandoned-2",
            providerSteps: [{ provider: "aws", service: "ine_ocr_front", status: "uncertain", quantity: 1, occurredAt: t }]
        }
    ];
    const sales = new Map([["ev-pkg-1", 1.5]]);
    const report = buildProviderCostReport({ events, standaloneAttempts, rates, sales, startDate: "2026-12-06", endDate: "2026-12-06" });

    assert.equal(report.rows.length, 2, "1 evento paquete facturado + 1 intento técnico de sesión abandonada (sin duplicar hijo del paquete facturado)");
    const pkgRow = report.rows.find(r => r.eventType === "identity_verification_session");
    assert.ok(pkgRow);
    assert.equal(pkgRow.saleUsd, 1.5);
    assert.equal(pkgRow.estimatedCostUsd, 0.0515);
    assert.equal(pkgRow.marginUsd, 1.4485);
    assert.equal(report.totals.reconciledEvents, 1);
    assert.equal(report.totals.unreconciledAttempts, 1);
});

test("#46 — Paquete con hijo fallido/incierto omitido del snapshot adjunta el hijo faltante y vuelve el margen no comparable (null, nunca margen inflado)", () => {
    const pkgSessionRef = "identity_verification_session:sess-pkg-46";
    const rates = [
        { provider: "aws", service: "ine_ocr_front", unitCostMicros: 1500, active: true, version: 1, effectiveAt: new Date("2026-01-01T00:00:00Z") },
        { provider: "verificamex", service: "curp_renapo", unitCostMicros: 50000, active: true, version: 1, effectiveAt: new Date("2026-01-01T00:00:00Z") }
    ];
    const events = [
        {
            _id: "ev-pkg-46",
            eventType: "identity_verification_session",
            referenceType: "identity_verification_session",
            referenceId: "sess-pkg-46",
            createdDate: "2026-04-12",
            createdAt: new Date("2026-04-12T10:00:00Z"),
            quantity: 1,
            verificationSource: "composed_identity_session",
            providerStatus: "FINISHED",
            providerExecution: {
                providerMode: "composed_package",
                sessionReference: pkgSessionRef,
                fallbackUsed: false,
                steps: [
                    { operationId: "op-ocr-46", provider: "aws", service: "ine_ocr_front", status: "accepted", quantity: 1, attemptRole: "primary", occurredAt: new Date("2026-04-12T10:00:00Z") }
                ]
            }
        }
    ];
    const standaloneAttempts = [
        {
            operationId: "op-ocr-46",
            serviceId: "ine_ocr_front",
            billingMode: "package_step",
            sessionReference: pkgSessionRef,
            providerSteps: [
                { provider: "aws", service: "ine_ocr_front", status: "accepted", quantity: 1, attemptRole: "primary", occurredAt: new Date("2026-04-12T10:00:00Z") }
            ]
        },
        {
            operationId: "op-curp-46-missing",
            serviceId: "curp_renapo",
            billingMode: "package_step",
            sessionReference: pkgSessionRef,
            providerSteps: [
                { provider: "verificamex", service: "curp_renapo", status: "uncertain", quantity: 1, attemptRole: "primary", occurredAt: new Date("2026-04-12T10:01:00Z") }
            ]
        }
    ];
    const sales = new Map([["ev-pkg-46", 2.0]]);
    const report = buildProviderCostReport({
        events, standaloneAttempts, rates, sales,
        startDate: "2026-04-12", endDate: "2026-04-12"
    });
    assert.equal(report.rows.length, 1, "Debe consolidar el hijo faltante dentro de la fila del paquete sin duplicar filas");
    const pkgRow = report.rows[0];
    assert.equal(pkgRow.steps.length, 2, "Debe tener 1 OCR aceptado (sin duplicar) + 1 CURP incierto adjuntado");
    assert.equal(pkgRow.steps.filter(s => s.service === "ine_ocr_front").length, 1);
    assert.equal(pkgRow.steps.filter(s => s.service === "curp_renapo").length, 1);
    assert.equal(pkgRow.knownCostUsd, 0.0015);
    assert.equal(pkgRow.estimatedCostUsd, null, "Costo estimado debe ser null por CURP incierto");
    assert.equal(pkgRow.marginUsd, null, "Margen NUNCA puede calcularse como $1.9985 cuando falta confirmar costo de CURP");
    assert.equal(report.totals.comparableEvents, 0);
    assert.equal(report.totals.unreconciledAttempts, 0);
});

test("#47 — Vínculo entre fechas de hijo de paquete (día 1) y evento paquete (día 2) sin conteo doble ni falso intento pendiente, y más de 30 operaciones", () => {
    const pkgSessionRef = "identity_verification_session:sess-cross-date";
    const rates = [
        { provider: "aws", service: "ine_ocr_front", unitCostMicros: 1500, active: true, version: 1, effectiveAt: new Date("2026-01-01T00:00:00Z") }
    ];
    // Consulta del día 1 (2026-04-09): existe hijo package_step, pero su evento paquete facturó el día 2 (presente en packageLinks).
    const day1Report = buildProviderCostReport({
        events: [],
        standaloneAttempts: [{
            operationId: "op-day1",
            serviceId: "ine_ocr_front",
            billingMode: "package_step",
            sessionReference: pkgSessionRef,
            providerSteps: [{ provider: "aws", service: "ine_ocr_front", status: "accepted", quantity: 1, occurredAt: new Date("2026-04-09T23:55:00Z") }]
        }],
        packageLinks: [{ referenceId: "sess-cross-date", providerExecution: { sessionReference: pkgSessionRef } }],
        rates,
        sales: new Map(),
        startDate: "2026-04-09",
        endDate: "2026-04-09"
    });
    assert.equal(day1Report.rows.length, 0, "En día 1 el hijo de paquete ya facturado en día 2 no debe aparecer como no conciliado");
    assert.equal(day1Report.totals.unreconciledAttempts, 0);

    // Consulta con 35 operaciones (> límite de página de 30): todos los totales reflejan las 35 filas.
    const manyEvents = Array.from({ length: 35 }, (_, i) => ({
        _id: `ev-many-${i + 1}`,
        eventType: "identity_ocr_front",
        referenceType: "standalone_identity_operation",
        referenceId: `op-many-${i + 1}`,
        createdDate: "2026-04-12",
        createdAt: new Date("2026-04-12T12:00:00Z"),
        quantity: 1,
        verificationSource: "aws",
        providerStatus: "FINISHED",
        providerExecution: {
            providerMode: "standalone",
            steps: [{ provider: "aws", service: "ine_ocr_front", status: "accepted", quantity: 1, occurredAt: new Date("2026-04-12T12:00:00Z") }]
        }
    }));
    const manyReport = buildProviderCostReport({
        events: manyEvents, rates, sales: new Map(manyEvents.map(e => [e._id, 0.1])),
        startDate: "2026-04-12", endDate: "2026-04-12"
    });
    assert.equal(manyReport.rows.length, 35);
    assert.equal(manyReport.totals.rows, 35);
    assert.equal(manyReport.totals.comparableEvents, 35);
});
