import test from "node:test";
import assert from "node:assert/strict";
import { demoDeviceEvidence, demoRegistrationEvidence, normalizeDemoMac } from "../src/services/demoDeviceEvidence.js";

test("Demo toma IP observada y no confía en la IP del body", () => {
    const req = { ip: "192.0.2.20", body: { clientIp: "198.51.100.99" }, get: name => name === "X-Demo-Device-Id" ? "fixture-device" : "198.51.100.99" };
    assert.deepEqual(demoRegistrationEvidence(req), { registrationIp: "192.0.2.20", registrationDeviceId: "fixture-device" });
    assert.deepEqual(demoDeviceEvidence(req), { gameIp: "192.0.2.20", deviceId: "fixture-device" });
    assert.deepEqual(demoDeviceEvidence({ ip: "not-an-ip", get: () => "bad" }), {});
});
test("MAC de registro y de juego son independientes, opcionales y declaradas", () => {
    const req = { ip: "192.0.2.20", get: () => "fixture-device",
        demoScenario: { registrationDeviceMac: "02-aa-bb-cc-dd-ee", deviceMac: "04aabbccddee" },
        body: { gameIp: "198.51.100.99", deviceMac: "06:11:22:33:44:55" } };
    assert.deepEqual(demoRegistrationEvidence(req), { registrationIp: "192.0.2.20", registrationDeviceId: "fixture-device", registrationDeviceMac: "02:AA:BB:CC:DD:EE" });
    assert.deepEqual(demoDeviceEvidence(req), { gameIp: "192.0.2.20", deviceId: "fixture-device", deviceMac: "04:AA:BB:CC:DD:EE" });
    assert.deepEqual(demoDeviceEvidence({ body: req.body }), {});
    for (const invalid of [null, "", 123, "00:00:00:00:00:00", "02:00:00:00:00:00", "FF:FF:FF:FF:FF:FF", "01:00:00:00:00:00", "12:34-56:78:90:AB"]) {
        assert.equal(normalizeDemoMac(invalid), null);
    }
});