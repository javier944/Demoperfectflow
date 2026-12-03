import test from "node:test";
import assert from "node:assert/strict";
import { saveWithdrawalAlert } from "../src/controllers/withdrawalAlert.controller.js";
import MerchantWithdrawalAlert from "../src/models/MerchantWithdrawalAlert.js";

test("rechaza estados no admitidos sin escribir en MongoDB", async t => {
    process.env.BACKOFFICE_CLIENT_ID = "1";
    const write = t.mock.method(MerchantWithdrawalAlert, "updateOne", () => {
        throw new Error("No debe guardar una configuración inválida");
    });
    const res = {
        status(value) { this.statusCode = value; return this; },
        json(value) { this.body = value; return this; },
    };
    await saveWithdrawalAlert({
        body: { enabled: true, statuses: ["unrecognized"], message: "Un aviso seguro" },
    }, res);
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.code, "INVALID_ALERT_SETTINGS");
    assert.equal(write.mock.callCount(), 0);
});
