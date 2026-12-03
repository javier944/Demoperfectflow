import test from "node:test";
import assert from "node:assert/strict";
import app from "../src/app.js";

/** La API operativa ya no emite, copia ni instala credenciales de otros proyectos. */
test("la instalación anterior responde 410 y dirige el aprovisionamiento a Enterprise", async t => {
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = "http://127.0.0.1:" + server.address().port;
    for (const [path, method] of [["/internal/installation/secrets", "GET"], ["/internal/installation/secrets/complete", "POST"]]) {
        const response = await fetch(base + path, { method, ...(method === "POST" ? { headers: { "Content-Type": "application/json" }, body: "{}" } : {}) });
        assert.equal(response.status, 410);
        assert.equal((await response.json()).code, "INSTALLATION_MOVED_TO_ENTERPRISE");
        assert.equal(response.headers.get("Cache-Control"), "no-store");
    }
});