import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import app from "../src/app.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import IdentityProviderPolicy from "../src/models/IdentityProviderPolicy.js";
import IdentityProviderPolicyChange from "../src/models/IdentityProviderPolicyChange.js";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import BankValidationPolicy from "../src/models/BankValidationPolicy.js";
import StandaloneIdentityServicePolicy from "../src/models/StandaloneIdentityServicePolicy.js";
import { defaultIdentityProviderPolicy } from "../src/utils/identityProviderPolicy.js";

test("la edición PLD consulta el comercio seleccionado; el servidor bloquea PUT al desactivarlo", async t => {
    const memory = installMemoryDatabase([
        IdentityProviderPolicy, IdentityProviderPolicyChange, BankValidationPolicy, StandaloneIdentityServicePolicy
    ]);
    t.after(() => memory.restore());
    const states = new Map([["off", false], ["on", true]]);
    t.mock.method(MerchantRiskPolicy, "findOne", ({ clientId }) => ({
        select() { return this; },
        lean: async () => states.has(clientId) ? { settings: { pldEnabled: states.get(clientId) } } : null
    }));
    const keys = ["PERFECT_FLOW_DEPLOYMENT_CLIENT_ID", "PERFECT_FLOW_INFRASTRUCTURE_SECRET", "PLD_IDENTITY_ENABLED", "VERIFICAMEX_API_KEY"];
    const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    t.after(() => {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
    });
    delete process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID;
    process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET = "a".repeat(64);
    process.env.PLD_IDENTITY_ENABLED = "true";
    process.env.VERIFICAMEX_API_KEY = "synthetic-test-only";

    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}/internal/backoffice`;
    const actor = { role: "admin", userId: "fixture", username: "fixture" };
    const request = async (path, method = "GET", body) => {
        const response = await fetch(base + path, {
            method, headers: { "X-Backoffice-Secret": "a".repeat(64), "Content-Type": "application/json" },
            body: body ? JSON.stringify(body) : undefined
        });
        return { status: response.status, json: await response.json() };
    };
    const path = "/identity-providers";
    const input = version => {
        const policy = defaultIdentityProviderPolicy();
        policy.providers.verificamex.timeoutSeconds = 12 + version;
        return { settings: { ...policy, expectedVersion: version, changeId: randomUUID(), reason: "Prueba de cambio aislado" }, actor };
    };

    assert.equal((await request(path)).status, 400);
    assert.equal((await request(path, "PUT", input(0))).status, 400);
    assert.equal((await request(path + "?clientId=off&clientId=on")).status, 400);
    const disabled = await request(path + "?clientId=off");
    assert.equal(disabled.status, 200);
    assert.equal(disabled.json.data.pldEnabled, false);
    assert.equal(disabled.json.data.policy.version, 0);
    const blocked = await request(path + "?clientId=off", "PUT", input(0));
    assert.equal(blocked.status, 403);
    assert.equal(blocked.json.code, "PLD_CONFIGURATION_DISABLED");
    assert.equal(await IdentityProviderPolicy.countDocuments({}), 0);
    assert.equal(await IdentityProviderPolicyChange.countDocuments({}), 0);

    // El comercio habilitado sigue pudiendo editar y el desactivado conserva lectura.
    const enabled = await request(path + "?clientId=on");
    assert.equal(enabled.json.data.pldEnabled, true);
    assert.equal((await request(path + "?clientId=on", "PUT", input(0))).status, 200);
    assert.equal((await request(path + "?clientId=off")).json.data.policy.version, 1);
    assert.equal((await request(path + "/history?clientId=off")).status, 200);
    assert.equal(await IdentityProviderPolicyChange.countDocuments({}), 1);
    assert.equal((await request("/validation-providers?clientId=off")).status, 200);
    assert.equal((await request("/identity-services?clientId=off")).status, 200);

    // Una política desactivada después de cargar la pantalla no permite guardar datos antiguos.
    states.set("on", false);
    const stale = await request(path + "?clientId=on", "PUT", input(1));
    assert.equal(stale.status, 403);
    assert.equal(stale.json.code, "PLD_CONFIGURATION_DISABLED");
    assert.equal(await IdentityProviderPolicyChange.countDocuments({}), 1);
    states.set("on", true);
    assert.equal((await request(path + "?clientId=on")).json.data.pldEnabled, true);

    // El entorno y el alcance dedicado no pueden eludirse indicando otra empresa.
    process.env.PLD_IDENTITY_ENABLED = "false";
    assert.equal((await request(path + "?clientId=on")).json.data.pldEnabled, false);
    assert.equal((await request(path + "?clientId=on", "PUT", input(1))).json.code, "PLD_CONFIGURATION_DISABLED");
    delete process.env.PLD_IDENTITY_ENABLED;
    assert.equal((await request(path + "?clientId=on")).json.data.pldEnabled, false);
    assert.equal(await IdentityProviderPolicyChange.countDocuments({}), 1);
    process.env.PLD_IDENTITY_ENABLED = "true";
    process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID = "off";
    assert.equal((await request(path)).json.data.pldEnabled, false);
    assert.equal((await request(path + "?clientId=on", "PUT", input(1))).json.code, "DEPLOYMENT_CLIENT_FORBIDDEN");
    assert.equal((await request(path, "PUT", input(1))).json.code, "PLD_CONFIGURATION_DISABLED");
    assert.equal(await IdentityProviderPolicyChange.countDocuments({}), 1);
});
