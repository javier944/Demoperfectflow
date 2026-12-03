import test from "node:test";
import assert from "node:assert/strict";
import { limitAccess } from "../src/middlewares/portalAccess.middleware.js";

test("el acceso conserva su límite y comunica el tiempo de espera", () => {
    let accepted = 0;
    const request = { ip: "fixture-portal-rate-limit" };
    const response = {
        headers: {},
        set(name, value) { this.headers[name] = value; return this; },
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; }
    };
    for (let index = 0; index < 16; index++) {
        limitAccess(request, response, () => accepted++);
    }
    assert.equal(accepted, 15);
    assert.equal(response.statusCode, 429);
    assert.equal(response.body.code, "RATE_LIMITED");
    assert.ok(Number(response.headers["Retry-After"]) > 0);
});