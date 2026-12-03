import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, createHmac } from "node:crypto";
import { verifyVerificamexWebhook, scheduleVerificamexWebhook } from "../src/services/verificamexWebhook.service.js";

const key = randomBytes(32);
const secret = "whsec_" + key.toString("base64");
const now = Date.now();
const body = Buffer.from(JSON.stringify({ data: { object: "PennyTest", uuid: "fixture-penny-test" } }));
const timestamp = String(Math.floor(now / 1000));
const headers = () => ({
    "webhook-id": "fixture-event",
    "webhook-timestamp": timestamp,
    "webhook-signature": "v1," + createHmac("sha256", key).update("fixture-event." + timestamp + ".").update(body).digest("base64")
});
test("el webhook conserva los bytes firmados y obtiene solo la referencia", () => {
    assert.deepEqual(verifyVerificamexWebhook(body, headers(), secret, now), { eventId: "fixture-event", trackingCode: "fixture-penny-test" });
    assert.throws(() => verifyVerificamexWebhook(body, headers(), secret, now + 301000), { code: "VERIFICAMEX_WEBHOOK_INVALID" });
    assert.throws(() => verifyVerificamexWebhook(body, {}, secret, now), { code: "VERIFICAMEX_WEBHOOK_INVALID" });
});
test("notificar repetidamente no crea operaciones ni autoriza una cuenta", async () => {
    const receipts = new Map();
    const filters = [];
    const models = {
        VerificamexWebhook: {
            async updateOne(filter, update) {
                if (!receipts.has(filter.eventId)) receipts.set(filter.eventId, update.$setOnInsert);
                else if (update.$set) Object.assign(receipts.get(filter.eventId), update.$set);
            },
            findOne(filter) { return { lean: async () => receipts.get(filter.eventId) }; }
        },
        ProviderBillingAttempt: { async updateOne(filter, update) { filters.push({ filter, update }); return { matchedCount: 1 }; } }
    };
    const event = verifyVerificamexWebhook(body, headers(), secret, now);
    await scheduleVerificamexWebhook(event, models);
    await scheduleVerificamexWebhook(event, models);
    assert.equal(receipts.size, 1);
    assert.equal(filters.length, 1);
    for (const item of filters) {
        assert.equal(item.filter.trackingCode, "fixture-penny-test");
        assert.equal(item.filter.orderAccepted, true);
        assert.deepEqual(Object.keys(item.update), ["$min"]);
    }
});