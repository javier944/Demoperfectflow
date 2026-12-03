import test from "node:test";
import assert from "node:assert/strict";
import { validateReportDateRange, MAX_REPORT_DAYS } from "../src/utils/ReportDateRange.js";

const check = (startDate, endDate) => validateReportDateRange(startDate, endDate);
const rejectsWith = (startDate, endDate, code) =>
    assert.throws(
        () => check(startDate, endDate),
        (error) => error.code === code && error.status === 400,
    );

test("31 días es un máximo inclusivo", () => {
    assert.equal(MAX_REPORT_DAYS, 31);
    assert.deepEqual(check("2026-10-01", "2026-10-31"), {
        startDate: "2026-10-01",
        endDate: "2026-10-31",
    });
    rejectsWith("2026-10-01", "2026-11-01", "DATE_RANGE_TOO_LARGE");
});

test("los rangos de un día y entre distintos meses son válidos", () => {
    assert.doesNotThrow(() => check("2026-10-21", "2026-10-21"));
    assert.doesNotThrow(() => check("2026-12-15", "2027-01-14"));
    rejectsWith("2026-12-15", "2027-01-15", "DATE_RANGE_TOO_LARGE");
});

test("se comprueba el calendario sin problemas de año bisiesto", () => {
    assert.doesNotThrow(() => check("2028-02-01", "2028-03-02"));
    rejectsWith("2028-02-01", "2028-03-03", "DATE_RANGE_TOO_LARGE");
    rejectsWith("2026-02-29", "2026-03-01", "INVALID_DATE_RANGE");
});

test("fechas incompletas, invertidas y mal formadas se rechazan", () => {
    rejectsWith("", "2026-10-21", "DATE_RANGE_REQUIRED");
    rejectsWith("2026-10-21", "", "DATE_RANGE_REQUIRED");
    rejectsWith("2026-10-21", "2026-10-20", "INVALID_DATE_RANGE");
    rejectsWith("2026-13-01", "2026-13-02", "INVALID_DATE_RANGE");
});
