import test from "node:test";
import assert from "node:assert/strict";
import {
    toCents,
    fromCents,
    priceBillingEvent,
    summarizePrices,
    groupBillingDetails,
} from "../src/services/billingCalculation.service.js";
import {
    getMonthPeriod,
    resolveClosingPeriod,
    previousMonth,
    getBillingDateTime,
    isCalendarDate,
} from "../src/utils/billingDateTime.js";
import { tokenDurationSeconds } from "../src/utils/tokenDuration.js";
import { BILLING_EVENT_TYPES } from "../src/config/billing.js";
import BillingRate from "../src/models/BillingRate.js";
import BillingClosing from "../src/models/BillingClosing.js";
import BillingClosingEvent from "../src/models/BillingClosingEvent.js";
const event = (changes = {}) =>
    Object.assign(
        {},
        {
            _id: "event1",
            clientId: "1",
            eventType: "rfc_calculation",
            quantity: 1,
        },
        changes,
    );
const rate = (changes = {}) =>
    Object.assign(
        {},
        {
            unitPrice: 0.1,
            currency: "USD",
            active: true,
        },
        changes,
    );
test("catálogo comercial: veintiséis servicios (incluye OCR/biometría internos, respaldos AWS, name_matching, ine_document_math, PLD interno y paquete KYC)", () => {
    assert.equal(BILLING_EVENT_TYPES.length, 26);
    assert.ok(BILLING_EVENT_TYPES.includes("name_matching"));
    assert.ok(BILLING_EVENT_TYPES.includes("ine_document_math"));
    assert.ok(BILLING_EVENT_TYPES.includes("pld_identity_verification_internal"));
    assert.ok(BILLING_EVENT_TYPES.includes("identity_face_liveness"));
    assert.ok(BILLING_EVENT_TYPES.includes("identity_face_liveness_internal"));
    assert.ok(BILLING_EVENT_TYPES.includes("identity_face_comparison_internal"));
    assert.ok(BILLING_EVENT_TYPES.includes("identity_face_liveness_aws"));
    assert.ok(BILLING_EVENT_TYPES.includes("identity_face_comparison_aws"));
    assert.ok(BILLING_EVENT_TYPES.includes("identity_ocr_front"));
    assert.ok(BILLING_EVENT_TYPES.includes("identity_ocr_front_internal"));
    assert.ok(BILLING_EVENT_TYPES.includes("identity_ocr_back_internal"));
    assert.ok(BILLING_EVENT_TYPES.includes("identity_ocr_front_aws"));
    assert.ok(BILLING_EVENT_TYPES.includes("identity_ocr_back_aws"));
    assert.ok(BILLING_EVENT_TYPES.includes("identity_verification_session"));
    assert.ok(BILLING_EVENT_TYPES.includes("fiscal_rfc_validation"));
    assert.ok(BILLING_EVENT_TYPES.includes("manual_bank_account_verification"));
    assert.ok(!BILLING_EVENT_TYPES.includes("kyc_verification"));
    assert.ok(BILLING_EVENT_TYPES.includes("pld_identity_verification"));
    assert.ok(BILLING_EVENT_TYPES.includes("pld_identity_verification_aws"));

    const pricedPackage = priceBillingEvent(
        event({ _id: "pkg-1", eventType: "identity_verification_session", quantity: 1 }),
        rate({ unitPrice: 2.5 }),
    );
    assert.equal(pricedPackage.amountUsd, 2.5);
    assert.equal(pricedPackage.missingRate, false);
    const missingRatePackage = priceBillingEvent(
        event({ _id: "pkg-2", eventType: "identity_verification_session", quantity: 1 }),
        null,
    );
    assert.equal(missingRatePackage.missingRate, true);
    assert.equal(missingRatePackage.amountUsd, null);
});
test("centavos exactos: 0.1 + 0.2 y precio cero válido", () => {
    assert.equal(toCents(0.1) + toCents(0.2), 30);
    assert.equal(fromCents(12345), 123.45);
    assert.equal(
        priceBillingEvent(
            event(),
            rate({
                unitPrice: 0,
            }),
        ).amountUsd,
        0,
    );
});
for (const value of [-1, NaN, Infinity, "10", null, 0.005, Number.MAX_SAFE_INTEGER]) {
    test(`rechaza importe no válido: ${String(value)}`, () =>
        assert.throws(() => toCents(value), {
            code: "INVALID_USD_AMOUNT",
        }));
}
test("cantidad por tarifa y agrupación sin redondeo por evento", () => {
    const rows = [
        priceBillingEvent(
            event({
                quantity: 3,
            }),
            rate(),
        ),
        priceBillingEvent(
            event({
                _id: "2",
            }),
            rate(),
        ),
    ];
    const totals = summarizePrices(rows);
    assert.equal(totals.amountUsd, 0.4);
    assert.equal(totals.amountCents, 40);
    assert.equal(totals.quantity, 4);
    assert.equal(totals.unpricedEvents, 0);
    assert.deepEqual(groupBillingDetails(rows), [
        {
            eventType: "rfc_calculation",
            unitPrice: 0.1,
            eventCount: 2,
            quantity: 4,
            amountCents: 40,
            amountUsd: 0.4,
        },
    ]);
});
for (const quantity of [0, -1, 1.2, "2", Infinity]) {
    test(`rechaza cantidad inválida ${quantity}`, () =>
        assert.equal(
            priceBillingEvent(
                event({
                    quantity,
                }),
                rate(),
            ).pricingIssue,
            "INVALID_QUANTITY",
        ));
}
test("tarifa faltante, inactiva, MXN y KYC no se cobran a cero ni se convierten", () => {
    assert.equal(priceBillingEvent(event(), null).pricingIssue, "RATE_NOT_AVAILABLE");
    assert.equal(
        priceBillingEvent(
            event(),
            rate({
                active: false,
            }),
        ).pricingIssue,
        "RATE_NOT_AVAILABLE",
    );
    assert.equal(
        priceBillingEvent(
            event(),
            rate({
                currency: "MXN",
            }),
        ).pricingIssue,
        "USD_RATE_REQUIRED",
    );
    assert.equal(
        priceBillingEvent(
            event({
                eventType: "kyc_verification",
            }),
            rate(),
        ).pricingIssue,
        "UNSUPPORTED_BILLING_EVENT",
    );
    const totals = summarizePrices([priceBillingEvent(event(), null)]);
    assert.equal(totals.unpricedEvents, 1);
    assert.equal(totals.pricedQuantity, 0);
});
test("los totales se separan por comercio", () => {
    const totals = summarizePrices([
        priceBillingEvent(event(), rate()),
        priceBillingEvent(
            event({
                clientId: "2",
            }),
            rate({
                unitPrice: 10,
            }),
        ),
    ]);
    assert.deepEqual(
        totals.byClient.map((x) => [x.clientId, x.amountUsd]),
        [
            ["1", 0.1],
            ["2", 10],
        ],
    );
});
test("febrero bisiesto, cambio de año y límites inclusivos", () => {
    assert.equal(getMonthPeriod("2024-02").endDate, "2024-02-29");
    assert.equal(getMonthPeriod("2026-02").endDate, "2026-02-28");
    assert.equal(previousMonth("2026-01-01").month, "2025-12");
    assert.equal(
        resolveClosingPeriod({
            startDate: "2026-09-01",
            endDate: "2026-09-30",
        }).month,
        "2026-09",
    );
});
test("rechaza cierre parcial, superpuesto entre meses y mes inválido", () => {
    assert.throws(
        () =>
            resolveClosingPeriod({
                startDate: "2026-09-15",
                endDate: "2026-10-14",
            }),
        {
            code: "FULL_MONTH_REQUIRED",
        },
    );
    assert.throws(() => getMonthPeriod("2026-13"), {
        code: "INVALID_BILLING_MONTH",
    });
    assert.throws(
        () =>
            resolveClosingPeriod({
                month: "2026-09",
                endDate: "2026-09-28",
            }),
        {
            code: "FULL_MONTH_REQUIRED",
        },
    );
    assert.equal(isCalendarDate("2026-02-30"), false);
});
test("fecha y hora separadas en México, no según el navegador", () => {
    assert.deepEqual(getBillingDateTime(new Date("2026-10-26T04:00:01Z")), {
        date: "2026-10-25",
        time: "22:00:01",
    });
});
test("JWT: 12h por defecto y 24h configurable; números ambiguos rechazados", () => {
    assert.equal(tokenDurationSeconds(), 43200);
    assert.equal(tokenDurationSeconds("24h"), 86400);
    for (const value of ["86400", "30m", "8d", "foo", "0h"])
        assert.throws(() => tokenDurationSeconds(value));
});
test("esquemas operativos String, índices de unicidad y moneda USD", () => {
    assert.equal(BillingRate.schema.path("date").instance, "String");
    assert.equal(BillingRate.schema.path("time").instance, "String");
    assert.equal(BillingRate.schema.path("createdAt").instance, "Date");
    assert.deepEqual(BillingClosing.schema.path("currency").enumValues, ["USD"]);
    assert.ok(
        BillingClosing.schema
            .indexes()
            .some(([keys, options]) => keys.clientId === 1 && keys.month === 1 && options.unique),
    );
    assert.ok(
        BillingClosingEvent.schema
            .indexes()
            .some(([keys, options]) => keys.clientId === 1 && keys.eventId === 1 && options.unique),
    );
});

