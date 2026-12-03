import test from "node:test";
import assert from "node:assert/strict";
import ProviderCostRate from "../src/models/ProviderCostRate.js";
import MerchantCompany from "../src/models/MerchantCompany.js";
import BillingRate from "../src/models/BillingRate.js";
import ProviderBillingAttempt from "../src/models/source/ProviderBillingAttempt.js";
import BillingEvent from "../src/models/source/BillingEvent.js";
import { adminModels } from "../src/models/index.js";
import { getProviderCosts, saveProviderCostRate } from "../src/controllers/providerCosts.controller.js";
import { readProviderCosts, saveProviderCost, summarizeProviderCosts, toCostMicros, validateCostRate } from "../src/services/providerCosts.service.js";

const period = { startDate: "2026-12-01", endDate: "2026-12-02" };
const date = new Date("2026-12-01T16:00:00Z");
const after = new Date("2026-12-02T16:00:00Z");
const costRate = (provider, service, version, unitCostMicros, effectiveAt) => ({
    provider, service, version, unitCostMicros, effectiveAt, currency: "USD"
});
const rowFor = (result, provider, service) => result.rows.find(row => row.provider === provider && row.service === service);
const technical = (id, provider, status, startedAt = date) => ({ id, provider, status, startedAt });
const actor = { id: "admin-id", username: "admin", role: "admin" };
const input = { clientId: "1", provider: "stp", service: "bank_validation", unitCostUsd: 0.000001, expectedVersion: 0 };
const response = () => ({ status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });

test("Costo explícito cero y seis decimales; rechaza decimales excedidos y candidatos", () => {
    assert.equal(toCostMicros(0), 0);
    assert.equal(toCostMicros(0.000001), 1);
    assert.equal(toCostMicros(1.234567), 1234567);
    for (const value of [null, "0", -1, Infinity, NaN, 0.0000001, 1000001]) assert.throws(() => toCostMicros(value), { code: "INVALID_PROVIDER_COST" });
    assert.throws(() => validateCostRate({ ...input, provider: "aws" }), { code: "INVALID_PROVIDER_COST_SERVICE" });
    assert.throws(() => validateCostRate({ ...input, service: "identity_pld" }), { code: "INVALID_PROVIDER_COST_SERVICE" });
    assert.throws(() => validateCostRate({ ...input, expectedVersion: undefined }), { code: "PROVIDER_COST_VERSION_REQUIRED" });
    assert.ok(adminModels.includes(ProviderCostRate));
    assert.ok(ProviderCostRate.schema.indexes().some(([fields, options]) => options.unique && fields.clientId && fields.environment && fields.version));
});

test("Intentos técnicos con respaldo se cuentan una vez y se aplican solo tarifas vigentes", () => {
    const duplicate = technical("accepted1", "verificamex", "accepted");
    const result = summarizeProviderCosts({
        ...period,
        attempts: [
            { date: period.startDate, providerAttempts: [technical("a", "stp", "not_sent"), duplicate, duplicate] },
            { date: period.startDate, providerAttempts: [technical("b", "stp", "uncertain"), technical("c", "stp", "failed")] },
            { date: period.startDate, providerAttempts: [technical("d", "stp", "accepted")] },
            { date: period.endDate, providerAttempts: [technical("e", "stp", "accepted", after)] },
            { date: period.endDate, providerAttempts: [technical("f", "verificamex", "accepted", after)] },
            { date: period.startDate, providerAttempts: [technical("outside", "stp", "accepted", new Date("2026-11-30T15:00:00Z"))] },
            { date: period.startDate, bankProvider: "stp", orderAccepted: true }
        ],
        rates: [
            costRate("stp", "bank_validation", 1, 0, new Date("2026-12-02T10:00:00Z")),
            costRate("verificamex", "bank_validation", 1, 200001, new Date("2026-12-01T08:00:00Z")),
            costRate("verificamex", "bank_validation", 2, 500002, new Date("2026-12-02T10:00:00Z"))
        ]
    });
    const stp = rowFor(result, "stp", "bank_validation");
    assert.equal(stp.accepted, 2);
    assert.equal(stp.notSent, 1);
    assert.equal(stp.failed, 1);
    assert.equal(stp.uncertain, 1);
    assert.equal(stp.priced, 1);
    assert.equal(stp.unpriced, 1);
    assert.equal(stp.estimatedCostUsd, 0);
    assert.equal(stp.estimatedMarginUsd, null);
    const verificamex = rowFor(result, "verificamex", "bank_validation");
    assert.equal(verificamex.accepted, 2);
    assert.equal(verificamex.estimatedCostUsd, 0.700003);
    assert.deepEqual(verificamex.rateVersionsUsed, [1, 2]);
    assert.equal(verificamex.rate.version, 2);
    assert.equal(rowFor(result, "unknown", "bank_validation").unattributed, 1);
});

