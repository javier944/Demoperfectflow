/** Pruebas de integración Demo backend (#21): validación de portalUrl y proxies de sesión compuesta de identidad. */
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createDemoIdentityHandlers } from "../src/controllers/demoStandaloneIdentity.controller.js";

const mockRes = () => {
    const res = {
        statusCode: 200,
        headers: {},
        body: null,
        setHeader(k, v) { this.headers[k] = v; },
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; }
    };
    return res;
};

const makeReq = (body = {}, params = {}, headers = {}) => ({
    method: "POST",
    body,
    params,
    demoPortalOperatorId: "demo-op-1",
    get(name) {
        const lower = name.toLowerCase();
        const found = Object.entries(headers).find(([k]) => k.toLowerCase() === lower);
        return found ? found[1] : undefined;
    }
});

test("Demo backend acepta portalUrl válido de sesión compuesta y rechaza enlaces alterados (502 INVALID_CAPTURE_URL)", async () => {
    const sid = randomUUID();
    const validToken = "c".repeat(64);
    const okHandlers = createDemoIdentityHandlers({
        customer: () => ({ websiteUsernameId: "demo-user-1" }),
        send: async () => ({
            status: 201,
            headers: new Headers(),
            data: {
                success: true,
                code: "IDENTITY_SESSION_CREATED",
                data: {
                    sessionId: sid,
                    websiteUsernameId: "demo-user-1",
                    status: "open",
                    portalUrl: `https://api.perfectflow.test/identity-session/${sid}#token=${validToken}`
                }
            }
        })
    });

    const reqOk = makeReq(
        { requiredServices: ["ine_ocr_front", "curp_renapo"], reuseValidSteps: true },
        {},
        { "X-Demo-Context": "ctx-1", "Idempotency-Key": "demo-sess-key-001" }
    );
    const resOk = mockRes();
    await okHandlers.createIdentitySession(reqOk, resOk);
    assert.equal(resOk.statusCode, 201);
    assert.equal(resOk.body.data.sessionId, sid);
    assert.ok(resOk.body.data.portalUrl.includes(`/identity-session/${sid}#token=`));

    // Enlace malicioso/no autorizado -> 502 INVALID_CAPTURE_URL.
    const badHandlers = createDemoIdentityHandlers({
        customer: () => ({ websiteUsernameId: "demo-user-1" }),
        send: async () => ({
            status: 201,
            headers: new Headers(),
            data: {
                success: true,
                code: "IDENTITY_SESSION_CREATED",
                data: {
                    sessionId: sid,
                    websiteUsernameId: "demo-user-1",
                    status: "open",
                    portalUrl: `https://evil.example/phish/${sid}#token=${validToken}`
                }
            }
        })
    });
    const resBad = mockRes();
    await badHandlers.createIdentitySession(reqOk, resBad);
    assert.equal(resBad.statusCode, 502);
    assert.equal(resBad.body.code, "INVALID_CAPTURE_URL");

    // GET sesión valida aislamiento de cliente y portalUrl.
    const reqGet = { ...makeReq({}, { sessionId: sid }, { "X-Demo-Context": "ctx-1" }), method: "GET" };
    const getHandlers = createDemoIdentityHandlers({
        customer: () => ({ websiteUsernameId: "demo-user-1" }),
        send: async () => ({
            status: 200,
            headers: new Headers(),
            data: {
                success: true,
                data: {
                    sessionId: sid,
                    websiteUsernameId: "other-user-2",
                    status: "open"
                }
            }
        })
    });
    const resIso = mockRes();
    await getHandlers.getIdentitySession(reqGet, resIso);
    assert.equal(resIso.statusCode, 404);
    assert.equal(resIso.body.code, "IDENTITY_SESSION_NOT_FOUND");
});
