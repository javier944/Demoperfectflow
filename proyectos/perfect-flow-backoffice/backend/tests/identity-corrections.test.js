/** Pruebas unitarias y de permisos para revisión de correcciones de identidad en Backoffice con aserción firmada. */
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { signOperatorAssertion, resolveOperatorAssertionSecret, OPERATOR_ASSERTION_HEADER } from "../src/utils/operatorAssertion.js";
import { listIdentityCorrections, getIdentityCorrection, getIdentityCorrectionEvidence, decideIdentityCorrection } from "../src/controllers/identityCorrections.controller.js";
import operationsRoutes from "../src/routes/operations.routes.js";
import { ROLES } from "../src/config/roles.js";
import AdminAuditLog from "../src/models/AdminAuditLog.js";

const BRIDGE_SECRET = "b".repeat(64);
const JWT_SECRET = "j".repeat(64);
const OPERATOR_SECRET = "o".repeat(64);
const CORRECTION_ID = "11111111-2222-4333-8444-555555555555";
const FINGERPRINT = "a".repeat(64);

const mockRes = () => {
    const res = {
        statusCode: 200,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; }
    };
    return res;
};

test("signOperatorAssertion exige secreto independiente y firma HMAC-SHA256 compatible con API", () => {
    assert.throws(
        () => resolveOperatorAssertionSecret({ PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET: "" }),
        err => err.code === "OPERATOR_ASSERTION_NOT_CONFIGURED" && err.status === 503
    );
    assert.throws(
        () => resolveOperatorAssertionSecret({
            PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET: BRIDGE_SECRET,
            BACKOFFICE_CLIENT_BRIDGE_SECRET: BRIDGE_SECRET
        }),
        err => err.code === "OPERATOR_ASSERTION_NOT_CONFIGURED" && err.status === 503
    );
    assert.throws(
        () => resolveOperatorAssertionSecret({
            PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET: JWT_SECRET,
            BACKOFFICE_JWT_SECRET: JWT_SECRET
        }),
        err => err.code === "OPERATOR_ASSERTION_NOT_CONFIGURED" && err.status === 503
    );

    const token = signOperatorAssertion({
        clientId: "tenant-1",
        operatorId: "admin.uno",
        operatorRole: "superadmin",
        action: "identity_correction_decision",
        targetId: CORRECTION_ID
    }, {
        PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET: OPERATOR_SECRET,
        BACKOFFICE_CLIENT_BRIDGE_SECRET: BRIDGE_SECRET,
        BACKOFFICE_JWT_SECRET: JWT_SECRET
    });

    const [encoded, sig] = token.split(".");
    const expectedSig = createHmac("sha256", OPERATOR_SECRET).update(encoded).digest("base64url");
    assert.equal(sig, expectedSig);
    const decoded = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    assert.equal(decoded.clientId, "tenant-1");
    assert.equal(decoded.operatorId, "admin.uno");
    assert.equal(decoded.operatorRole, "superadmin");
    assert.equal(decoded.action, "identity_correction_decision");
    assert.equal(decoded.targetId, CORRECTION_ID);
});

