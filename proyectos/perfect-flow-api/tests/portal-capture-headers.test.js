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

test("Solo retiro habilita la conexión de captura AWS a la región configurada y sin eval general", () => {
    const previous = process.env.AWS_REKOGNITION_LIVENESS_REGION;
    const headers = new Map();
    const res = { setHeader: (key, value) => headers.set(key, value), getHeader: key => headers.get(key) };
    try {
        process.env.AWS_REKOGNITION_LIVENESS_REGION = "us-east-1";
        securityHeaders({}, res, () => {});
        const standard = headers.get("Content-Security-Policy");
        assert.ok(!standard.includes("amazonaws.com"));
        assert.ok(!standard.includes("wasm-unsafe-eval"));
        allowWithdrawalCapture({}, res, () => {});
        const capture = headers.get("Content-Security-Policy");
        assert.match(capture, /wss:\/\/streaming-rekognition\.us-east-1\.amazonaws\.com/);
        assert.match(capture, /https:\/\/cdn\.liveness\.rekognition\.amazonaws\.com/);
        assert.match(capture, /script-src 'self' 'wasm-unsafe-eval'/);
        assert.doesNotMatch(capture, /script-src[^;]*'unsafe-(?:inline|eval)'/);
        assert.doesNotMatch(capture, /connect-src[^;]*(?:\*|amazonaws\.com\s+https:\/\/\S+us-east-2)/);
        assert.match(capture, /style-src 'self';/);
        assert.match(capture, /worker-src 'self' blob:/);
        process.env.AWS_REKOGNITION_LIVENESS_REGION = "us-east-1; connect-src *";
        securityHeaders({}, res, () => {});
        allowWithdrawalCapture({}, res, () => {});
        assert.doesNotMatch(headers.get("Content-Security-Policy"), /amazonaws\.com|connect-src \*|script-src[^;]*'unsafe-eval'/);
        assert.match(headers.get("Content-Security-Policy"), /script-src 'self' 'wasm-unsafe-eval'/);
    } finally {
        if (previous === undefined) delete process.env.AWS_REKOGNITION_LIVENESS_REGION;
        else process.env.AWS_REKOGNITION_LIVENESS_REGION = previous;
    }
});
