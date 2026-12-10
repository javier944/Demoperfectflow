import test from "node:test";
import assert from "node:assert/strict";
import { buildFilters, parsePagination } from "../src/services/reports.service.js";

// Unit tests use a dedicated tenant. Never bypass tenant isolation just for tests.
process.env.BACKOFFICE_CLIENT_ID = "1";
const throwsCode = (fn, code) => assert.throws(fn, (error) => error.code === code);
test("paginación por defecto y límites de consulta", () => {
    assert.deepEqual(parsePagination(), {
        page: 1,
        limit: 30,
    });
    assert.deepEqual(
        parsePagination({
            page: "2",
            limit: "15",
        }),
        {
            page: 2,
            limit: 15,
        },
    );
    throwsCode(
        () =>
            parsePagination({
                limit: "500",
            }),
        "INVALID_PAGINATION",
    );
});
test("los filtros usan solo campos permitidos", () => {
    const result = buildFilters("deposits", {
        clientId: "1",
        paymentProcessor: "conekta",
        evil: "ignored",
        startDate: "2026-10-01",
        endDate: "2026-10-19",
    });
    assert.deepEqual(result, {
        $and: [
            {
                clientId: "1",
            },
            {
                paymentProcessor: "conekta",
            },
            {
                createdDate: {
                    $gte: "2026-10-01",
                    $lte: "2026-10-19",
                },
            },
        ],
    });
});
test("confirmedData es booleano, no una cadena arbitraria", () => {
    assert.deepEqual(
        buildFilters("deposits", {
            confirmedData: "false",
            startDate: "2026-10-01",
            endDate: "2026-10-19",
        }),
        {
            $and: [
                {
                    clientId: "1",
                },
                {
                    confirmedData: false,
                },
                {
                    createdDate: {
                        $gte: "2026-10-01",
                        $lte: "2026-10-19",
                    },
                },
            ],
        },
    );
    throwsCode(
        () =>
            buildFilters("deposits", {
                confirmedData: "maybe",
            }),
        "INVALID_FILTER",
    );
});
test("el nombre se escapa antes de buscar por expresión regular", () => {
    assert.deepEqual(
        buildFilters("clients", {
            dateBasis: "created",
            customerName: "ANA.*",
            startDate: "2026-10-01",
            endDate: "2026-10-19",
        }),
        {
            $and: [
                {
                    clientId: "1",
                },
                {
                    customerName: {
                        $regex: "ANA\\.\\*",
                        $options: "i",
                    },
                },
                {
                    createdAt: {
                        $gte: new Date("2026-10-01T06:00:00Z"),
                        $lt: new Date("2026-10-20T06:00:00Z"),
                    },
                },
            ],
        },
    );
});
test("filtrado temporal exige ambos extremos y rango válido", () => {
    throwsCode(() => buildFilters("billing", {}), "DATE_RANGE_REQUIRED");
    throwsCode(
        () =>
            buildFilters("billing", {
                startDate: "2026-10-01",
            }),
        "DATE_RANGE_REQUIRED",
    );
    throwsCode(
        () =>
            buildFilters("billing", {
                startDate: "2026-11-01",
                endDate: "2026-10-01",
            }),
        "INVALID_DATE_RANGE",
    );
    throwsCode(
        () =>
            buildFilters("billing", {
                startDate: "2026-02-30",
                endDate: "2026-03-01",
            }),
        "INVALID_DATE_RANGE",
    );
    const result = buildFilters("billing", {
        startDate: "2026-10-01",
        endDate: "2026-10-17",
    });
    assert.deepEqual(result, {
        $and: [
            {
                clientId: "1",
            },
            {
                eventType: {
                    $in: [
                        "rfc_calculation",
                        "bank_account_verification",
                        "manual_bank_account_verification",
                        "withdrawal_management",
                        "pld_identity_verification",
                        "pld_identity_verification_aws",
                        "pld_identity_verification_internal",
                        "fiscal_rfc_validation",
                        "identity_ocr_front",
                        "identity_ocr_back",
                        "identity_ocr_front_internal",
                        "identity_ocr_back_internal",
                        "identity_ocr_front_aws",
                        "identity_ocr_back_aws",
                        "identity_face_comparison",
                        "identity_face_liveness",
                        "identity_face_comparison_internal",
                        "identity_face_liveness_internal",
                        "identity_face_comparison_aws",
                        "identity_face_liveness_aws",
                        "identity_ine_nominal",
                        "identity_curp_renapo",
                        "identity_fiscal_rfc_validation",
                        "identity_verification_session",
                        "name_matching",
                        "ine_document_math",
                    ],
                },
            },
            {
                createdDate: {
                    $gte: "2026-10-01",
                    $lte: "2026-10-17",
                },
            },
        ],
    });
});
test("no se acepta inventar el nombre de un reporte", () => {
    throwsCode(() => buildFilters("unknown", {}), "REPORT_NOT_FOUND");
});
test("tenant different from configured client is always forbidden", () => {
    throwsCode(
        () =>
            buildFilters("deposits", {
                clientId: "another-company",
                startDate: "2026-10-01",
                endDate: "2026-10-19",
            }),
        "CLIENT_SCOPE_FORBIDDEN",
    );
});
