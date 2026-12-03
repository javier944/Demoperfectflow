import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash } from "node:crypto";
import mongoose from "mongoose";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import api from "../src/app.js";
import Bridge from "../src/models/BackofficeBridgeCredential.js";

/** Recorre HTTP de ida y regreso: usa el middleware real de cada servicio y hashes sintéticos. */
test("Los paneles prueban su alcance real; el individual no puede leer el informe de instalación", async (t) => {
    const globalKey = "I".repeat(64),
        personal = "b".repeat(64),
        reporting = "r".repeat(64);
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const servers = [];
    async function listen(app) {
        const server = app.listen(0, "127.0.0.1");
        servers.push(server);
        await once(server, "listening");
        return "http://127.0.0.1:" + server.address().port;
    }
    t.after(async () => {
        await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
        memory.restore();
    });
    Object.assign(process.env, {
        PERFECT_FLOW_INFRASTRUCTURE_SECRET: globalKey,
        BACKOFFICE_CLIENT_BRIDGE_SECRET: personal,
        ENTERPRISE_REPORTING_SECRET: reporting,
        BACKOFFICE_CLIENT_ID: "1",
        PERFECT_FLOW_DEPLOYMENT_CLIENT_ID: "1",
    });
    const central = await listen(api);
    process.env.PERFECT_FLOW_INTERNAL_URL = central;
    await Bridge.create({
        clientId: "1",
        secretHash: createHash("sha256").update(personal).digest("hex"),
        active: true,
        version: 1,
    });
    const enterprise = await listen(
        (await import("../../perfect-flow-enterprise/backend/src/app.js")).default,
    );
    const backoffice = await listen(
        (await import("../../perfect-flow-backoffice/backend/src/app.js")).default,
    );
    for (const [url, headers] of [
        [
            enterprise + "/internal/commercial/connection",
            { "X-Enterprise-Reporting-Secret": reporting },
        ],
        [
            backoffice + "/internal/enterprise/connection?clientId=1",
            { "X-Backoffice-Secret": personal },
        ],
    ]) {
        const result = await (await fetch(url, { headers })).json();
        assert.equal(result.code, "BRIDGE_CONFIRMED", result.message);
    }
    const secretRoute = central + "/internal/backoffice/installation/status";
    assert.equal(
        (
            await fetch(secretRoute, {
                headers: {
                    "X-Backoffice-Secret": personal,
                    "X-Backoffice-Client-Id": "1",
                },
            })
        ).status,
        403,
    );
    const response = await fetch(secretRoute, {
        headers: { "X-Backoffice-Secret": globalKey },
    });
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.ok(!text.includes(globalKey));
    assert.ok(!text.includes(personal));
});
