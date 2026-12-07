/** Pruebas de separación estricta de costos Textract (por página) vs Bedrock (por modelo y tokens, incluido rescate). */
import test from "node:test";
import assert from "node:assert/strict";
import {
    buildProviderCostReport,
    PROVIDER_COST_SERVICES,
    BEDROCK_MODEL_RATE_SERVICES,
    toCostMicros
} from "../src/services/billingProviderCosts.service.js";

const effectiveAt = new Date("2026-12-01T00:00:00.000Z");
const occurredAt = new Date("2026-12-06T15:00:00.000Z");

const rateRow = (provider, service, usd, version = 1, active = true) => ({
    provider,
    service,
    version,
    unitCostMicros: toCostMicros(usd),
    active,
    effectiveAt
});

test("1. Bedrock se tarifa por modelo y tokens (entrada/salida) y nunca usa la tarifa por página de Textract", () => {
    const rates = [
        rateRow("aws", "ine_ocr_front", 0.0015),
        rateRow("aws", "bedrock_nova_pro_input_1k", 0.0008),
        rateRow("aws", "bedrock_nova_pro_output_1k", 0.0032),
        rateRow("aws", "bedrock_claude_haiku_45_input_1k", 0.001),
        rateRow("aws", "bedrock_claude_haiku_45_output_1k", 0.005)
    ];

    const events = [
        {
            _id: "ev-textract",
            eventType: "identity_ocr_front",
            referenceType: "standalone_identity_operation",
            referenceId: "op-textract",
            createdDate: "2026-12-06",
            verificationSource: "aws",
            providerExecution: {
                providerMode: "standalone",
                fallbackUsed: false,
                steps: [{
                    provider: "aws",
                    service: "ine_ocr_front",
                    engine: "textract",
                    attemptRole: "primary",
                    status: "accepted",
                    quantity: 1,
                    occurredAt
                }]
            }
        },
        {
            _id: "ev-nova",
            eventType: "identity_ocr_front",
            referenceType: "standalone_identity_operation",
            referenceId: "op-nova",
            createdDate: "2026-12-06",
            verificationSource: "aws",
            providerExecution: {
                providerMode: "standalone",
                fallbackUsed: false,
                steps: [{
                    provider: "aws",
                    service: "ine_ocr_front",
                    engine: "bedrock",
                    modelId: "us.amazon.nova-pro-v1:0",
                    attemptRole: "primary",
                    status: "accepted",
                    quantity: 1,
                    occurredAt,
                    usage: { inputTokens: 1500, outputTokens: 250, totalTokens: 1750 }
                }]
            }
        },
        {
            _id: "ev-haiku",
            eventType: "identity_ocr_back",
            referenceType: "standalone_identity_operation",
            referenceId: "op-haiku",
            createdDate: "2026-12-06",
            verificationSource: "aws",
            providerExecution: {
                providerMode: "standalone",
                fallbackUsed: false,
                steps: [{
                    provider: "aws",
                    service: "ine_ocr_back",
                    engine: "bedrock",
                    modelId: "us.anthropic.claude-haiku-4-5-20251001-v1:0",
                    attemptRole: "primary",
                    status: "accepted",
                    quantity: 1,
                    occurredAt,
                    usage: { inputTokens: 1000, outputTokens: 200, totalTokens: 1200 }
                }]
            }
        }
    ];

    const sales = new Map([["ev-textract", 0.25], ["ev-nova", 0.25], ["ev-haiku", 0.25]]);
    const report = buildProviderCostReport({
        events, attempts: [], eventLinks: [], identityLinks: [], rates, sales,
        startDate: "2026-12-01", endDate: "2026-12-31"
    });

    const textractRow = report.rows.find(r => r.id === "ev-textract");
    const novaRow = report.rows.find(r => r.id === "ev-nova");
    const haikuRow = report.rows.find(r => r.id === "ev-haiku");

    // Textract = 0.001500 USD (1 página)
    assert.equal(textractRow.estimatedCostUsd, 0.0015);
    // Nova Pro = (1500 * 0.0008 + 250 * 0.0032) / 1000 = 0.0012 + 0.0008 = 0.002000 USD
    assert.equal(novaRow.estimatedCostUsd, 0.002);
    assert.equal(novaRow.steps[0].billingUnit, "tokens");
    // Haiku 4.5 = (1000 * 0.001 + 200 * 0.005) / 1000 = 0.001 + 0.001 = 0.002000 USD
    assert.equal(haikuRow.estimatedCostUsd, 0.002);
    assert.equal(haikuRow.steps[0].billingUnit, "tokens");

    // Los grupos separan Textract de cada modelo Bedrock con sus tokens acumulados.
    assert.equal(report.groups.length, 3);
    const novaGroup = report.groups.find(g => g.engine === "bedrock" && g.modelId === "us.amazon.nova-pro-v1:0");
    assert.equal(novaGroup.inputTokens, 1500);
    assert.equal(novaGroup.outputTokens, 250);
    assert.equal(novaGroup.estimatedCostUsd, 0.002);
    assert.equal(report.totals.estimatedCostUsd, 0.0055);
    assert.equal(report.totals.comparableSaleUsd, 0.75);
    assert.equal(report.totals.comparableMarginUsd, 0.7445);
});

