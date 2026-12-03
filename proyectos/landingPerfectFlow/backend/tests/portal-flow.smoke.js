import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const enterprise = http.createServer((req, res) => {
    const respond = (status, body) => {
        res.writeHead(status, {
            "Content-Type": "application/json",
        });
        res.end(JSON.stringify(body));
    };
    if (req.url === "/api/enterprise/access/login" && req.method === "POST")
        return respond(200, {
            success: true,
            data: {
                token: "TEST_TOKEN",
                user: {
                    status: "approved",
                },
            },
        });
    if (req.url === "/api/enterprise/access/register" && req.method === "POST")
        return respond(201, {
            success: true,
            message: "Solicitud enviada",
            data: {
                status: "pending",
            },
        });
    if (req.url === "/api/enterprise/access/me" && req.method === "GET")
        return req.headers.authorization === "Bearer TEST_TOKEN"
            ? respond(200, {
                  success: true,
                  code: "ACCESS_GRANTED",
                  data: {
                      id: "test-doc-user",
                      status: "approved",
                  },
              })
            : respond(401, {
                  code: "ACCESS_DENIED",
              });
    return respond(404, {
        code: "MOCK_NOT_FOUND",
    });
});
enterprise.listen(0, "127.0.0.1", async () => {
    process.env.ENTERPRISE_API_URL = `http://127.0.0.1:${enterprise.address().port}`;
    const app = require("../build/app.js").default;
    const server = app.listen(0, "127.0.0.1", async () => {
        const base = `http://127.0.0.1:${server.address().port}`;
        const fetchPage = async (path, opts = {}) =>
            fetch(
                base + path,
                Object.assign(
                    {},
                    {
                        redirect: "manual",
                    },
                    opts,
                ),
            );
        try {
            for (const page of ["/", "/index.html", "/portal.html", "/signup.html"]) {
                const r = await fetchPage(page);
                assert.equal(r.status, 200, page);
                assert.match(r.headers.get("content-type"), /html/, page);
                console.log("OK public", page);
            }
            for (const page of [
                "/documentation.html",
                "/documentation.js",
            ]) {
                const r = await fetchPage(page);
                assert.equal(r.status, 302, page);
                assert.equal(r.headers.get("location"), "/portal.html");
                console.log("OK protected anon", page);
            }
            const reg = await fetchPage("/portal-api/register", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({
                    companyName: "Demo",
                    email: "test@example.test",
                    password: "longtestpassword",
                }),
            });
            assert.equal(reg.status, 201);
            console.log("OK register");
            const login = await fetchPage("/portal-api/login", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({
                    email: "test@example.test",
                    password: "longtestpassword",
                }),
            });
            assert.equal(login.status, 200);
            const cookie = login.headers.get("set-cookie").split(";")[0];
            assert.match(cookie, /pf_docs_session=/);
            console.log("OK login cookie");
            for (const page of [
                "/documentation.html",
                "/documentation.js",
            ]) {
                const r = await fetchPage(page, {
                    headers: {
                        Cookie: cookie,
                    },
                });
                assert.equal(r.status, 200, page);
                console.log("OK protected authorized", page);
            }
            const logout = await fetchPage("/portal-api/logout", {
                method: "POST",
                headers: {
                    Cookie: cookie,
                },
            });
            assert.equal(logout.status, 200);
            assert.match(logout.headers.get("set-cookie"), /Expires=/i);
            console.log("OK logout clears cookie");
            const after = await fetchPage("/documentation.html");
            assert.equal(after.status, 302);
            console.log("OK protected after logout");
        } catch (e) {
            console.error(e);
            process.exitCode = 1;
        } finally {
            server.close();
            enterprise.close();
        }
    });
});
