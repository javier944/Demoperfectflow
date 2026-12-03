import test from "node:test";
import assert from "node:assert/strict";
import { getConfiguredBackofficeUrl } from "../src/services/backofficeProvisioning.service.js";

const old = process.env.BACKOFFICE_PROVISIONING_TARGETS_JSON;

function withTargets(value, testFunction) {
    process.env.BACKOFFICE_PROVISIONING_TARGETS_JSON = value;
    try {
        return testFunction();
    } finally {
        if (old === undefined) delete process.env.BACKOFFICE_PROVISIONING_TARGETS_JSON;
        else process.env.BACKOFFICE_PROVISIONING_TARGETS_JSON = old;
    }
}

test("solo una URL configurada por infraestructura para ese cliente", () =>
    withTargets('{"1":"http://127.0.0.1:4001"}', () => {
        assert.equal(getConfiguredBackofficeUrl("1"), "http://127.0.0.1:4001");
        assert.throws(() => getConfiguredBackofficeUrl("2"), {
            code: "BACKOFFICE_TARGET_NOT_CONFIGURED",
        });
    }));

test("bloquea URL de destino insegura o con credenciales", () =>
    withTargets('{"1":"http://192.168.1.25:4001","2":"https://user:pass@example.com"}', () => {
        assert.throws(() => getConfiguredBackofficeUrl("1"), { code: "BACKOFFICE_TARGET_INVALID" });
        assert.throws(() => getConfiguredBackofficeUrl("2"), { code: "BACKOFFICE_TARGET_INVALID" });
    }));

test("rechaza configuración JSON inválida", () =>
    withTargets("{bad-json", () => {
        assert.throws(() => getConfiguredBackofficeUrl("1"), {
            code: "BACKOFFICE_TARGETS_INVALID",
        });
    }));