test("2. Rescate textract_bedrock_fallback suma Textract + Bedrock sin duplicar evento comercial y conserva fallbackAttempts", () => {
    const rates = [
        rateRow("aws", "ine_ocr_front", 0.0015),
        rateRow("aws", "bedrock_nova_pro_input_1k", 0.0008),
        rateRow("aws", "bedrock_nova_pro_output_1k", 0.0032)
    ];
    const events = [{
        _id: "ev-rescue",
        eventType: "identity_ocr_front",
        referenceType: "standalone_identity_operation",
        referenceId: "op-rescue",
        createdDate: "2026-12-06",
        verificationSource: "aws",
        providerExecution: {
            providerMode: "standalone",
            fallbackUsed: true,
            steps: [
                {
                    provider: "aws", service: "ine_ocr_front", engine: "textract",
                    attemptRole: "primary", status: "accepted", quantity: 1, occurredAt
                },
                {
                    provider: "aws", service: "ine_ocr_front", engine: "bedrock",
                    modelId: "us.amazon.nova-pro-v1:0", attemptRole: "fallback",
                    status: "accepted", quantity: 1, occurredAt,
                    usage: { inputTokens: 1000, outputTokens: 100, totalTokens: 1100 }
                }
            ]
        }
    }];
    const sales = new Map([["ev-rescue", 0.30]]);
    const report = buildProviderCostReport({
        events, attempts: [], eventLinks: [], identityLinks: [], rates, sales,
        startDate: "2026-12-01", endDate: "2026-12-31"
    });

    assert.equal(report.rows.length, 1);
    const row = report.rows[0];
    // Textract 0.0015 + Bedrock rescue (0.0008 + 0.00032 = 0.00112) = 0.00262 USD
    assert.equal(row.estimatedCostUsd, 0.00262);
    assert.equal(row.saleUsd, 0.3);
    assert.equal(row.marginUsd, 0.29738);
    assert.equal(report.groups.length, 2);
    const rescueGroup = report.groups.find(g => g.engine === "bedrock");
    assert.equal(rescueGroup.fallbackAttempts, 1);
    assert.equal(rescueGroup.estimatedCostUsd, 0.00112);
});

