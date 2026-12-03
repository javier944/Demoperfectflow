import test from "node:test";
import assert from "node:assert/strict";
import { generateInfrastructureSecrets } from "../src/services/infrastructureSecrets.service.js";

test("Genera las claves generales independientes y comparte solo la infraestructura", () => {
    const result = generateInfrastructureSecrets("development", "all");
    const api = result.projects["perfect-flow-api"];
    const enterprise = result.projects["perfect-flow-enterprise/backend"];
    assert.equal(api.PERFECT_FLOW_INFRASTRUCTURE_SECRET, enterprise.PERFECT_FLOW_INFRASTRUCTURE_SECRET);
    const values = Object.values(result.projects).flatMap(fields => Object.values(fields));
    assert.equal(new Set(values).size, 6);
    assert.ok(values.every(value => /^[a-f0-9]{64}$/.test(value)));
    assert.equal(Object.keys(result.projects).length, 2);
    assert.equal(result.projects["perfect-flow-backoffice/backend"], undefined);
});

test("Cada generación es nueva y no mezcla entornos ni proyectos", () => {
    const first = generateInfrastructureSecrets("development", "infrastructure");
    const second = generateInfrastructureSecrets("production", "infrastructure");
    assert.equal(second.environment, "production");
    assert.notEqual(first.projects["perfect-flow-api"].PERFECT_FLOW_INFRASTRUCTURE_SECRET, second.projects["perfect-flow-api"].PERFECT_FLOW_INFRASTRUCTURE_SECRET);
    assert.deepEqual(Object.keys(generateInfrastructureSecrets("production", "billing").projects), ["perfect-flow-api"]);
});

test("Rechaza entorno desconocido y claves fuera del catálogo", () => {
    for (const [environment, purpose] of [["test", "all"], ["production", "__proto__"], ["development", ["billing"]], ["development", "MONGO_URI"]]) {
        assert.throws(() => generateInfrastructureSecrets(environment, purpose), { code: "INVALID_SECRET_SELECTION" });
    }
});

import { createInfrastructureSecrets } from "../src/controllers/infrastructureSecrets.controller.js";
import AdminAuditLog from "../src/models/AdminAuditLog.js";

test("Entrega valores sin cache y audita solamente los metadatos", async () => {
    const original = AdminAuditLog.create;
    let entry;
    AdminAuditLog.create = async value => { entry = value; };
    const response = {
        headers: {},
        set(key, value) { this.headers[key] = value; return this; },
        status(code) { this.statusCode = code; return this; },
        json(value) { this.data = value; return this; }
    };
    try {
        await createInfrastructureSecrets({ body: { environment: "development", purpose: "infrastructure" }, user: { id: "test", username: "admin" }, requestId: "test" }, response);
        assert.equal(response.statusCode, 201);
        assert.equal(response.headers["Cache-Control"], "no-store");
        assert.equal(entry.action, "infrastructure_secrets_generated");
        const secret = response.data.data.projects["perfect-flow-api"].PERFECT_FLOW_INFRASTRUCTURE_SECRET;
        assert.ok(!JSON.stringify(entry).includes(secret));
    } finally {
        AdminAuditLog.create = original;
    }
});
