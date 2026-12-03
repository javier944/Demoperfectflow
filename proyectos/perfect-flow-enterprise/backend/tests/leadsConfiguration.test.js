import test from "node:test";
import assert from "node:assert/strict";
import { findLandingLeads } from "../src/services/landingLeads.service.js";

test("Leads no oculta una conexión ausente como error genérico", async () => {
    await assert.rejects(
        findLandingLeads({ startDate: "2026-10-01", endDate: "2026-10-21" }),
        (error) => error.code === "LEADS_CONNECTION_REQUIRED" && error.status === 503,
    );
});

test("Leads requiere ambas fechas", async () => {
    await assert.rejects(findLandingLeads({}), (error) => error.code === "DATE_RANGE_REQUIRED");
});