test("Conflictos de atribución y fechas ausentes no suponen costos", () => {
    const result = summarizeProviderCosts({
        ...period,
        attempts: [{ date: period.startDate, providerAttempts: [
            technical("same", "stp", "accepted"), technical("same", "verificamex", "accepted"),
            technical("missing", "stp", "accepted", null)
        ] }],
        rates: [costRate("stp", "bank_validation", 1, 1234, new Date("2026-11-01T08:00:00Z"))]
    });
    assert.equal(rowFor(result, "unknown", "bank_validation").unattributed, 2);
    assert.equal(rowFor(result, "stp", "bank_validation").accepted, 0);
    assert.equal(rowFor(result, "stp", "bank_validation").estimatedCostUsd, null);
});

test("Solo evidencia explícita PLD y SAT entra en costos; margen estimado únicamente comparable", () => {
    const source = { createdDate: period.startDate, createdAt: date, quantity: 1, status: "billable" };
    const sale = { currency: "USD", unitPrice: 2, active: true, updatedAt: new Date("2026-11-25T10:00:00Z") };
    const result = summarizeProviderCosts({
        ...period,
        events: [
            { ...source, eventType: "pld_identity_verification", verificationSource: "verificamex_v3", providerStatus: "FINISHED" },
            { ...source, eventType: "fiscal_rfc_validation", verificationSource: "verificamex_sat", providerHttpStatus: 200, providerStatus: "INVALID" },
            { ...source, eventType: "fiscal_rfc_validation", verificationSource: "other", providerHttpStatus: 200, providerStatus: "INVALID" }
        ],
        rates: [
            costRate("verificamex", "identity_pld", 1, 750001, new Date("2026-11-25T10:00:00Z")),
            costRate("verificamex", "fiscal_rfc_validation", 1, 100000, new Date("2026-11-25T10:00:00Z"))
        ],
        saleRates: [
            { ...sale, eventType: "pld_identity_verification" },
            { ...sale, eventType: "fiscal_rfc_validation" }
        ]
    });
    const identity = rowFor(result, "verificamex", "identity_pld");
    assert.equal(identity.accepted, 1);
    assert.equal(identity.estimatedCostUsd, 0.750001);
    assert.equal(identity.estimatedSaleUsd, 2);
    assert.equal(identity.estimatedMarginUsd, 1.249999);
    const fiscal = rowFor(result, "verificamex", "fiscal_rfc_validation");
    assert.equal(fiscal.accepted, 1);
    assert.equal(fiscal.estimatedCostUsd, 0.1);
    assert.equal(fiscal.unattributed, 1);
    assert.equal(fiscal.estimatedMarginUsd, null);
});

