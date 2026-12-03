import test from "node:test";
import assert from "node:assert/strict";
import { getReportPeriodError, MAX_REPORT_DAYS } from "../src/utils/ReportDateRange.js";

test("el frontend acepta 31 días completos y rechaza 32", () => {
    assert.equal(MAX_REPORT_DAYS, 31);
    assert.equal(getReportPeriodError({ startDate: "2026-10-01", endDate: "2026-10-31" }), "");
    assert.match(
        getReportPeriodError({ startDate: "2026-10-01", endDate: "2026-11-01" }),
        /31 días/,
    );
});

test("la validación funciona al cruzar meses, años y bisiestos", () => {
    assert.equal(getReportPeriodError({ startDate: "2026-12-15", endDate: "2027-01-14" }), "");
    assert.match(
        getReportPeriodError({ startDate: "2026-12-15", endDate: "2027-01-15" }),
        /31 días/,
    );
    assert.equal(getReportPeriodError({ startDate: "2028-02-01", endDate: "2028-03-02" }), "");
    assert.match(
        getReportPeriodError({ startDate: "2026-02-29", endDate: "2026-03-01" }),
        /válido/,
    );
});

test("no permite intervalos sin fechas o invertidos", () => {
    assert.match(getReportPeriodError({ startDate: "2026-10-01" }), /ambas|inicial y fecha final/);
    assert.match(
        getReportPeriodError({ startDate: "2026-10-31", endDate: "2026-10-01" }),
        /válido/,
    );
});
