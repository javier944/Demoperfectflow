import test from "node:test";
import assert from "node:assert/strict";
import { mexicoDates } from "../src/utils/MexicoDateFormatter.js";
import { BILLABLE_EVENTS, eventLabel, fieldLabel } from "../src/utils/ReportFields.js";

test("día operativo no se convierte como si fuera UTC", () => {
    assert.equal(mexicoDates.format("2026-10-21"), "21/10/2026");
});
test("instante UTC se convierte a día local de México", () => {
    assert.equal(mexicoDates.dayKey("2026-10-21T03:00:00Z"), "2026-10-20");
});
test("filtros de evento mantienen IDs originales y la opción todos", () => {
    assert.equal(BILLABLE_EVENTS[0].value, "");
    assert.equal(eventLabel("bank_account_verification"), "Verificación bancaria automática");
    assert.equal(fieldLabel("accounts.canWithdraw"), "Disponible para retiro");
});