test("Venta posterior o cerrada nunca inventa margen histórico", () => {
    const summary = summarizeProviderCosts({
        ...period,
        events: [
            { createdDate: period.startDate, createdAt: date, quantity: 1, status: "billable",
                eventType: "pld_identity_verification", verificationSource: "verificamex_v3", providerStatus: "FAILED", commercialClosingId: "closed" },
            { createdDate: period.startDate, createdAt: date, quantity: 1, status: "billable",
                eventType: "fiscal_rfc_validation", verificationSource: "verificamex_sat", providerHttpStatus: 200, providerStatus: "VALID" }
        ],
        rates: [
            costRate("verificamex", "identity_pld", 1, 100000, new Date("2026-11-25T10:00:00Z")),
            costRate("verificamex", "fiscal_rfc_validation", 1, 100000, new Date("2026-11-25T10:00:00Z"))
        ],
        saleRates: [
            { eventType: "pld_identity_verification", currency: "USD", unitPrice: 2, active: true, updatedAt: new Date("2026-11-25T10:00:00Z") },
            { eventType: "fiscal_rfc_validation", currency: "USD", unitPrice: 2, active: true, updatedAt: after }
        ]
    });
    assert.equal(rowFor(summary, "verificamex", "identity_pld").estimatedMarginUsd, null);
    assert.equal(rowFor(summary, "verificamex", "fiscal_rfc_validation").estimatedMarginUsd, null);
});

test("Versionado append-only, entorno del servidor y actor autenticado", async t => {
    const calls = [];
    let prior = null;
    t.mock.method(MerchantCompany, "exists", async filter => filter.clientId === "1");
    t.mock.method(ProviderCostRate, "findOne", filter => ({ sort: () => ({ lean: async () => { calls.push(filter); return prior; } }) }));
    t.mock.method(ProviderCostRate, "create", async item => { prior = item; return item; });
    const result = await saveProviderCost({ ...input, environment: "unexpected", updatedBy: "spoof", effectiveAt: "1900-01-01" }, actor);
    assert.equal(result.version, 1);
    assert.equal(result.unitCostUsd, 0.000001);
    assert.equal(prior.clientId, "1");
    assert.equal(prior.environment, process.env.NODE_ENV === "production" ? "production" : "development");
    assert.equal(prior.updatedBy.username, actor.username);
    assert.ok(prior.effectiveAt instanceof Date);
    assert.equal(calls[0].environment, prior.environment);
    await assert.rejects(saveProviderCost(input, actor), { code: "PROVIDER_COST_VERSION_CONFLICT" });
    const second = await saveProviderCost({ ...input, expectedVersion: 1, unitCostUsd: 0 }, actor);
    assert.equal(second.version, 2);
    assert.equal(second.unitCostUsd, 0);
    await assert.rejects(saveProviderCost({ ...input, clientId: "2" }, actor), { code: "COMPANY_NOT_FOUND" });
    await assert.rejects(saveProviderCost(input, { ...actor, role: "auditor" }), { code: "ROLE_FORBIDDEN" });
});

test("Consulta por cliente y entorno, proyecciones sin PII y sin alterar la facturación", async t => {
    t.mock.method(MerchantCompany, "exists", async filter => filter.clientId === "1");
    const pipelines = [];
    t.mock.method(ProviderBillingAttempt, "aggregate", async p => { pipelines.push(p); return []; });
    t.mock.method(BillingEvent, "aggregate", async p => { pipelines.push(p); return []; });
    let costQuery, salesQuery;
    t.mock.method(ProviderCostRate, "find", f => ({ select: () => ({ lean: async () => { costQuery = f; return []; } }) }));
    t.mock.method(BillingRate, "find", f => ({ select: () => ({ lean: async () => { salesQuery = f; return []; } }) }));
    const result = await readProviderCosts({ clientId: "1", ...period });
    assert.equal(result.clientId, "1");
    assert.equal(costQuery.clientId, "1");
    assert.equal(costQuery.environment, process.env.NODE_ENV === "production" ? "production" : "development");
    assert.deepEqual(salesQuery, { clientId: "1" });
    for (const pipeline of pipelines) {
        assert.equal(pipeline[0].$match.clientId, "1");
        const projection = pipeline[1].$project;
        assert.equal(projection.clabe, undefined);
        assert.equal(projection.websiteUsernameId, undefined);
        assert.equal(projection.expectedBeneficiaryName, undefined);
        assert.equal(projection["providerAttempts.message"], undefined);
    }
    assert.equal(result.rows.length, 4);
    assert.equal(result.rows[0].estimatedCostUsd, null);
    await assert.rejects(readProviderCosts({ clientId: "2", ...period }), { code: "COMPANY_NOT_FOUND" });
});