test("3. Sin tarifa Bedrock, sin tokens o con modelo desconocido jamás cae en tarifa Textract ni inventa costo cero", () => {
    // Sólo existe tarifa de Textract, NO existen tarifas de Bedrock.
    const onlyTextractRates = [rateRow("aws", "ine_ocr_front", 0.0015)];
    const fullRates = [
        rateRow("aws", "ine_ocr_front", 0.0015),
        rateRow("aws", "bedrock_nova_pro_input_1k", 0.0008),
        rateRow("aws", "bedrock_nova_pro_output_1k", 0.0032)
    ];

    // Caso A: Falta tarifa Bedrock aunque exista tarifa Textract.
    const missingRateReport = buildProviderCostReport({
        events: [{
            _id: "ev-no-rate",
            eventType: "identity_ocr_front",
            referenceType: "standalone_identity_operation",
            referenceId: "op-no-rate",
            createdDate: "2026-12-06",
            providerExecution: {
                steps: [{
                    provider: "aws", service: "ine_ocr_front", engine: "bedrock",
                    modelId: "us.amazon.nova-pro-v1:0", status: "accepted", quantity: 1, occurredAt,
                    usage: { inputTokens: 500, outputTokens: 100, totalTokens: 600 }
                }]
            }
        }],
        attempts: [], eventLinks: [], identityLinks: [], rates: onlyTextractRates, sales: new Map([["ev-no-rate", 0.25]]),
        startDate: "2026-12-01", endDate: "2026-12-31"
    });
    assert.equal(missingRateReport.rows[0].estimatedCostUsd, null);
    assert.equal(missingRateReport.rows[0].steps[0].issue, "RATE_NOT_AVAILABLE");
    assert.equal(missingRateReport.totals.partialRows, 1);
    assert.equal(missingRateReport.totals.comparableEvents, 0);

    // Caso B: Falta uso de tokens en ejecución Bedrock.
    const missingUsageReport = buildProviderCostReport({
        events: [{
            _id: "ev-no-usage",
            eventType: "identity_ocr_front",
            referenceType: "standalone_identity_operation",
            referenceId: "op-no-usage",
            createdDate: "2026-12-06",
            providerExecution: {
                steps: [{
                    provider: "aws", service: "ine_ocr_front", engine: "bedrock",
                    modelId: "us.amazon.nova-pro-v1:0", status: "accepted", quantity: 1, occurredAt
                }]
            }
        }],
        attempts: [], eventLinks: [], identityLinks: [], rates: fullRates, sales: new Map([["ev-no-usage", 0.25]]),
        startDate: "2026-12-01", endDate: "2026-12-31"
    });
    assert.equal(missingUsageReport.rows[0].estimatedCostUsd, null);
    assert.equal(missingUsageReport.rows[0].steps[0].issue, "USAGE_NOT_AVAILABLE");

    // Caso C: Modelo Bedrock desconocido.
    const unknownModelReport = buildProviderCostReport({
        events: [{
            _id: "ev-unknown-model",
            eventType: "identity_ocr_front",
            referenceType: "standalone_identity_operation",
            referenceId: "op-unknown-model",
            createdDate: "2026-12-06",
            providerExecution: {
                steps: [{
                    provider: "aws", service: "ine_ocr_front", engine: "bedrock",
                    modelId: "custom.unknown-model-v9:0", status: "accepted", quantity: 1, occurredAt,
                    usage: { inputTokens: 500, outputTokens: 100, totalTokens: 600 }
                }]
            }
        }],
        attempts: [], eventLinks: [], identityLinks: [], rates: fullRates, sales: new Map(),
        startDate: "2026-12-01", endDate: "2026-12-31"
    });
    assert.equal(unknownModelReport.rows[0].estimatedCostUsd, null);
    assert.equal(unknownModelReport.rows[0].steps[0].issue, "RATE_NOT_AVAILABLE");

    assert.ok(PROVIDER_COST_SERVICES.some(s => s.service === "bedrock_nova_pro_input_1k"));
    assert.ok(PROVIDER_COST_SERVICES.some(s => s.service === "bedrock_claude_haiku_45_output_1k"));
    assert.ok(BEDROCK_MODEL_RATE_SERVICES["us.amazon.nova-pro-v1:0"]);
});

