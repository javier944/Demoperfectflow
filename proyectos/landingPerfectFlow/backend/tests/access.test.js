import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
// Landing compila ESM a CommonJS; ejecutar npm run build antes de esta suite.
const app = require("../build/app.js").default;
let server, base;
before(async () => {
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
    await new Promise((resolve) => server.close(resolve));
});
test("Landing publica salud y no publica reportes administrativos", async () => {
    assert.equal((await fetch(base + "/api/health")).status, 200);
    const response = await fetch(base + "/api/reports/deposits");
    assert.equal(response.status, 404);
    assert.equal((await response.json()).code, "ROUTE_NOT_FOUND");
});
test("La documentación requiere sesión del portal", async () => {
    for (const path of [
        "/documentation.html",
        "/documentation.js",
    ]) {
        const response = await fetch(base + path, { redirect: "manual" });
        assert.equal(response.status, 302);
        assert.equal(response.headers.get("location"), "/portal.html");
    }
    const response = await fetch(base + "/portal-api/me");
    assert.equal(response.status, 401);
    assert.equal((await response.json()).code, "ACCESS_DENIED");
});
test("El formulario rechaza datos inválidos antes de escribir en MongoDB", async () => {
    for (const body of [
        {},
        { name: "X", email: "incorrecto", mobile: "123", message: "hola" },
        { injected: true },
    ]) {
        const response = await fetch(base + "/leads", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        });
        assert.equal(response.status, 400);
        assert.equal((await response.json()).code, "INVALID_LEAD_DATA");
    }
});
test("Logout elimina la cookie del portal", async () => {
    const response = await fetch(base + "/portal-api/logout", { method: "POST" });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("set-cookie"), /pf_docs_session=;/);
});
