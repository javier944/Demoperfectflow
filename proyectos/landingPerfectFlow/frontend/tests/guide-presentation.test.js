/** Contratos compartidos: campos visibles, tipos JSON, rutas y ramas del recorrido. */
import test from "node:test";
import assert from "node:assert/strict";
import { GuideExamples } from "../src/GuideExamples.js";
const { guide } = await import(new URL("../src/guide-data.js", import.meta.url));
const examples = new GuideExamples();

test("El interpolador conserva cero, false, null y CLABE con ceros iniciales", () => {
    const data = examples.inject(
        {
            amount: "{{amount}}",
            confirmed: "{{confirmed}}",
            email: "{{email}}",
            clabe: "{{clabe}}",
        },
        {
            amount: 0,
            confirmed: false,
            email: null,
            clabe: "002010000000000001",
        },
    );
    assert.deepEqual(data, {
        amount: 0,
        confirmed: false,
        email: null,
        clabe: "002010000000000001",
    });
});
test("Headers publicados incluyen credencial, idempotencia y operador cuando corresponde", () => {
    for (const endpoint of guide.endpoints) {
        const headers = examples.headers(endpoint);
        if (endpoint.id === "instalacion")
            assert.deepEqual(headers, { "X-Backoffice-Secret": "SECRETO_DE_INFRAESTRUCTURA" });
        else assert.ok(headers["X-Client-Id"] && headers["X-API-Key"]);
        assert.equal(Boolean(headers["Content-Type"]), endpoint.method !== "GET");
        assert.equal(
            Boolean(headers["Idempotency-Key"]),
            [
                "rfc",
                "retiro-iniciar",
                "sesion-kyc-crear",
            ].includes(endpoint.id),
        );
        assert.equal(Boolean(headers.Authorization), false);
    }
});
