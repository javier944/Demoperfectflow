import test from "node:test";
import assert from "node:assert/strict";
import {
    buildFilters,
    getDailyReport,
    getDashboard,
    exportReport,
} from "../src/services/reports.service.js";
import { getSharedClabesAnalysis } from "../src/services/sharedClabes.service.js";

process.env.BACKOFFICE_CLIENT_ID ||= "1";

const withinLimit = { startDate: "2026-10-01", endDate: "2026-10-31" };
const overLimit = { startDate: "2026-10-01", endDate: "2026-11-01" };
const dateRangeError = (error) => error.status === 400 && error.code === "DATE_RANGE_TOO_LARGE";

test("todos los reportes de tabla y Excel tienen el mismo límite", async () => {
    for (const name of ["clients", "deposits", "manual_verifications", "validations", "withdrawals", "billing", "accounts"]) {
        assert.doesNotThrow(() => buildFilters(name, withinLimit), `31 días en ${name}`);
        assert.throws(() => buildFilters(name, overLimit), dateRangeError, `32 días en ${name}`);
        await assert.rejects(
            exportReport(name, overLimit, "admin"),
            dateRangeError,
            `exportación de ${name}`,
        );
    }
});

test("reporte diario, dashboard y CLABEs compartidas rechazan 32 días", async () => {
    const dailyPeriodError = (error) =>
        error.status === 400 && error.code === "INVALID_DAILY_PERIOD";
    await assert.rejects(getDailyReport(overLimit), dailyPeriodError);
    await assert.rejects(getDashboard(overLimit), dailyPeriodError);
    await assert.rejects(getSharedClabesAnalysis(overLimit, "admin"), dateRangeError);
});