test("4. Filtros por proveedor, motor OCR (textract/bedrock), servicio y estado mantienen totales, tendencias y conciliación coherentes", () => {
    const events = [
        {
            _id: "ev-t1",
            eventType: "identity_ocr_front",
            referenceId: "op-t1",
            referenceType: "standalone_identity_operation",
            createdDate: "2026-12-05",
            providerExecution: {
                providerMode: "standalone",
                fallbackUsed: false,
                steps: [{ provider: "aws", service: "ine_ocr_front", status: "accepted", quantity: 1, occurredAt, engine: "textract", attemptRole: "primary" }]
            }
        },
        {
            _id: "ev-b1",
            eventType: "identity_ocr_front",
            referenceId: "op-b1",
            referenceType: "standalone_identity_operation",
            createdDate: "2026-12-06",
            providerExecution: {
                providerMode: "standalone",
                fallbackUsed: true,
                steps: [
                    { provider: "aws", service: "ine_ocr_front", status: "accepted", quantity: 1, occurredAt, engine: "bedrock", modelId: "us.amazon.nova-pro-v1:0", attemptRole: "fallback", usage: { inputTokens: 2000, outputTokens: 500 } }
                ]
            }
        }
    ];
    const rates = [
        rateRow("aws", "ine_ocr_front", 0.0015),
        rateRow("aws", "bedrock_nova_pro_input_1k", 0.0008),
        rateRow("aws", "bedrock_nova_pro_output_1k", 0.0032)
    ];

    const full = buildProviderCostReport({ events, attempts: [], eventLinks: [], identityLinks: [], rates, sales: new Map([["ev-t1", 0.5], ["ev-b1", 0.5]]), startDate: "2026-12-01", endDate: "2026-12-31" });
    assert.equal(full.totals.rows, 2);
    assert.equal(full.totals.textractSteps, 1);
    assert.equal(full.totals.bedrockSteps, 1);
    assert.equal(full.totals.primarySteps, 1);
    assert.equal(full.totals.fallbackSteps, 1);
    assert.equal(full.totals.fallbackRows, 1);
    assert.equal(full.dailyTrends.length, 2);

    const onlyBedrock = buildProviderCostReport({ events, attempts: [], eventLinks: [], identityLinks: [], rates, sales: new Map(), startDate: "2026-12-01", endDate: "2026-12-31", filters: { provider: "aws", engine: "bedrock" } });
    assert.equal(onlyBedrock.totals.rows, 1);
    assert.equal(onlyBedrock.totals.bedrockSteps, 1);
    assert.equal(onlyBedrock.totals.textractSteps, 0);
    assert.equal(onlyBedrock.totals.knownCostUsd, 0.0032);

    const onlyTextract = buildProviderCostReport({ events, attempts: [], eventLinks: [], identityLinks: [], rates, sales: new Map(), startDate: "2026-12-01", endDate: "2026-12-31", filters: { provider: "aws", engine: "textract" } });
    assert.equal(onlyTextract.totals.rows, 1);
    assert.equal(onlyTextract.totals.textractSteps, 1);
    assert.equal(onlyTextract.totals.bedrockSteps, 0);
    assert.equal(onlyTextract.totals.knownCostUsd, 0.0015);

    assert.throws(
        () => buildProviderCostReport({ events, attempts: [], eventLinks: [], identityLinks: [], rates, sales: new Map(), filters: { engine: "invalid_engine" } }),
        err => err.code === "INVALID_PROVIDER_COST_FILTER"
    );
});

