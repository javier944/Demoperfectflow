import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { createBackofficeApiProxy } from "../src/server/apiProxy.js";

test("el proxy conserva método, query, body y JWT del Backoffice", async t => {
    let received;
    const backend = createServer(async (req, res) => {
        let raw = "";
        for await (const part of req) raw += part;
        received = {
            method: req.method,
            url: req.url,
            authorization: req.headers.authorization,
            body: JSON.parse(raw),
        };
        res.writeHead(200, {
            "Content-Type": "application/json",
            "X-Request-Id": "request-test",
        });
        res.end(JSON.stringify({ success: true, data: { user: { id: "admin-test" } } }));
    });
    backend.listen(0, "127.0.0.1");
    await once(backend, "listening");
    t.after(() => new Promise(resolve => backend.close(resolve)));

    const proxy = createBackofficeApiProxy(`http://127.0.0.1:${backend.address().port}`);
    const web = createServer((req, res) => proxy(req, res));
    web.listen(0, "127.0.0.1");
    await once(web, "listening");
    t.after(() => new Promise(resolve => web.close(resolve)));

    const response = await fetch(`http://127.0.0.1:${web.address().port}/api/auth/me?check=1`, {
        method: "POST",
        headers: {
            Authorization: "Bearer administrative-session",
            "Content-Type": "application/json",
        },
        body: JSON.stringify({ confirm: true }),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-request-id"), "request-test");
    assert.equal((await response.json()).data.user.id, "admin-test");
    assert.deepEqual(received, {
        method: "POST",
        url: "/api/auth/me?check=1",
        authorization: "Bearer administrative-session",
        body: { confirm: true },
    });
});

test("el proxy rechaza destinos inseguros", () => {
    assert.throws(
        () => createBackofficeApiProxy("http://backend.example.test"),
        /debe usar HTTPS/,
    );
});
