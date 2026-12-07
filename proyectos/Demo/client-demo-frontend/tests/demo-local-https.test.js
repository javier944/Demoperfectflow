import test from "node:test";
import assert from "node:assert/strict";
import webpackConfig from "../webpack.config.cjs";

async function invoke(mode, origin, { address = "192.168.1.20", encrypted = false, method = "GET", url = "/" } = {}) {
    const previous = process.env.DEMO_LOCAL_HTTPS_ORIGIN;
    try {
        if (origin === undefined) delete process.env.DEMO_LOCAL_HTTPS_ORIGIN;
        else process.env.DEMO_LOCAL_HTTPS_ORIGIN = origin;
        const config = await webpackConfig({}, { mode });
        const [middleware] = config.devServer.setupMiddlewares([]);
        const response = { headers: {}, status: null, body: null, next: false,
            setHeader(key, value) { this.headers[key] = value; },
            writeHead(status, headers) { this.status = status; Object.assign(this.headers, headers); },
            end(body) { this.body = body; }
        };
        middleware({ method, url, socket: { remoteAddress: address, encrypted } }, response, () => { response.next = true; });
        return response;
    } finally {
        if (previous === undefined) delete process.env.DEMO_LOCAL_HTTPS_ORIGIN;
        else process.env.DEMO_LOCAL_HTTPS_ORIGIN = previous;
    }
}

const origin = "https://192.168.1.10:5551";
test("HTTP de la red redirige al HTTPS local configurado sin propagar la consulta", async () => {
    const result = await invoke("development", origin, { url: "/?sensible=fixture" });
    assert.equal(result.status, 302);
    assert.equal(result.headers.Location, origin + "/");
    assert.equal(result.next, false);
});
test("No procesa login HTTP desde la red: exige HTTPS", async () => {
    const result = await invoke("development", origin, { method: "POST", url: "/client-api/demo-lab/public/login" });
    assert.equal(result.status, 426);
    assert.equal(JSON.parse(result.body).code, "DEMO_HTTPS_REQUIRED");
    assert.equal(result.next, false);
});
test("Localhost, HTTPS y producción no cambian de enrutamiento", async () => {
    for (const options of [{ address: "127.0.0.1" }, { address: "::1" }, { encrypted: true }]) {
        assert.equal((await invoke("development", origin, options)).next, true);
    }
    assert.equal((await invoke("production", origin)).next, true);
    assert.equal((await invoke("development", undefined)).next, true);
});
test("La redirección no acepta HTTP ni destinos externos", async () => {
    for (const invalid of ["http://192.168.1.10:5551", "https://example.test", origin + "/other"]) {
        await assert.rejects(invoke("development", invalid), /dirección HTTPS privada/);
    }
});
import { createServer } from "node:http";
import { createDemoRequestProxy } from "../src/server/apiProxy.js";