/** Producto cartesiano documentado: cinco conceptos × tres cantidades × cinco tarifas × dos comercios. */
for (const eventType of BILLING_EVENT_TYPES)
    for (const quantity of [1, 2, 1000])
        for (const unitPrice of [0, 0.01, 0.1, 1.25, 1000000])
            for (const clientId of ["1", "2"]) {
                test(`Matriz USD: ${eventType} / cantidad=${quantity} / precio=${unitPrice} / comercio=${clientId}`, () => {
                    const row = priceBillingEvent(
                        event({
                            eventType,
                            quantity,
                            clientId,
                        }),
                        rate({
                            unitPrice,
                        }),
                    );
                    const cents = Math.round(unitPrice * 100) * quantity;
                    assert.equal(row.amountCents, cents);
                    assert.equal(row.amountUsd, cents / 100);
                    assert.equal(row.pricingIssue, null);
                    const summary = summarizePrices([row]);
                    assert.equal(summary.amountCents, cents);
                    assert.equal(summary.byClient[0].clientId, clientId);
                    assert.equal(summary.quantity, quantity);
                    assert.equal(groupBillingDetails([row])[0].amountCents, cents);
                });
            }
for (const eventType of BILLING_EVENT_TYPES)
    for (const quantity of [0, -1, -100, 1.2, "2", Infinity]) {
        test(`Matriz inválida: ${eventType} / cantidad=${quantity} no resta ni cobra`, () => {
            const row = priceBillingEvent(
                event({
                    eventType,
                    quantity,
                }),
                rate(),
            );
            assert.equal(row.pricingIssue, "INVALID_QUANTITY");
            const summary = summarizePrices([row]);
            assert.equal(summary.amountCents, 0);
            assert.equal(summary.quantity, 0);
            assert.equal(summary.unpricedEvents, 1);
        });
    }
for (const eventType of BILLING_EVENT_TYPES)
    for (const selectedRate of [
        null,
        rate({
            active: false,
        }),
        rate({
            currency: "MXN",
        }),
        rate({
            unitPrice: 0.005,
        }),
    ]) {
        test(`Matriz incompleta: ${eventType} / tarifa=${JSON.stringify(selectedRate)}`, () => {
            const row = priceBillingEvent(
                event({
                    eventType,
                }),
                selectedRate,
            );
            assert.equal(row.missingRate, true);
            assert.equal(row.amountUsd, null);
            const totals = summarizePrices([row]);
            assert.equal(totals.unpricedEvents, 1);
            assert.equal(totals.pricedQuantity, 0);
        });
    }
