import test from "node:test";
import assert from "node:assert/strict";
import { securityHeaders, allowWithdrawalCapture } from "../src/middlewares/http.middleware.js";

test("Only withdrawal portal delegates camera and iframe to the approved provider origins", () => {
    const headers = new Map();
    const res = { setHeader: (key, value) => headers.set(key, value), getHeader: key => headers.get(key) };
    securityHeaders({}, res, () => {});
    assert.ok(!headers.get("Content-Security-Policy").includes("validacionidentidad.com"));
    assert.equal(headers.get("Permissions-Policy"), undefined);
    allowWithdrawalCapture({}, res, () => {});
    const csp = headers.get("Content-Security-Policy");
    assert.ok(csp.includes("frame-src https://validacionidentidad.com https://kyc.verificamex.com"));
    assert.ok(csp.includes("frame-ancestors 'none'"));
    assert.ok(csp.includes("script-src 'self'"));
    assert.match(headers.get("Permissions-Policy"), /camera=\(self "https:\/\/validacionidentidad\.com" "https:\/\/kyc\.verificamex\.com"\)/);
    assert.ok(!headers.get("Permissions-Policy").includes("*"));
});