test("Controladores limitan lectura interna y actualización exclusiva de admin", async () => {
    const blocked = response();
    await getProviderCosts({ user: { role: "systems" }, query: {}, requestId: "fixture" }, blocked);
    assert.equal(blocked.statusCode, 403);
    const write = response();
    await saveProviderCostRate({ user: { role: "auditor" }, body: input, requestId: "fixture" }, write);
    assert.equal(write.statusCode, 403);
    const badDates = response();
    await getProviderCosts({ user: actor, query: { clientId: "1" }, requestId: "fixture" }, badDates);
    assert.equal(badDates.statusCode, 400);
});

test("Matriz de márgenes y vigencia: costo cero, margen cero, margen negativo, período vacío y ventas no comparables", () => {
    const t0 = new Date("2026-12-01T08:00:00Z");
    const t1 = new Date("2026-12-01T12:00:00Z");
    const t2 = new Date("2026-12-02T12:00:00Z");
    const saleBase = { currency: "USD", active: true, updatedAt: new Date("2026-11-20T00:00:00Z") };

    // 1. Período sin actividad
    const empty = summarizeProviderCosts({ ...period, attempts: [], events: [], rates: [], saleRates: [] });
    for (const row of empty.rows) {
        assert.equal(row.accepted, 0);
        assert.equal(row.estimatedCostUsd, null);
        assert.equal(row.estimatedMarginUsd, null);
    }

    // 2. Costo cero explícito vs venta positiva -> margen = venta completa; costo > venta -> margen negativo
    const mixed = summarizeProviderCosts({
        ...period,
        events: [
            { createdDate: "2026-12-01", createdAt: t1, quantity: 2, status: "billable", eventType: "pld_identity_verification", verificationSource: "verificamex_v3", providerStatus: "FINISHED" },
            { createdDate: "2026-12-02", createdAt: t2, quantity: 1, status: "billable", eventType: "fiscal_rfc_validation", verificationSource: "verificamex_sat", providerHttpStatus: 200, providerStatus: "VALID" }
        ],
        rates: [
            costRate("verificamex", "identity_pld", 1, 0, t0),
            costRate("verificamex", "fiscal_rfc_validation", 1, 2500000, t0)
        ],
        saleRates: [
            { ...saleBase, eventType: "pld_identity_verification", unitPrice: 1.5 },
            { ...saleBase, eventType: "fiscal_rfc_validation", unitPrice: 1.0 }
        ]
    });
    const pld = rowFor(mixed, "verificamex", "identity_pld");
    assert.equal(pld.estimatedCostUsd, 0);
    assert.equal(pld.estimatedSaleUsd, 3);
    assert.equal(pld.estimatedMarginUsd, 3);
    const sat = rowFor(mixed, "verificamex", "fiscal_rfc_validation");
    assert.equal(sat.estimatedCostUsd, 2.5);
    assert.equal(sat.estimatedSaleUsd, 1);
    assert.equal(sat.estimatedMarginUsd, -1.5);

    // 3. Margen exactamente cero (costo === venta) devuelve 0, no null; tarifa no retroactiva excluye evento previo
    const exactZero = summarizeProviderCosts({
        ...period,
        events: [
            { createdDate: "2026-12-01", createdAt: t1, quantity: 1, status: "billable", eventType: "fiscal_rfc_validation", verificationSource: "verificamex_sat", providerHttpStatus: 200, providerStatus: "VALID" }
        ],
        rates: [costRate("verificamex", "fiscal_rfc_validation", 1, 1000000, t0)],
        saleRates: [{ ...saleBase, eventType: "fiscal_rfc_validation", unitPrice: 1.0 }]
    });
    assert.equal(rowFor(exactZero, "verificamex", "fiscal_rfc_validation").estimatedMarginUsd, 0);

    // 4. Tarifa de venta inactiva o evento con billedDate bloquea el margen
    const nonComparable = summarizeProviderCosts({
        ...period,
        events: [
            { createdDate: "2026-12-01", createdAt: t1, quantity: 1, status: "billable", billedDate: "2026-12-02", eventType: "pld_identity_verification", verificationSource: "verificamex_v3", providerStatus: "FINISHED" },
            { createdDate: "2026-12-01", createdAt: t1, quantity: 1, status: "billable", eventType: "fiscal_rfc_validation", verificationSource: "verificamex_sat", providerHttpStatus: 200, providerStatus: "VALID" }
        ],
        rates: [
            costRate("verificamex", "identity_pld", 1, 500000, t0),
            costRate("verificamex", "fiscal_rfc_validation", 1, 500000, t0)
        ],
        saleRates: [
            { ...saleBase, eventType: "pld_identity_verification", unitPrice: 2.0 },
            { ...saleBase, eventType: "fiscal_rfc_validation", unitPrice: 2.0, active: false }
        ]
    });
    assert.equal(rowFor(nonComparable, "verificamex", "identity_pld").estimatedMarginUsd, null);
    assert.equal(rowFor(nonComparable, "verificamex", "fiscal_rfc_validation").estimatedMarginUsd, null);
});