test("El proxy HTTPS del Demo permite todos los portales, sus recursos y cabeceras, sin publicar APIs privadas", async () => {
    const requests = [];
    const backend = createServer((req, res) => {
        requests.push({ url: req.url, authorization: req.headers.authorization });
        res.writeHead(200, {
            "Content-Type": "text/plain",
            "Content-Security-Policy": "frame-ancestors https://192.168.1.10:5551",
            "Permissions-Policy": "camera=(self)",
            "Referrer-Policy": "no-referrer"
        });
        res.end("portal fixture");
    });
    await new Promise(resolve => backend.listen(0, "127.0.0.1", resolve));
    const proxy = createDemoRequestProxy({ PERFECT_FLOW_PORTAL_BACKEND_URL: "http://127.0.0.1:" + backend.address().port });
    const frontend = createServer((req, res) => {
        if (!proxy(req, res, new URL(req.url, "http://localhost"))) {
            res.writeHead(404);
            res.end();
        }
    });
    await new Promise(resolve => frontend.listen(0, "127.0.0.1", resolve));
    const base = "http://127.0.0.1:" + frontend.address().port;
    try {
        for (const path of [
            "/withdrawal/fixture", "/account-verification/fixture", "/withdrawal-api/fixture/state",
            "/account-verification-api/fixture/state", "/withdrawal-assets/index.js", "/withdrawal-liveness-assets/index.js",
            "/identity-liveness/fixture", "/identity-liveness-assets/index.js", "/identity-liveness-api/fixture/state", "/identity-session/fixture", "/identity-session-api/fixture/state", "/identity-session-assets/index.js", "/shared/fixture.js"
        ]) {
            const response = await fetch(base + path, { headers: { Authorization: "Bearer synthetic-fixture" } });
            assert.equal(response.status, 200, path);
            assert.equal(response.headers.get("permissions-policy"), "camera=(self)");
            assert.equal(response.headers.get("content-security-policy"), "frame-ancestors https://192.168.1.10:5551");
            assert.equal(response.headers.get("referrer-policy"), "no-referrer");
            await response.text();
        }
        for (const path of ["/api/v1/withdrawals/session", "/internal/backoffice/secret", "/webhooks/stp/fixture", "/withdrawal-liveness-assets-other/x", "/identity-session-api-other/x"]) {
            assert.equal((await fetch(base + path)).status, 404, path);
        }
        assert.equal(requests.length, 13);
        assert.ok(requests.every(item => item.authorization === "Bearer synthetic-fixture"));
    } finally {
        await new Promise(resolve => frontend.close(resolve));
        await new Promise(resolve => backend.close(resolve));
    }
});
test("Comprime únicamente el recurso público OpenCV a través del proxy móvil", async () => {
    const { gzipSync } = await import("node:zlib");
    const moduleSource = "/* synthetic asset */";
    const seen = [];
    const backend = createServer((req, res) => {
        seen.push([req.url, req.headers["accept-encoding"]]);
        if (req.url === "/shared/opencv-5.0.0.js" && req.headers["accept-encoding"] === "gzip") {
            res.writeHead(200, { "Content-Type":"application/javascript", "Content-Encoding":"gzip", "Vary":"Accept-Encoding" });
            res.end(gzipSync(moduleSource));
        } else {
            res.writeHead(200, { "Content-Type":"application/javascript", "Vary":"Accept-Encoding" });
            res.end(moduleSource);
        }
    });
    await new Promise(resolve => backend.listen(0, "127.0.0.1", resolve));
    const proxy = createDemoRequestProxy({ PERFECT_FLOW_PORTAL_BACKEND_URL: "http://127.0.0.1:" + backend.address().port });
    const frontend = createServer((req, res) => proxy(req, res, new URL(req.url, "http://localhost")));
    await new Promise(resolve => frontend.listen(0, "127.0.0.1", resolve));
    const base = "http://127.0.0.1:" + frontend.address().port;
    try {
        const gzip = await fetch(base + "/shared/opencv-5.0.0.js", { headers: { "Accept-Encoding":"gzip" } });
        assert.equal(gzip.headers.get("content-encoding"), "gzip");
        assert.equal(gzip.headers.get("vary"), "Accept-Encoding");
        assert.equal(gzip.headers.get("content-type"), "application/javascript");
        assert.equal(await gzip.text(), moduleSource);
        const plain = await fetch(base + "/shared/opencv-5.0.0.js", { headers: { "Accept-Encoding":"identity" } });
        assert.equal(plain.headers.get("content-encoding"), null);
        assert.equal(await plain.text(), moduleSource);
        const other = await fetch(base + "/shared/other.js", { headers: { "Accept-Encoding":"gzip" } });
        assert.equal(await other.text(), moduleSource);
        assert.deepEqual(seen, [
            ["/shared/opencv-5.0.0.js", "gzip"],
            ["/shared/opencv-5.0.0.js", "identity"],
            ["/shared/other.js", undefined]
        ]);
    } finally {
        await new Promise(resolve => frontend.close(resolve));
        await new Promise(resolve => backend.close(resolve));
    }
});