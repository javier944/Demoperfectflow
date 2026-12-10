import test from "node:test";
import assert from "node:assert/strict";

const { guide } = await import(new URL("../src/guide-data.js", import.meta.url));

const endpointById = new Map(guide.endpoints.map((item) => [item.id, item]));
test("La guía recorre primero identidad, depósito y cuenta, después retiro", () => {
    const ids = guide.endpoints.map((item) => item.id);
    assert.ok(ids.indexOf("kyc") < ids.indexOf("depositos"));
    assert.ok(ids.indexOf("depositos") < ids.indexOf("cuenta-importada"));
    assert.ok(ids.indexOf("cuenta-validar") < ids.indexOf("retiro-iniciar"));
    assert.ok(ids.indexOf("retiro-iniciar") < ids.indexOf("retiro-consultar"));
});

test("Certeza y validación bancaria no se mezclan", () => {
    const verified = endpointById.get("cuenta-importada");
    const external = endpointById.get("cuenta-validar");
    assert.equal(verified.request.confirmedData, true);
    assert.equal(external.request.confirmedData, false);
    assert.equal(external.response.canWithdraw, false);
    assert.ok(external.errors.includes("503 STP_NOT_CONFIGURED"));
});

test("La consulta de retiro documenta la cuenta seleccionada aprobada y no publica rutas internas de backoffice", () => {
    const consulta = endpointById.get("retiro-consultar");
    assert.equal(consulta.method, "GET");
    assert.equal(consulta.request, null);
    assert.equal(consulta.response.status, "approved");
    assert.equal(consulta.response.canWithdraw, true);
    assert.ok(consulta.response.account?.clabe);
    assert.equal(endpointById.has("cuentas-compartidas"), false);
    assert.equal(endpointById.has("eventos-cliente"), false);
    assert.equal(endpointById.has("riesgo-evaluar"), false);
});
