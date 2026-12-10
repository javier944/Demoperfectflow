import test from "node:test";
import assert from "node:assert/strict";
import { demoDeviceEvidence, demoRegistrationEvidence } from "../src/services/demoDeviceEvidence.js";

test("Demo toma IP observada (registrationIp y gameIp) y no confía en la IP del body ni usa device/MAC", () => {
    const req = {
        ip: "::ffff:192.0.2.20",
        body: { clientIp: "198.51.100.99", gameIp: "198.51.100.99", registrationIp: "198.51.100.99" },
        get: () => "ignored-header"
    };
    assert.deepEqual(demoRegistrationEvidence(req), { registrationIp: "192.0.2.20" });
    assert.deepEqual(demoDeviceEvidence(req), { gameIp: "192.0.2.20" });
});

test("Demo entrega loopback seguro 127.0.0.1 si la IP de solicitud no es válida o falta", () => {
    assert.deepEqual(demoRegistrationEvidence({ ip: "not-an-ip", body: { registrationIp: "198.51.100.99" } }), { registrationIp: "127.0.0.1" });
    assert.deepEqual(demoDeviceEvidence({ ip: "not-an-ip", body: { gameIp: "198.51.100.99" } }), { gameIp: "127.0.0.1" });
    assert.deepEqual(demoDeviceEvidence({}), { gameIp: "127.0.0.1" });
});