test("Matriz completa de costos: facturables vs no facturables, facturas cerradas (billed/statement), costos inciertos y duplicados", () => {
    const t0 = new Date("2026-12-01T08:00:00Z");
    const t1 = new Date("2026-12-01T12:00:00Z");
    const t2 = new Date("2026-12-02T12:00:00Z");
    const saleBase = { currency: "USD", active: true, updatedAt: new Date("2026-11-20T00:00:00Z") };

    // 1. Eventos no facturables (not_billable) y facturados/cerrados (billed / commercialStatementId):
    //    mantienen costo interno observado pero nunca inventan venta ni margen.
    const closedAndNonBillable = summarizeProviderCosts({
        ...period,
        events: [
            { createdDate: "2026-12-01", createdAt: t1, quantity: 1, status: "not_billable",
                eventType: "pld_identity_verification", verificationSource: "verificamex_v3", providerStatus: "FAILED" },
            { createdDate: "2026-12-01", createdAt: t1, quantity: 1, status: "billed", commercialStatementId: "stmt-2026-12",
                eventType: "fiscal_rfc_validation", verificationSource: "verificamex_sat", providerHttpStatus: 200, providerStatus: "VALID" }
        ],
        rates: [
            costRate("verificamex", "identity_pld", 1, 800000, t0),
            costRate("verificamex", "fiscal_rfc_validation", 1, 120000, t0)
        ],
        saleRates: [
            { ...saleBase, eventType: "pld_identity_verification", unitPrice: 2.0 },
            { ...saleBase, eventType: "fiscal_rfc_validation", unitPrice: 0.5 }
        ]
    });
    const pldClosed = rowFor(closedAndNonBillable, "verificamex", "identity_pld");
    assert.equal(pldClosed.accepted, 1);
    assert.equal(pldClosed.estimatedCostUsd, 0.8);
    assert.equal(pldClosed.estimatedSaleUsd, null);
    assert.equal(pldClosed.estimatedMarginUsd, null);
    const satBilled = rowFor(closedAndNonBillable, "verificamex", "fiscal_rfc_validation");
    assert.equal(satBilled.accepted, 1);
    assert.equal(satBilled.estimatedCostUsd, 0.12);
    assert.equal(satBilled.estimatedSaleUsd, null);
    assert.equal(satBilled.estimatedMarginUsd, null);

    // 2. Costos inciertos (sending + uncertain) y duplicados exactos de intentos bancarios:
    //    mismo attempt.id repetido en dos documentos se cuenta una sola vez; sending/uncertain no inflan estimatedCostUsd.
    const dupAttempt = technical("dup-stp-1", "stp", "accepted", t1);
    const uncertainAndDup = summarizeProviderCosts({
        ...period,
        attempts: [
            { date: "2026-12-01", providerAttempts: [dupAttempt, technical("send-1", "stp", "sending", t1), technical("unc-1", "stp", "uncertain", t1)] },
            { date: "2026-12-01", providerAttempts: [dupAttempt] },
            { date: "2026-12-02", providerAttempts: [technical("vmx-unc-1", "verificamex", "uncertain", t2)] }
        ],
        rates: [
            costRate("stp", "bank_validation", 1, 150000, t0),
            costRate("verificamex", "bank_validation", 1, 250000, t0)
        ]
    });
    const stpRow = rowFor(uncertainAndDup, "stp", "bank_validation");
    assert.equal(stpRow.accepted, 1);
    assert.equal(stpRow.uncertain, 2);
    assert.equal(stpRow.priced, 1);
    assert.equal(stpRow.estimatedCostUsd, 0.15);
    assert.equal(stpRow.estimatedMarginUsd, null);
    const vmxRow = rowFor(uncertainAndDup, "verificamex", "bank_validation");
    assert.equal(vmxRow.accepted, 0);
    assert.equal(vmxRow.uncertain, 1);
    assert.equal(vmxRow.estimatedCostUsd, null);

    // 3. Tarifa de costo no configurada en PLD/SAT -> unpriced > 0, estimatedCostUsd = null y margen no calculable
    const unconfiguredCost = summarizeProviderCosts({
        ...period,
        events: [
            { createdDate: "2026-12-01", createdAt: t1, quantity: 2, status: "billable",
                eventType: "pld_identity_verification", verificationSource: "verificamex_v3", providerStatus: "FINISHED" }
        ],
        rates: [],
        saleRates: [{ ...saleBase, eventType: "pld_identity_verification", unitPrice: 2.0 }]
    });
    const pldUnpriced = rowFor(unconfiguredCost, "verificamex", "identity_pld");
    assert.equal(pldUnpriced.accepted, 2);
    assert.equal(pldUnpriced.priced, 0);
    assert.equal(pldUnpriced.unpriced, 2);
    assert.equal(pldUnpriced.estimatedCostUsd, null);
    assert.equal(pldUnpriced.estimatedSaleUsd, null);
    assert.equal(pldUnpriced.estimatedMarginUsd, null);

    // 4. Cambio de tarifa no retroactivo en PLD/SAT con margen positivo exacto a 6 decimales
    const rateChange = summarizeProviderCosts({
        ...period,
        events: [
            { createdDate: "2026-12-01", createdAt: t1, quantity: 1, status: "billable",
                eventType: "fiscal_rfc_validation", verificationSource: "verificamex_sat", providerHttpStatus: 200, providerStatus: "VALID" },
            { createdDate: "2026-12-02", createdAt: t2, quantity: 1, status: "billable",
                eventType: "fiscal_rfc_validation", verificationSource: "verificamex_sat", providerHttpStatus: 200, providerStatus: "VALID" }
        ],
        rates: [
            costRate("verificamex", "fiscal_rfc_validation", 1, 100001, t0),
            costRate("verificamex", "fiscal_rfc_validation", 2, 200002, new Date("2026-12-02T00:00:00Z"))
        ],
        saleRates: [{ ...saleBase, eventType: "fiscal_rfc_validation", unitPrice: 0.5 }]
    });
    const satChange = rowFor(rateChange, "verificamex", "fiscal_rfc_validation");
    assert.equal(satChange.accepted, 2);
    assert.deepEqual(satChange.rateVersionsUsed, [1, 2]);
    assert.equal(satChange.estimatedCostUsd, 0.300003);
    assert.equal(satChange.estimatedSaleUsd, 1);
    assert.equal(satChange.estimatedMarginUsd, 0.699997);
});
