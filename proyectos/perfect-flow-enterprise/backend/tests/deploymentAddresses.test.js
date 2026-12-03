import test from "node:test";
import assert from "node:assert/strict";
import { addressKey, suggestDeploymentAddresses, assertDeploymentAddresses, deploymentAddressKeys, listDeploymentAddresses } from "../src/services/deploymentAddresses.service.js";

const legacy = { clientId: "2", apiUrl: "http://127.0.0.1:4000", backofficeUrl: "http://127.0.0.1:4001" };
const env = { PORT: "4010", FRONTEND_ORIGIN: "http://localhost:8090", LANDING_ORIGIN: "http://localhost:8080" };

test("Enterprise conserva las direcciones de cliente 2 y sugiere las independientes para Demo", () => {
    const demo = suggestDeploymentAddresses("1", "development", [legacy], env);
    assert.equal(demo.source, "suggested");
    assert.deepEqual(demo.addresses, { apiUrl: "http://127.0.0.1:4100", apiPublicUrl: "http://127.0.0.1:4100", backofficeUrl: "http://127.0.0.1:4101", backofficeOrigin: "http://localhost:8083", enterpriseUrl: "http://127.0.0.1:4010" });
    const current = suggestDeploymentAddresses("2", "development", [legacy], env);
    assert.equal(current.source, "registered");
    assert.equal(current.addresses.apiUrl, legacy.apiUrl);
    assert.equal(current.addresses.backofficeOrigin, "http://localhost:8081");
});
test("Los 100 comercios reciben direcciones diferentes sin reutilizar los servicios corporativos", () => {
    const records = [legacy];
    const ids = ["1", ...Array.from({ length: 98 }, (_, i) => String(i + 3))];
    for (const id of ids) {
        const { addresses } = suggestDeploymentAddresses(id, "development", records, env);
        const keys = assertDeploymentAddresses(id, "development", addresses, records, env);
        assert.equal(keys.length, 3);
        records.push({ clientId: id, ...addresses, addressKeys: keys });
    }
    assert.equal(new Set(records.flatMap(deploymentAddressKeys)).size, 299);
});
test("La misma direccion local no se puede reutilizar con otro hostname o rol", () => {
    assert.equal(addressKey("http://localhost:4000"), addressKey("http://127.0.0.1:4000"));
    assert.equal(addressKey("http://[::1]:4000"), addressKey("http://127.0.0.1:4000"));
    assert.throws(() => assertDeploymentAddresses("1", "development", { apiUrl: "http://localhost:4001" }, [legacy], env), { code: "DEPLOYMENT_CONFLICT" });
    assert.throws(() => assertDeploymentAddresses("1", "development", { apiUrl: "http://localhost:8090" }, [], env), { code: "DEPLOYMENT_CONFLICT" });
    assert.throws(() => assertDeploymentAddresses("1", "development", { apiUrl: "http://localhost:4200", backofficeUrl: "http://127.0.0.1:4200" }, [], env), { code: "DEPLOYMENT_CONFLICT" });
});
test("En produccion es valido utilizar 443 en dominios diferentes; el mismo origen queda reservado", () => {
    const registered = { clientId: "2", apiUrl: "https://api2.example.test", apiPublicUrl: "https://public2.example.test", backofficeUrl: "https://back2.example.test", backofficeOrigin: "https://admin2.example.test" };
    const suggestion = suggestDeploymentAddresses("1", "production", [registered], {});
    assert.equal(suggestion.source, "manual");
    assert.equal(suggestion.addresses.apiUrl, "");
    assert.doesNotThrow(() => assertDeploymentAddresses("1", "production", { apiUrl: "https://api1.example.test", backofficeUrl: "https://back1.example.test" }, [registered], {}));
    assert.throws(() => assertDeploymentAddresses("1", "production", { apiUrl: "https://admin2.example.test:443" }, [registered], {}), { code: "DEPLOYMENT_CONFLICT" });
    const own = suggestDeploymentAddresses("2", "production", [registered], {});
    assert.equal(own.addresses.apiPublicUrl, registered.apiPublicUrl);
});
test("La consulta de sugerencias solo solicita campos de despliegue, no credenciales", async () => {
    const model = { find(filter) { assert.deepEqual(filter, { environment: "development" }); return { select(fields) {
        assert.ok(fields.includes("apiUrl")); assert.ok(!fields.includes("reportingUri")); assert.ok(!fields.includes("infrastructureSecret")); return { lean: async () => [legacy] };
    } }; } };
    assert.deepEqual(await listDeploymentAddresses("development", model), [legacy]);
});