test("Rutas de correcciones de identidad en Backoffice alinean roles sin ampliar privilegios", () => {
    const findRoute = (method, path) => operationsRoutes.stack.find(
        layer => layer.route?.path === path && layer.route.methods?.[method]
    );
    const listLayer = findRoute("get", "/api/identity-corrections");
    const detailLayer = findRoute("get", "/api/identity-corrections/:correctionId");
    const evidenceLayer = findRoute("get", "/api/identity-corrections/:correctionId/evidence");
    const decideLayer = findRoute("patch", "/api/identity-corrections/:correctionId/decision");
    assert.ok(listLayer && detailLayer && evidenceLayer && decideLayer);

    const checkAccess = (layer, role) => {
        const mw = layer.route.stack[0].handle;
        let allowed = false;
        const res = mockRes();
        mw({ user: { role, username: "op-test" }, requestId: "r1" }, res, () => { allowed = true; });
        return { allowed, status: res.statusCode };
    };

    // Lectura: admin, superadmin, auditor únicamente.
    for (const r of [ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.AUDITOR]) {
        assert.equal(checkAccess(listLayer, r).allowed, true, `GET list debe permitir ${r}`);
        assert.equal(checkAccess(detailLayer, r).allowed, true, `GET detail debe permitir ${r}`);
    }
    for (const r of [ROLES.MODERATOR, ROLES.USER, ROLES.MARKETING, ROLES.SYSTEMS]) {
        assert.equal(checkAccess(listLayer, r).allowed, false, `GET list debe bloquear ${r}`);
        assert.equal(checkAccess(listLayer, r).status, 403);
    }

    // Decisión: exclusivamente admin y superadmin; auditor y demás roles -> 403.
    for (const r of [ROLES.ADMIN, ROLES.SUPERADMIN]) {
        assert.equal(checkAccess(decideLayer, r).allowed, true, `PATCH decision debe permitir ${r}`);
    }
    for (const r of [ROLES.AUDITOR, ROLES.MODERATOR, ROLES.USER, ROLES.MARKETING, ROLES.SYSTEMS]) {
        assert.equal(checkAccess(decideLayer, r).allowed, false, `PATCH decision debe bloquear ${r}`);
        assert.equal(checkAccess(decideLayer, r).status, 403);
    }

    // Aislamiento de facturación interna: Backoffice jamás expone rutas de costos internos de proveedores ni márgenes de Enterprise.
    const routePaths = operationsRoutes.stack.map(layer => layer.route?.path).filter(Boolean);
    assert.equal(routePaths.some(p => /provider-cost|provider-rate|margin/i.test(p)), false);
});