test("5. Coherencia rescate sin forzar fallbackUsed, intentos PLD sin evento con Bedrock/rescate y nota de motor variable en referencias", async () => {
    const { buildProviderReferenceFlows } = await import("../src/services/billingProviderCosts.service.js");
    const rates = [
        rateRow("aws", "ine_ocr_front", 0.0015),
        rateRow("aws", "bedrock_nova_pro_input_1k", 0.0008),
        rateRow("aws", "bedrock_nova_pro_output_1k", 0.0032),
        rateRow("verificamex", "ine_nominal", 0.13)
    ];
    // Evento con rescate en pasos PERO fallbackUsed: false en el documento crudo -> reporte debe derivar fallbackUsed: true coherentemente!
    const events = [{
        _id: "ev-rescue-derived",
        eventType: "pld_identity_verification_aws",
        referenceId: "pld-sess-1",
        referenceType: "pld_identity_session",
        createdDate: "2026-12-06",
        providerExecution: {
            providerMode: "aws_verificamex_hybrid",
            fallbackUsed: false,
            steps: [
                { provider: "aws", service: "ine_ocr_front", engine: "textract", attemptRole: "primary", status: "accepted", quantity: 1, occurredAt },
                { provider: "aws", service: "ine_ocr_front", engine: "bedrock", modelId: "us.amazon.nova-pro-v1:0", attemptRole: "rescue", status: "accepted", quantity: 1, occurredAt, usage: { inputTokens: 1000, outputTokens: 200 } },
                { provider: "verificamex", service: "ine_nominal", attemptRole: "complement", status: "accepted", quantity: 1, occurredAt }
            ]
        }
    }];
    // Intento PLD sin evento comercial que incluye rescate Bedrock -> se conserva engine/model/usage/role.
    const identityAttempts = [{
        sessionId: "pld-unreconciled-1",
        fallbackUsed: false,
        providerSteps: [
            { step: "ine_ocr_front", provider: "aws", status: "ok", at: occurredAt, engine: "textract", attemptRole: "primary" },
            { step: "ine_ocr_front", provider: "aws", status: "uncertain", at: occurredAt, engine: "bedrock", modelId: "us.amazon.nova-pro-v1:0", attemptRole: "rescue", usage: { inputTokens: 500, outputTokens: 100 } }
        ]
    }];

    const report = buildProviderCostReport({
        events, attempts: [], identityAttempts, eventLinks: [], identityLinks: [], rates,
        sales: new Map([["ev-rescue-derived", 2.0]]), startDate: "2026-12-01", endDate: "2026-12-31"
    });
    const evRow = report.rows.find(r => r.id === "ev-rescue-derived");
    const attRow = report.rows.find(r => r.id === "identity-attempt:pld-unreconciled-1");
    assert.equal(evRow.fallbackUsed, true);
    assert.equal(attRow.fallbackUsed, true);
    assert.equal(report.totals.primarySteps, 2);
    assert.equal(report.totals.complementSteps, 1);
    assert.equal(report.totals.fallbackSteps, 2);
    assert.equal(report.totals.fallbackRows, 2);
    assert.ok(attRow.steps.some(s => s.engine === "bedrock" && s.modelId === "us.amazon.nova-pro-v1:0"));

    // Referencias de flujos con AWS OCR advierten motor variable (no aparentan costo fijo si se usa Bedrock).
    const flows = buildProviderReferenceFlows(new Map());
    const hybridFlow = flows.find(f => f.id === "pld_identity_verification_aws:hybrid");
    assert.equal(hybridFlow.ocrEngineReference, "textract_only");
    assert.match(hybridFlow.variableEngineNote, /Textract.*Bedrock/i);
});

test("Nova Pro regional directo y multirregión usan las mismas dos tarifas conservando el modelId observado", () => {
    const ids = ["amazon.nova-pro-v1:0", "us.amazon.nova-pro-v1:0"];
    assert.strictEqual(BEDROCK_MODEL_RATE_SERVICES[ids[0]], BEDROCK_MODEL_RATE_SERVICES[ids[1]]);
    assert.equal(PROVIDER_COST_SERVICES.filter(row =>
        ["bedrock_nova_pro_input_1k", "bedrock_nova_pro_output_1k"].includes(row.service)).length, 2);
    const rates = [
        rateRow("aws", "bedrock_nova_pro_input_1k", 0.0008),
        rateRow("aws", "bedrock_nova_pro_output_1k", 0.0032)
    ];
    const events = ids.map((modelId, index) => ({
        _id: "nova-alias-" + index,
        eventType: "identity_ocr_front",
        referenceType: "standalone_identity_operation",
        referenceId: "op-nova-alias-" + index,
        createdDate: "2026-12-06",
        verificationSource: "aws",
        providerExecution: {
            providerMode: "standalone",
            fallbackUsed: false,
            steps: [{
                provider: "aws", service: "ine_ocr_front", engine: "bedrock",
                modelId, attemptRole: "primary", status: "accepted", quantity: 1,
                occurredAt, usage: { inputTokens: 1000, outputTokens: 250, totalTokens: 1250 }
            }]
        }
    }));
    const report = buildProviderCostReport({
        events, attempts: [], eventLinks: [], identityLinks: [], rates, sales: new Map(),
        startDate: "2026-12-01", endDate: "2026-12-31"
    });
    assert.equal(report.totals.knownCostUsd, 0.0032);
    assert.equal(report.rows.length, 2);
    for (const modelId of ids) {
        const row = report.rows.find(item => item.steps.some(step => step.modelId === modelId));
        assert.equal(row.estimatedCostUsd, 0.0016);
        assert.equal(row.steps[0].modelId, modelId);
        assert.equal(report.groups.filter(group => group.modelId === modelId).length, 1);
    }
});
