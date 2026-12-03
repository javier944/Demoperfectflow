import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const root = new URL("../../postman/", import.meta.url);
const collection = JSON.parse(readFileSync(new URL("Perfect_Flow.postman_collection.json", root), "utf8"));
const environment = JSON.parse(readFileSync(new URL("Perfect_Flow_Local.postman_environment.json", root), "utf8"));
const flat = items => items.flatMap(item => item.item ? flat(item.item) : [item]);

test("la colección única contiene los cinco proyectos y todas las solicitudes tienen contrato resoluble", () => {
    assert.equal(collection.item.length, 5);
    assert.equal(collection.info.schema, "https://schema.getpostman.com/json/collection/v2.1.0/collection.json");
    const variables = new Set([...collection.variable.map(item => item.key), ...environment.values.map(item => item.key)]);
    for (const item of flat(collection.item)) {
        assert.ok(item.request.url, item.name);
        assert.ok(Array.isArray(item.request.header), item.name);
        if (["POST", "PUT", "PATCH"].includes(item.request.method)) assert.ok(item.request.body, item.name);
        for (const match of JSON.stringify(item.request).matchAll(/\{\{([^}]+)\}\}/g)) {
            assert.ok(match[1].startsWith("$") || variables.has(match[1]), match[1]);
        }
    }
    assert.ok(flat(collection.item).length >= 300);
});

test("Demo directo está separado del cliente normal y no se publican credenciales reales", () => {
    const demo = collection.item[1].item.find(item => item.name.includes("Demo autorizado"));
    for (const item of flat(demo.item)) {
        assert.ok(String(item.request.url).startsWith("{{demoApiUrl}}"));
        const text = JSON.stringify(item.request);
        assert.doesNotMatch(text, /\{\{(?:clientId|apiKey|apiUrl)\}\}/);
    }
    const all = JSON.stringify(collection) + JSON.stringify(environment);
    assert.doesNotMatch(all, /pfm_[0-9a-f]{64}|whsec_[A-Za-z0-9+/]{12,}={0,2}|mongodb(?:\+srv)?:\/\/[^"\s]+/i);
    const values = Object.fromEntries(environment.values.map(row => [row.key, row.value]));
    assert.equal(values.clientId, "2");
    assert.equal(values.demoClientId, "1");
    assert.equal(values.apiKey, "");
    assert.equal(values.demoClient1ApiKey, "");
});