test("decideIdentityCorrection firma la aserción con req.user, rechaza campos no permitidos y propaga la decisión al API", async () => {
    const prevEnv = {
        BACKOFFICE_CLIENT_ID: process.env.BACKOFFICE_CLIENT_ID,
        BACKOFFICE_CLIENT_BRIDGE_SECRET: process.env.BACKOFFICE_CLIENT_BRIDGE_SECRET,
        PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET: process.env.PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET,
        PERFECT_FLOW_INTERNAL_URL: process.env.PERFECT_FLOW_INTERNAL_URL
    };
    process.env.BACKOFFICE_CLIENT_ID = "tenant-bo";
    process.env.BACKOFFICE_CLIENT_BRIDGE_SECRET = BRIDGE_SECRET;
    process.env.PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET = OPERATOR_SECRET;
    process.env.PERFECT_FLOW_INTERNAL_URL = "http://127.0.0.1:4999";

    const originalFetch = globalThis.fetch;
    const originalAuditCreate = AdminAuditLog.create;
    const auditEntries = [];
    AdminAuditLog.create = async doc => { auditEntries.push(doc); return doc; };
    let captured = null;
    globalThis.fetch = async (url, options) => {
        captured = { url: String(url), options };
        return new Response(JSON.stringify({
            success: true,
            code: "IDENTITY_CORRECTION_APPLIED",
            message: "Aplicada.",
            data: { correction: { status: "applied" }, accountEligible: true, checkStatus: "verified" }
        }), { status: 200, headers: { "Content-Type": "application/json" } });
    };

    try {
        // Rechaza campos de suplantación como operatorId en el body del navegador.
        const spoofRes = mockRes();
        await decideIdentityCorrection({
            params: { correctionId: CORRECTION_ID },
            user: { username: "real.admin", role: "admin" },
            body: {
                decision: "approve",
                operatorId: "fake.admin",
                reason: "Intento de suplantación de operador.",
                expectedProfileVersion: 0,
                expectedProfileFingerprint: FINGERPRINT
            },
            requestId: "req-spoof"
        }, spoofRes);
        assert.equal(spoofRes.statusCode, 400);
        assert.equal(spoofRes.body.code, "INVALID_CORRECTION_DECISION_BODY");
        assert.equal(captured, null);

        // Solicitud válida firma X-Backoffice-Operator-Assertion con ID estable de req.user y conserva nombre aparte.
        const okRes = mockRes();
        await decideIdentityCorrection({
            params: { correctionId: CORRECTION_ID },
            user: { id: "op-id-42", username: "real.admin", role: "superadmin" },
            ip: "127.0.0.1",
            get: () => "",
            body: {
                decision: "approve",
                reason: "Confirmado con evidencia documental oficial INE y RENAPO.",
                expectedProfileVersion: 0,
                expectedProfileFingerprint: FINGERPRINT
            },
            requestId: "req-ok"
        }, okRes);
        assert.equal(okRes.statusCode, 200);
        assert.equal(okRes.body.data.auditStatus, "recorded");
        assert.ok(captured);
        assert.equal(captured.url, `http://127.0.0.1:4999/internal/backoffice/identity-corrections/${CORRECTION_ID}/decision`);
        assert.equal(captured.options.headers["X-Backoffice-Secret"], BRIDGE_SECRET);
        assert.equal(captured.options.headers["X-Backoffice-Client-Id"], "tenant-bo");
        const headerToken = captured.options.headers[OPERATOR_ASSERTION_HEADER];
        assert.ok(headerToken && headerToken.includes("."));
        const payload = JSON.parse(Buffer.from(headerToken.split(".")[0], "base64url").toString("utf8"));
        assert.equal(payload.operatorId, "op-id-42");
        assert.equal(payload.operatorRole, "superadmin");
        assert.equal(payload.targetId, CORRECTION_ID);
        assert.equal(payload.clientId, "tenant-bo");

        const sentBody = JSON.parse(captured.options.body);
        assert.equal(sentBody.operatorId, "op-id-42");
        assert.equal(sentBody.operatorRole, "superadmin");
        assert.equal(auditEntries.length, 1);
        assert.equal(auditEntries[0].action, "identity_correction_approved");
        assert.equal(auditEntries[0].details.operatorId, "op-id-42");
        assert.equal(auditEntries[0].details.operatorName, "real.admin");

        // Fallo parcial de bitácora local tras confirmación de API: conserva resultado 200 y marca pending_reconciliation sin inducir reintento.
        AdminAuditLog.create = async () => { throw new Error("LocalAuditDbUnavailable"); };
        const partialRes = mockRes();
        await decideIdentityCorrection({
            params: { correctionId: CORRECTION_ID },
            user: { id: "op-id-42", username: "real.admin", role: "admin" },
            ip: "127.0.0.1",
            get: () => "",
            body: {
                decision: "reject",
                reason: "Rechazado por falta de corroboración oficial suficiente.",
                expectedProfileVersion: 0,
                expectedProfileFingerprint: FINGERPRINT
            },
            requestId: "req-partial"
        }, partialRes);
        assert.equal(partialRes.statusCode, 200);
        assert.equal(partialRes.body.success, true);
        assert.equal(partialRes.body.data.auditStatus, "pending_reconciliation");
        assert.match(partialRes.body.message, /pendiente de conciliación/i);

        // Consulta autorizada de evidencia
        const evRes = mockRes();
        await getIdentityCorrectionEvidence({ params: { correctionId: CORRECTION_ID }, requestId: "req-ev" }, evRes);
        assert.equal(evRes.statusCode, 200);
        assert.equal(captured.url, `http://127.0.0.1:4999/internal/backoffice/identity-corrections/${CORRECTION_ID}/evidence`);

        // Validaciones de listado/detalle.
        const badListRes = mockRes();
        await listIdentityCorrections({ query: { status: "invalid" }, requestId: "r-list" }, badListRes);
        assert.equal(badListRes.statusCode, 400);
        const badDetailRes = mockRes();
        await getIdentityCorrection({ params: { correctionId: "not-a-uuid" }, requestId: "r-det" }, badDetailRes);
        assert.equal(badDetailRes.statusCode, 400);
    } finally {
        globalThis.fetch = originalFetch;
        AdminAuditLog.create = originalAuditCreate;
        for (const [k, v] of Object.entries(prevEnv)) {
            if (v === undefined) delete process.env[k]; else process.env[k] = v;
        }
    }
});
