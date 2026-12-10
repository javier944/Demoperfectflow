/** Pruebas integrales de revisión oficial no concluyente, Backoffice autorizado, concurrencia y aislamiento de correcciones de identidad. */
import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { randomUUID, createHash } from "node:crypto";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import WithdrawalTransaction from "../src/models/WithdrawalTransaction.js";
import IdentityCorrection from "../src/models/IdentityCorrection.js";
import WithdrawalIdentityCheck from "../src/models/WithdrawalIdentityCheck.js";
import FiscalRfcValidation from "../src/models/FiscalRfcValidation.js";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import StandaloneIdentityServicePolicy from "../src/models/StandaloneIdentityServicePolicy.js";
import RiskAlert from "../src/models/RiskAlert.js";
import PldAudit from "../src/models/PldAudit.js";
import BackofficeBridgeCredential from "../src/models/BackofficeBridgeCredential.js";
import { defaultRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { defaultStandaloneIdentityServices } from "../src/services/standaloneIdentityPolicy.service.js";
import { generarRfc } from "../src/services/rfc.service.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { seedMerchant, authorizeProcessor } from "./helpers/authFixtures.js";
import { withProfileContactFixture } from "./helpers/profileFixtures.js";
import { OPERATOR_ASSERTION_HEADER, signBackofficeOperatorAssertion } from "../src/utils/backofficeOperatorAssertion.js";

const JPEG = { mimeType: "image/jpeg", base64: Buffer.from("ffd8ffe000104a4649460001ffd9", "hex").toString("base64") };
const CLABE = "721180100045293748";
const EVIDENCE_KEY = "a".repeat(64);
const BACKOFFICE_SECRET = "b".repeat(64);
const OPERATOR_SECRET = "d".repeat(64);

async function startHarness({ providerHandler }) {
    const env = {
        PLD_IDENTITY_ENABLED: "false",
        IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY,
        PLD_EVIDENCE_KEY: "c".repeat(64),
        VERIFICAMEX_API_KEY: "synthetic-not-real",
        PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET: BACKOFFICE_SECRET,
        PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET: OPERATOR_SECRET,
        NODE_ENV: "test",
        PERFECT_FLOW_ENABLE_POLLING: "false"
    };
    const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
    const prevUrl = process.env.PERFECT_FLOW_PUBLIC_URL;
    Object.assign(process.env, env);
    const app = (await import("../src/app.js")).default;
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const base = "http://127.0.0.1:" + server.address().port;
    process.env.PERFECT_FLOW_PUBLIC_URL = base;

    const originalFetch = globalThis.fetch;
    const providerCalls = [];
    globalThis.fetch = async (input, options) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.hostname === "api.verificamex.com") {
            const parsedBody = options?.body ? JSON.parse(options.body) : null;
            providerCalls.push({ pathname: url.pathname, method: options?.method || "GET", body: parsedBody });
            return providerHandler(url.pathname, parsedBody, options);
        }
        return originalFetch(input, options);
    };

    const seedBridgeKey = async (clientId, keyValue) => {
        await BackofficeBridgeCredential.create({
            clientId,
            secretHash: createHash("sha256").update(keyValue).digest("hex"),
            lastFour: keyValue.slice(-4),
            active: true,
            updatedBy: "fixture-infra",
            updatedAt: new Date()
        });
    };

    const apiRequest = async (clientId, apiKey, path, body, idempotencyKey) => {
        const response = await originalFetch(base + path, {
            method: body === undefined ? "GET" : "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Client-Id": clientId,
                "X-API-Key": apiKey,
                ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {})
            },
            ...(body === undefined ? {} : { body: JSON.stringify(withProfileContactFixture(path, body)) })
        });
        return { status: response.status, data: await response.json() };
    };

    const backofficeRequest = async ({
        method = "GET",
        path,
        body,
        bridgeClientId = null,
        bridgeKey = null,
        infraSecret = null,
        operatorAssertion = undefined,
        omitOperatorAssertion = false
    }) => {
        const headers = { "Content-Type": "application/json" };
        if (bridgeKey) {
            headers["X-Backoffice-Secret"] = bridgeKey;
            if (bridgeClientId) headers["X-Backoffice-Client-Id"] = bridgeClientId;
        }
        if (infraSecret) headers["X-Backoffice-Secret"] = infraSecret;
        if (operatorAssertion !== undefined) {
            if (operatorAssertion) headers[OPERATOR_ASSERTION_HEADER] = operatorAssertion;
        } else if (!omitOperatorAssertion && method === "PATCH" && bridgeClientId && body?.operatorId && body?.operatorRole) {
            const match = /^\/identity-corrections\/([^/]+)\/decision$/.exec(path);
            if (match) {
                headers[OPERATOR_ASSERTION_HEADER] = signBackofficeOperatorAssertion({
                    clientId: bridgeClientId,
                    operatorId: body.operatorId,
                    operatorRole: body.operatorRole,
                    action: "identity_correction_decision",
                    targetId: match[1]
                }, OPERATOR_SECRET);
            }
        }
        const response = await originalFetch(base + "/internal/backoffice" + path, {
            method,
            headers,
            ...(body === undefined ? {} : { body: JSON.stringify(body) })
        });
        return { status: response.status, data: await response.json() };
    };

    const configureIdentityServices = async (clientId, enabledIds, { identityMatchMode = "balanced" } = {}) => {
        const services = defaultStandaloneIdentityServices();
        for (const id of enabledIds) {
            services[id] = { enabled: true, primaryProvider: "verificamex", fallbackProvider: null, timeoutSeconds: 20 };
        }
        await StandaloneIdentityServicePolicy.create({
            clientId, version: 1, services, changeId: randomUUID(), payloadHash: "fixture-policy-" + clientId,
            actor: { userId: "fixture", role: "admin" }, reason: "Política sintética de identidad", changedAt: new Date()
        });
        await MerchantRiskPolicy.create({
            clientId, version: 1, updatedBy: "fixture",
            settings: {
                ...defaultRiskPolicy(),
                pldEnabled: false,
                identityMatchMode,
                withdrawalIdentityEnabled: true,
                withdrawalIdentityServices: Object.fromEntries(enabledIds.map(id => [id, true])),
                withdrawalIdentityNumber: 1,
                withdrawalIdentityValidityDays: 0
            }
        });
    };

    const cleanup = async () => {
        globalThis.fetch = originalFetch;
        await new Promise(resolve => server.close(resolve));
        memory.restore();
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        if (prevUrl === undefined) delete process.env.PERFECT_FLOW_PUBLIC_URL;
        else process.env.PERFECT_FLOW_PUBLIC_URL = prevUrl;
    };

    return { apiRequest, backofficeRequest, seedBridgeKey, configureIdentityServices, providerCalls, cleanup };
}

function standardOfficialProvider({
    name = "JAVIER ANTONIO", father = "BENITEZ", mother = "ISLAS", dob = "15/05/1990",
    curp = "BEIJ900515HDFNLS09", expiry = "31/12/2032", cic = "123456789", idCiudadano = "987654321",
    ineValid = true, renapoValid = true, throwOnOfficial = null
} = {}) {
    return async (pathname, body) => {
        const json = (payload, status = 200) => new Response(JSON.stringify(payload), {
            status, headers: { "Content-Type": "application/json" }
        });
        if (pathname === "/identity/v1/ocr/obverse") {
            const fields = { Name: name, FatherSurname: father, MotherSurname: mother, DateOfBirth: dob, PersonalNumber: curp, DateOfExpiry: expiry };
            return json({
                data: {
                    object: "obverse_ocr_readings",
                    parse_ocr: Object.entries(fields).map(([type, value]) => ({ type, value, source: "OCR" }))
                }
            });
        }
        if (pathname === "/identity/v1/ocr/reverse") {
            return json({
                data: {
                    object: "mrz_identifications",
                    mrz: { doc_number: cic, first_optional: `<<1234${idCiudadano}` }
                }
            });
        }
        if (pathname === "/identity/v1/scraping/ine") {
            if (throwOnOfficial === "ine_nominal") return json({ error: "unavailable" }, 503);
            return json({
                data: {
                    object: "ine_validations",
                    status: ineValid,
                    ineNominalList: { status: ineValid, maintenance: false, data: ineValid ? { CIC: body.cic } : null }
                }
            });
        }
        if (pathname === "/identity/v1/scraping/renapo") {
            if (throwOnOfficial === "curp_renapo") return json({ error: "unavailable" }, 503);
            const record = { curp, nombres: name, primerApellido: father, segundoApellido: mother, fechaNacimiento: dob };
            return json({
                data: {
                    object: "citizeninformations",
                    citizen: { status: true, codigo: 0, registros: renapoValid ? [record] : [] }
                }
            });
        }
        return json({ error: "unexpected_endpoint" }, 404);
    };
}

test("5. Proveedor oficial no configurado, falla técnica o no concluyente dejan pending_review sin inventar cobertura ni alterar el perfil", async () => {
    const apiKey = "api-key-off-1";
    let mode = "unconfigured";
    const h = await startHarness({
        providerHandler: (pathname, body) => {
            if (mode === "ine_false") return standardOfficialProvider({ ineValid: false })(pathname, body);
            if (mode === "renapo_503") return standardOfficialProvider({ throwOnOfficial: "curp_renapo" })(pathname, body);
            return standardOfficialProvider()(pathname, body);
        }
    });
    const runCase = async (clientId, userId, services) => {
        await seedMerchant(clientId, apiKey);
        await authorizeProcessor(clientId, "configured-processor");
        await h.configureIdentityServices(clientId, services);
        await h.apiRequest(clientId, apiKey, "/api/v1/rfc/profile", {
            clientId, websiteUsernameId: userId, customerName: "JAVIER ANTONIO BENITEZ ISAS", phone: "+12025550123", email: userId + "@example.test",
            nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISAS", fechaNacimiento: "1990-05-15",
            webSiteKycStatus: "verified", kycProvider: "sumsub", kycReferenceId: "kyc-" + userId
        });
        const bank = {
            clientId, websiteUsernameId: userId, customerName: "JAVIER ANTONIO BENITEZ ISAS", beneficiaryName: "JAVIER ANTONIO BENITEZ ISLAS",
            transactionId: "dep-" + userId, paymentProcessor: "configured-processor", amount: 500, clabe: CLABE, confirmedData: true
        };
        await h.apiRequest(clientId, apiKey, "/api/v1/deposits", bank);
        await h.apiRequest(clientId, apiKey, "/api/v1/accounts/verified", bank);
        const opened = await h.apiRequest(clientId, apiKey, "/api/v1/withdrawals/session", {
            clientId, websiteUsernameId: userId, customerName: "JAVIER ANTONIO BENITEZ ISAS", withdrawalAmount: 100, currency: "MXN"
        }, "wd-" + userId);
        const portal = "/withdrawal-api/" + (opened.data.portalKey || opened.data.sessionId);
        const st = await h.apiRequest(clientId, apiKey, portal + "/state");
        const cand = st.data.reviews.find(r => r.canCollectIdentityEvidence);
        await h.apiRequest(clientId, apiKey, portal + "/name-review/start", { verificationId: cand.reviewVerificationId });
        await h.apiRequest(clientId, apiKey, portal + "/identity-check/document", { side: "front", image: JPEG, consent: true });
        const result = await h.apiRequest(clientId, apiKey, portal + "/identity-check/document", { side: "back", image: JPEG, consent: true });
        return { ...result, portal };
    };
    try {
        // 5A: Solo 2 OCR sin INE nominal ni RENAPO -> nameReviewOnly JAMÁS aprueba automáticamente.
        mode = "unconfigured";
        const r1 = await runCase("off-unconf", "u-1", ["ine_ocr_front", "ine_ocr_back"]);
        assert.equal(r1.status, 200);
        assert.equal(r1.data.data.status, "review");
        assert.equal(r1.data.data.ready, false);
        assert.equal(r1.data.data.reviewReason, "OFFICIAL_VALIDATION_REQUIRED");
        assert.equal(r1.data.data.nextAction, "VERIFY_OFFICIAL_IDENTITY");
        assert.equal(r1.data.data.officialChecksIncluded, false);
        const callsBeforeLegacyState = h.providerCalls.length;
        await WithdrawalIdentityCheck.updateOne({ clientId: "off-unconf" }, { $set: { reason: "NAME_REVIEW_EVIDENCE_READY" } });
        const legacyState = await h.apiRequest("off-unconf", apiKey, r1.portal + "/state");
        assert.equal(legacyState.data.identityCheck.reviewReason, "OFFICIAL_VALIDATION_REQUIRED");
        assert.equal(h.providerCalls.length, callsBeforeLegacyState);
        assert.equal((await WithdrawalProfile.findOne({ clientId: "off-unconf" }).lean()).fiscalIdentity.apellidoMaterno, "ISAS");
        assert.equal((await IdentityCorrection.findOne({ clientId: "off-unconf" }).lean()).status, "pending_review");

        // 5B: INE nominal devuelve valid: false -> revisión, perfil intacto.
        mode = "ine_false";
        const r2 = await runCase("off-ine-false", "u-2", ["ine_ocr_front", "ine_ocr_back", "ine_nominal", "curp_renapo"]);
        assert.equal(r2.status, 200);
        assert.equal(r2.data.data.status, "review");
        assert.equal(r2.data.data.reviewReason, "INE_NOMINAL_REVIEW");
        assert.equal((await WithdrawalProfile.findOne({ clientId: "off-ine-false" }).lean()).fiscalIdentity.apellidoMaterno, "ISAS");
        assert.equal((await IdentityCorrection.findOne({ clientId: "off-ine-false" }).lean()).status, "pending_review");

        // 5C: RENAPO falla con 503 -> unavailable + propuesta en pending_review, perfil intacto.
        mode = "renapo_503";
        const r3 = await runCase("off-renapo-503", "u-3", ["ine_ocr_front", "ine_ocr_back", "ine_nominal", "curp_renapo"]);
        assert.equal(r3.status, 200);
        assert.equal(r3.data.data.status, "unavailable");
        assert.equal((await WithdrawalProfile.findOne({ clientId: "off-renapo-503" }).lean()).fiscalIdentity.apellidoMaterno, "ISAS");
        assert.equal((await IdentityCorrection.findOne({ clientId: "off-renapo-503" }).lean()).status, "pending_review");

    } finally {
        await h.cleanup();
    }
});

test("6. Backoffice autorizado: aprobar, rechazar, concurrencia 409, datos obsoletos, rol prohibido, demo_simulation y aislamiento entre comercios", async () => {
    const clientA = "bo-client-a";
    const clientB = "bo-client-b";
    const sharedUser = "same-player-id";
    const apiKeyA = "api-key-bo-a";
    const apiKeyB = "api-key-bo-b";
    const bridgeKeyA = "1".repeat(64);
    const bridgeKeyB = "2".repeat(64);
    const h = await startHarness({ providerHandler: standardOfficialProvider() });

    const createPendingReviewProposal = async (clientId, apiKey, userId, { kycProvider = "sumsub", bankName = "JAVIER ANTONIO BENITEZ ISLAS", withSatRfc = false } = {}) => {
        await seedMerchant(clientId, apiKey);
        await authorizeProcessor(clientId, "configured-processor");
        await h.configureIdentityServices(clientId, ["ine_ocr_front", "ine_ocr_back"]);
        await h.apiRequest(clientId, apiKey, "/api/v1/rfc/profile", {
            clientId, websiteUsernameId: userId, customerName: "JAVIER ANTONIO BENITEZ ISAS", phone: "+12025550123", email: userId + "@example.test",
            nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISAS", fechaNacimiento: "1990-05-15",
            webSiteKycStatus: "verified", kycProvider: "sumsub", kycReferenceId: "kyc-" + clientId + "-" + userId
        });

        let satDoc = null;
        if (withSatRfc) {
            const oldRfc = generarRfc({ nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISAS", fechaNacimiento: "1990-05-15" }).rfc;
            satDoc = await FiscalRfcValidation.create({
                clientId, websiteUsernameId: userId, sessionId: "old-sess", kycReferenceId: "kyc-" + clientId + "-" + userId,
                verificationId: "0".repeat(24), rfc: oldRfc, status: "verified", provider: "verificamex_sat",
                satValid: true, nameMatch: true, birthDateMatch: true, registeredName: "JAVIER ANTONIO BENITEZ ISAS", checkedAt: new Date()
            });
            await WithdrawalProfile.updateOne({ clientId, websiteUsernameId: userId }, {
                $set: {
                    "fiscalIdentity.rfc": oldRfc, "fiscalIdentity.suppliedRfc": oldRfc,
                    "fiscalIdentity.rfcSource": "sat_provider", "fiscalIdentity.status": "confirmed",
                    "fiscalIdentity.satValidationId": String(satDoc._id), "fiscalIdentity.satVerifiedAt": new Date()
                }
            });
        }
        const bank = {
            clientId, websiteUsernameId: userId, customerName: "JAVIER ANTONIO BENITEZ ISAS", beneficiaryName: bankName,
            transactionId: "dep-" + clientId + "-" + userId, paymentProcessor: "configured-processor", amount: 500, clabe: CLABE, confirmedData: true
        };
        await h.apiRequest(clientId, apiKey, "/api/v1/deposits", bank);
        await h.apiRequest(clientId, apiKey, "/api/v1/accounts/verified", bank);
        const opened = await h.apiRequest(clientId, apiKey, "/api/v1/withdrawals/session", {
            clientId, websiteUsernameId: userId, customerName: "JAVIER ANTONIO BENITEZ ISAS", withdrawalAmount: 100, currency: "MXN"
        }, "wd-" + clientId + "-" + userId);
        const portal = "/withdrawal-api/" + (opened.data.portalKey || opened.data.sessionId);
        const st = await h.apiRequest(clientId, apiKey, portal + "/state");
        const cand = st.data.reviews.find(r => r.canCollectIdentityEvidence);
        await h.apiRequest(clientId, apiKey, portal + "/name-review/start", { verificationId: cand.reviewVerificationId });
        const f = await h.apiRequest(clientId, apiKey, portal + "/identity-check/document", { side: "front", image: JPEG, consent: true });
        assert.equal(f.status, 200);
        const b = await h.apiRequest(clientId, apiKey, portal + "/identity-check/document", { side: "back", image: JPEG, consent: true });
        assert.equal(b.status, 200);
        const proposal = await IdentityCorrection.findOne({ clientId, websiteUsernameId: userId }).lean();
        assert.equal(proposal.status, "pending_review");
        // Representa una propuesta histórica que ya existía antes del cambio real-only.
        if (kycProvider === "demo_simulation") {
            await WithdrawalProfile.updateOne({ clientId, websiteUsernameId: userId }, { $set: { kycProvider: "demo_simulation" } });
            const denied = await h.apiRequest(clientId, apiKey, "/api/v1/withdrawals/session", {
                clientId, websiteUsernameId: userId, customerName: "JAVIER ANTONIO BENITEZ ISAS", withdrawalAmount: 100, currency: "MXN"
            }, "legacy-wd-new-" + userId);
            assert.equal(denied.status, 403);
            assert.equal(denied.data.code, "KYC_REQUIRED");
        }
        return { portal, proposal, satDoc };
    };

    try {
        await h.seedBridgeKey(clientA, bridgeKeyA);
        await h.seedBridgeKey(clientB, bridgeKeyB);

        const { portal: portalA, proposal: propA, satDoc: satA } = await createPendingReviewProposal(clientA, apiKeyA, sharedUser, { withSatRfc: true });
        const { proposal: propB } = await createPendingReviewProposal(clientB, apiKeyB, sharedUser);

        // 6A. Aislamiento entre comercios (mismo websiteUsernameId en clientA y clientB).
        const crossTenantList = await h.backofficeRequest({
            path: `/identity-corrections?clientId=${clientA}`, bridgeClientId: clientB, bridgeKey: bridgeKeyB
        });
        assert.equal(crossTenantList.status, 403);
        assert.equal(crossTenantList.data.code, "CLIENT_SCOPE_FORBIDDEN");

        const crossTenantDetail = await h.backofficeRequest({
            path: `/identity-corrections/${propA.correctionId}?clientId=${clientB}`, bridgeClientId: clientB, bridgeKey: bridgeKeyB
        });
        assert.equal(crossTenantDetail.status, 404);
        assert.equal(crossTenantDetail.data.code, "IDENTITY_CORRECTION_NOT_FOUND");

        // 6B. Listado y detalle autorizados del propio comercio sin fugar CURP en claro.
        const listA = await h.backofficeRequest({
            path: `/identity-corrections?clientId=${clientA}&status=pending_review`, bridgeClientId: clientA, bridgeKey: bridgeKeyA
        });
        assert.equal(listA.status, 200);
        assert.equal(listA.data.data.items.length, 1);
        assert.ok(!JSON.stringify(listA.data).includes("BEIJ900515HDFNLS09"));

        const detailA = await h.backofficeRequest({
            path: `/identity-corrections/${propA.correctionId}?clientId=${clientA}`, bridgeClientId: clientA, bridgeKey: bridgeKeyA
        });
        assert.equal(detailA.status, 200);
        assert.equal(detailA.data.data.reviewData.proposed.fechaNacimiento, "1990-05-15");
        assert.equal(detailA.data.data.reviewData.proposed.fechaNacimientoDisplay, "15/05/1990");
        assert.ok(!JSON.stringify(detailA.data).includes("BEIJ900515HDFNLS09"));

        // 6C. Enterprise (infraestructura) no puede aprobar decisiones operativas del comercio.
        const enterpriseBlocked = await h.backofficeRequest({
            method: "PATCH",
            path: `/identity-corrections/${propA.correctionId}/decision`,
            infraSecret: BACKOFFICE_SECRET,
            body: {
                clientId: clientA, decision: "approve", operatorId: "ent-1", operatorRole: "admin",
                reason: "Intento indebido desde infraestructura",
                expectedProfileVersion: detailA.data.data.currentProfileVersion,
                expectedProfileFingerprint: detailA.data.data.currentProfileFingerprint
            }
        });
        assert.equal(enterpriseBlocked.status, 403);
        assert.equal(enterpriseBlocked.data.code, "MERCHANT_BACKOFFICE_ONLY");

        // 6D. Rol no autorizado rechazado (403).
        const badRole = await h.backofficeRequest({
            method: "PATCH",
            path: `/identity-corrections/${propA.correctionId}/decision`,
            bridgeClientId: clientA, bridgeKey: bridgeKeyA,
            body: {
                clientId: clientA, decision: "approve", operatorId: "aud-1", operatorRole: "auditor",
                reason: "Auditor no tiene permisos de decisión",
                expectedProfileVersion: detailA.data.data.currentProfileVersion,
                expectedProfileFingerprint: detailA.data.data.currentProfileFingerprint
            }
        });
        assert.equal(badRole.status, 403);
        assert.equal(badRole.data.code, "IDENTITY_CORRECTION_ROLE_FORBIDDEN");

        // 6E. Fingerprint o versión obsoletos -> 409 IDENTITY_PROFILE_CONCURRENT_CHANGE.
        const staleLock = await h.backofficeRequest({
            method: "PATCH",
            path: `/identity-corrections/${propA.correctionId}/decision`,
            bridgeClientId: clientA, bridgeKey: bridgeKeyA,
            body: {
                clientId: clientA, decision: "approve", operatorId: "op-1", operatorRole: "compliance",
                reason: "Aprobación con versión obsoleta",
                expectedProfileVersion: 99,
                expectedProfileFingerprint: detailA.data.data.currentProfileFingerprint
            }
        });
        assert.equal(staleLock.status, 409);
        assert.equal(staleLock.data.code, "IDENTITY_PROFILE_CONCURRENT_CHANGE");

        // 6F. Dos aprobaciones simultáneas: exactamente UNA gana (200) y la otra recibe 409.
        const approveBody = {
            clientId: clientA, decision: "approve", operatorId: "op-compliance-1", operatorRole: "compliance",
            reason: "Verificado documentalmente por cumplimiento con INE vigente.",
            expectedProfileVersion: detailA.data.data.currentProfileVersion,
            expectedProfileFingerprint: detailA.data.data.currentProfileFingerprint
        };
        const [res1, res2] = await Promise.all([
            h.backofficeRequest({ method: "PATCH", path: `/identity-corrections/${propA.correctionId}/decision`, bridgeClientId: clientA, bridgeKey: bridgeKeyA, body: approveBody }),
            h.backofficeRequest({ method: "PATCH", path: `/identity-corrections/${propA.correctionId}/decision`, bridgeClientId: clientA, bridgeKey: bridgeKeyA, body: approveBody })
        ]);
        const statuses = [res1.status, res2.status].sort();
        assert.deepEqual(statuses, [200, 409], JSON.stringify({ res1, res2 }));
        const winner = res1.status === 200 ? res1 : res2;
        assert.equal(winner.data.data.accountEligible, true);
        assert.equal(winner.data.data.rfcConfirmationRequired, true);
        assert.equal(winner.data.data.checkStatus, "verified");

        // Evidencia SAT anterior conservada intacta pero NO transferida al nuevo nombre.
        const profA = await WithdrawalProfile.findOne({ clientId: clientA, websiteUsernameId: sharedUser }).lean();
        assert.equal(profA.identityVersion, 1);
        assert.equal(profA.fiscalIdentity.apellidoMaterno, "ISLAS");
        assert.equal(profA.fiscalIdentity.rfcSource, "calculated");
        assert.equal(profA.fiscalIdentity.satValidationId, null);
        assert.ok(await FiscalRfcValidation.findById(satA._id).lean());

        // El perfil del comercio B con el mismo websiteUsernameId quedó intacto.
        const profB = await WithdrawalProfile.findOne({ clientId: clientB, websiteUsernameId: sharedUser }).lean();
        assert.equal(profB.fiscalIdentity.apellidoMaterno, "ISAS");
        assert.equal(profB.identityVersion, 0);

        // El retiro del comercio A continúa en la misma sesión: pide confirmar RFC NUEVO y aprueba SIN repetir OCR.
        const ocrCallsBeforeApproveA = h.providerCalls.filter(c => c.pathname.includes("/ocr/")).length;
        const promptNew = await h.apiRequest(clientA, apiKeyA, portalA + "/select-account", { clabe: CLABE });
        assert.equal(promptNew.status, 428);
        const expectedNewRfc = generarRfc({ nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISLAS", fechaNacimiento: "1990-05-15" }).rfc;
        assert.equal(promptNew.data.rfc, expectedNewRfc);
        await h.apiRequest(clientA, apiKeyA, portalA + "/confirm-identity", { clabe: CLABE, rfc: expectedNewRfc, confirmed: true });
        const approvedA = await h.apiRequest(clientA, apiKeyA, portalA + "/select-account", { clabe: CLABE });
        assert.equal(approvedA.status, 200, JSON.stringify(approvedA.data));
        assert.equal(approvedA.data.scenario, "approved");
        assert.equal(h.providerCalls.filter(c => c.pathname.includes("/ocr/")).length, ocrCallsBeforeApproveA);

        // 6G. Rechazo por operador en comercio B: perfil intacto, auditoría registrada, retiro bloqueado.
        const detailB = await h.backofficeRequest({
            path: `/identity-corrections/${propB.correctionId}?clientId=${clientB}`, bridgeClientId: clientB, bridgeKey: bridgeKeyB
        });
        const rejectB = await h.backofficeRequest({
            method: "PATCH",
            path: `/identity-corrections/${propB.correctionId}/decision`,
            bridgeClientId: clientB, bridgeKey: bridgeKeyB,
            body: {
                clientId: clientB, decision: "reject", operatorId: "op-b", operatorRole: "supervisor",
                reason: "Documento no acreditado tras revisión manual del comercio.",
                expectedProfileVersion: detailB.data.data.currentProfileVersion,
                expectedProfileFingerprint: detailB.data.data.currentProfileFingerprint
            }
        });
        assert.equal(rejectB.status, 200);
        assert.equal(rejectB.data.code, "IDENTITY_CORRECTION_REJECTED");
        assert.equal((await WithdrawalProfile.findOne({ clientId: clientB, websiteUsernameId: sharedUser }).lean()).fiscalIdentity.apellidoMaterno, "ISAS");
        assert.equal(await PldAudit.countDocuments({ clientId: clientB, action: "identity_correction_rejected" }), 1);

        // 6H. demo_simulation jamás puede autorizar una corrección real (409 DEMO_SIMULATION_CORRECTION_FORBIDDEN).
        const clientDemo = "bo-client-demo";
        const apiKeyDemo = "api-key-demo";
        const bridgeKeyDemo = "3".repeat(64);
        await h.seedBridgeKey(clientDemo, bridgeKeyDemo);
        const { proposal: propDemo } = await createPendingReviewProposal(clientDemo, apiKeyDemo, "u-demo", { kycProvider: "demo_simulation" });
        const detailDemo = await h.backofficeRequest({
            path: `/identity-corrections/${propDemo.correctionId}?clientId=${clientDemo}`, bridgeClientId: clientDemo, bridgeKey: bridgeKeyDemo
        });
        const approveDemo = await h.backofficeRequest({
            method: "PATCH",
            path: `/identity-corrections/${propDemo.correctionId}/decision`,
            bridgeClientId: clientDemo, bridgeKey: bridgeKeyDemo,
            body: {
                clientId: clientDemo, decision: "approve", operatorId: "op-demo", operatorRole: "admin",
                reason: "Intento de aprobar perfil demo_simulation",
                expectedProfileVersion: detailDemo.data.data.currentProfileVersion,
                expectedProfileFingerprint: detailDemo.data.data.currentProfileFingerprint
            }
        });
        assert.equal(approveDemo.status, 409);
        assert.equal(approveDemo.data.code, "DEMO_SIMULATION_CORRECTION_FORBIDDEN");
    } finally {
        await h.cleanup();
    }
});

test("7. Si la cuenta bancaria aún requiere corroboración tras corregir el perfil, el retiro permanece en revisión y no se autoriza", async () => {
    const clientId = "corr-bank-pending";
    const userId = "player-bank-still-review";
    const apiKey = "api-key-bank-pending";
    const bridgeKey = "4".repeat(64);
    const h = await startHarness({
        providerHandler: standardOfficialProvider({
            name: "JAVIER ANTONIO", father: "BENITEZ", mother: "ISLAS", dob: "15/05/1990", curp: "BEIJ900515HDFNLS09"
        })
    });
    try {
        await seedMerchant(clientId, apiKey);
        await authorizeProcessor(clientId, "configured-processor");
        await h.seedBridgeKey(clientId, bridgeKey);
        await h.configureIdentityServices(clientId, ["ine_ocr_front", "ine_ocr_back"]);
        await h.apiRequest(clientId, apiKey, "/api/v1/rfc/profile", {
            clientId, websiteUsernameId: userId, customerName: "JAVIER ANTONIO BENITEZ ISAS", phone: "+12025550123", email: "b@example.test",
            nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISAS", fechaNacimiento: "1990-05-15",
            webSiteKycStatus: "verified", kycProvider: "sumsub", kycReferenceId: "kyc-bank-still"
        });
        // Perfil y banco registrados con errata "ISAS"; INE oficial acredita "ISLAS".
        // Al aprobar la corrección del perfil, la cuenta bancaria (ISAS) deja de coincidir y queda en revisión sin autorizar retiro.
        const bank = {
            clientId, websiteUsernameId: userId, customerName: "JAVIER ANTONIO BENITEZ ISAS", beneficiaryName: "JAVIER ANTONIO BENITEZ ISAS",
            transactionId: "dep-bank-still", paymentProcessor: "configured-processor", amount: 500, clabe: CLABE, confirmedData: true
        };
        await h.apiRequest(clientId, apiKey, "/api/v1/deposits", bank);
        await h.apiRequest(clientId, apiKey, "/api/v1/accounts/verified", bank);
        const opened = await h.apiRequest(clientId, apiKey, "/api/v1/withdrawals/session", {
            clientId, websiteUsernameId: userId, customerName: "JAVIER ANTONIO BENITEZ ISAS", withdrawalAmount: 100, currency: "MXN"
        }, "wd-bank-still");
        const portal = "/withdrawal-api/" + (opened.data.portalKey || opened.data.sessionId);
        // OCR primero: no debe pedir confirmar RFC antes de leer la identificación.
        const reqId = await h.apiRequest(clientId, apiKey, portal + "/select-account", { clabe: CLABE });
        assert.equal(reqId.status, 403);
        assert.equal(reqId.data.scenario, "identity_check_required");
        const f = await h.apiRequest(clientId, apiKey, portal + "/identity-check/document", { side: "front", image: JPEG, consent: true });
        assert.equal(f.status, 200);
        const b = await h.apiRequest(clientId, apiKey, portal + "/identity-check/document", { side: "back", image: JPEG, consent: true });
        assert.equal(b.status, 200);
        assert.equal(b.data.data.status, "review");

        const prop = await IdentityCorrection.findOne({ clientId, websiteUsernameId: userId }).lean();
        assert.equal(prop.status, "pending_review");
        const detail = await h.backofficeRequest({ path: `/identity-corrections/${prop.correctionId}?clientId=${clientId}`, bridgeClientId: clientId, bridgeKey });
        const decided = await h.backofficeRequest({
            method: "PATCH", path: `/identity-corrections/${prop.correctionId}/decision`, bridgeClientId: clientId, bridgeKey,
            body: {
                clientId, decision: "approve", operatorId: "op-1", operatorRole: "compliance",
                reason: "Se corrige perfil por INE oficial; cuenta bancaria seguirá en revisión.",
                expectedProfileVersion: detail.data.data.currentProfileVersion,
                expectedProfileFingerprint: detail.data.data.currentProfileFingerprint
            }
        });
        assert.equal(decided.status, 200);
        assert.equal(decided.data.data.accountEligible, false);
        assert.equal(decided.data.data.checkStatus, "review");

        // La cuenta bancaria anteriormente verificada fue degradada a review tras corregir el perfil.
        const refreshedProfile = await WithdrawalProfile.findOne({ clientId, websiteUsernameId: userId }).lean();
        assert.equal(refreshedProfile.fiscalIdentity.apellidoMaterno, "ISLAS");
        assert.equal(refreshedProfile.accounts[0].canWithdraw, false);
        assert.equal(refreshedProfile.accounts[0].verificationStatus, "review");

        const tryWithdraw = await h.apiRequest(clientId, apiKey, portal + "/select-account", { clabe: CLABE });
        assert.equal(tryWithdraw.status, 422);
        assert.equal(tryWithdraw.data.success, false);
        assert.equal(await WithdrawalTransaction.countDocuments({ clientId, websiteUsernameId: userId }), 0);
        assert.ok(await RiskAlert.exists({ clientId, websiteUsernameId: userId }));
    } finally {
        await h.cleanup();
    }
});

test("8. Seguridad Backoffice: aserción criptográfica obligatoria, bloqueo de evidencia insuficiente/rechazo oficial y bloqueo estricto de propuestas obsoletas", async () => {
    const clientId = "bo-hardening-client";
    const apiKey = "api-key-hardening";
    const bridgeKey = "5".repeat(64);
    let ineValid = false;
    const h = await startHarness({
        providerHandler: (pathname, body) => standardOfficialProvider({ ineValid })(pathname, body)
    });
    try {
        await seedMerchant(clientId, apiKey);
        await authorizeProcessor(clientId, "configured-processor");
        await h.seedBridgeKey(clientId, bridgeKey);
        await h.configureIdentityServices(clientId, ["ine_ocr_front", "ine_ocr_back", "ine_nominal", "curp_renapo"]);

        const seedUser = async userId => {
            await h.apiRequest(clientId, apiKey, "/api/v1/rfc/profile", {
                clientId, websiteUsernameId: userId, customerName: "JAVIER ANTONIO BENITEZ ISAS", phone: "+12025550123", email: userId + "@example.test",
                nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISAS", fechaNacimiento: "1990-05-15",
                webSiteKycStatus: "verified", kycProvider: "sumsub", kycReferenceId: "kyc-" + userId
            });
            const bank = {
                clientId, websiteUsernameId: userId, customerName: "JAVIER ANTONIO BENITEZ ISAS", beneficiaryName: "JAVIER ANTONIO BENITEZ ISLAS",
                transactionId: "dep-" + userId, paymentProcessor: "configured-processor", amount: 500, clabe: CLABE, confirmedData: true
            };
            await h.apiRequest(clientId, apiKey, "/api/v1/deposits", bank);
            await h.apiRequest(clientId, apiKey, "/api/v1/accounts/verified", bank);
            const opened = await h.apiRequest(clientId, apiKey, "/api/v1/withdrawals/session", {
                clientId, websiteUsernameId: userId, customerName: "JAVIER ANTONIO BENITEZ ISAS", withdrawalAmount: 100, currency: "MXN"
            }, "wd-" + userId);
            const portal = "/withdrawal-api/" + (opened.data.portalKey || opened.data.sessionId);
            const st = await h.apiRequest(clientId, apiKey, portal + "/state");
            const cand = st.data.reviews.find(r => r.canCollectIdentityEvidence);
            await h.apiRequest(clientId, apiKey, portal + "/name-review/start", { verificationId: cand.reviewVerificationId });
            return portal;
        };

        // 8A. Propuesta con INE Lista Nominal rechazada (officialIneValid: false) -> Backoffice NO puede aprobarla manualmente.
        ineValid = false;
        const pRejected = await seedUser("u-off-rej");
        await h.apiRequest(clientId, apiKey, pRejected + "/identity-check/document", { side: "front", image: JPEG, consent: true });
        await h.apiRequest(clientId, apiKey, pRejected + "/identity-check/document", { side: "back", image: JPEG, consent: true });
        const propRej = await IdentityCorrection.findOne({ clientId, websiteUsernameId: "u-off-rej" }).lean();
        assert.equal(propRej.status, "pending_review");
        const detailRej = await h.backofficeRequest({ path: `/identity-corrections/${propRej.correctionId}?clientId=${clientId}`, bridgeClientId: clientId, bridgeKey });

        // 8A-1. Sin header X-Backoffice-Operator-Assertion -> 403 OPERATOR_ASSERTION_REQUIRED.
        const noAssertion = await h.backofficeRequest({
            method: "PATCH",
            path: `/identity-corrections/${propRej.correctionId}/decision`,
            bridgeClientId: clientId,
            bridgeKey,
            omitOperatorAssertion: true,
            body: {
                clientId, decision: "approve", operatorId: "op-1", operatorRole: "compliance",
                reason: "Intento sin firma criptográfica de operador.",
                expectedProfileVersion: detailRej.data.data.currentProfileVersion,
                expectedProfileFingerprint: detailRej.data.data.currentProfileFingerprint
            }
        });
        assert.equal(noAssertion.status, 403);
        assert.equal(noAssertion.data.code, "OPERATOR_ASSERTION_REQUIRED");

        // 8A-2. Aserción firmada con rol distinto al del cuerpo (intento de escalación de rol) -> 403 OPERATOR_ASSERTION_MISMATCH.
        const roleMismatchToken = signBackofficeOperatorAssertion({
            clientId, operatorId: "op-1", operatorRole: "auditor",
            action: "identity_correction_decision", targetId: propRej.correctionId
        }, OPERATOR_SECRET);
        const roleEscalation = await h.backofficeRequest({
            method: "PATCH",
            path: `/identity-corrections/${propRej.correctionId}/decision`,
            bridgeClientId: clientId,
            bridgeKey,
            operatorAssertion: roleMismatchToken,
            body: {
                clientId, decision: "approve", operatorId: "op-1", operatorRole: "admin",
                reason: "Intento de escalación de rol en el cuerpo.",
                expectedProfileVersion: detailRej.data.data.currentProfileVersion,
                expectedProfileFingerprint: detailRej.data.data.currentProfileFingerprint
            }
        });
        assert.equal(roleEscalation.status, 403);
        assert.equal(roleEscalation.data.code, "OPERATOR_ASSERTION_MISMATCH");

        // 8A-3. Aserción expirada -> 403 OPERATOR_ASSERTION_EXPIRED.
        const expiredToken = signBackofficeOperatorAssertion({
            clientId, operatorId: "op-1", operatorRole: "compliance",
            action: "identity_correction_decision", targetId: propRej.correctionId,
            issuedAt: Math.floor(Date.now() / 1000) - 600, ttlSeconds: 60
        }, OPERATOR_SECRET);
        const expiredRes = await h.backofficeRequest({
            method: "PATCH",
            path: `/identity-corrections/${propRej.correctionId}/decision`,
            bridgeClientId: clientId,
            bridgeKey,
            operatorAssertion: expiredToken,
            body: {
                clientId, decision: "approve", operatorId: "op-1", operatorRole: "compliance",
                reason: "Intento con aserción expirada.",
                expectedProfileVersion: detailRej.data.data.currentProfileVersion,
                expectedProfileFingerprint: detailRej.data.data.currentProfileFingerprint
            }
        });
        assert.equal(expiredRes.status, 403);
        assert.equal(expiredRes.data.code, "OPERATOR_ASSERTION_EXPIRED");

        // 8A-4. Con aserción válida pero INE Lista Nominal rechazada -> 409 IDENTITY_CORRECTION_OFFICIAL_REJECTED.
        const blockedOfficial = await h.backofficeRequest({
            method: "PATCH",
            path: `/identity-corrections/${propRej.correctionId}/decision`,
            bridgeClientId: clientId,
            bridgeKey,
            body: {
                clientId, decision: "approve", operatorId: "op-1", operatorRole: "compliance",
                reason: "Intento de aprobar pese a INE Lista Nominal no confirmada.",
                expectedProfileVersion: detailRej.data.data.currentProfileVersion,
                expectedProfileFingerprint: detailRej.data.data.currentProfileFingerprint
            }
        });
        assert.equal(blockedOfficial.status, 409);
        assert.equal(blockedOfficial.data.code, "IDENTITY_CORRECTION_OFFICIAL_REJECTED");

        // 8B. Propuesta con solo OCR frontal (sin reverso válido) -> 409 IDENTITY_CORRECTION_INSUFFICIENT_EVIDENCE.
        const pFrontOnly = await seedUser("u-front-only");
        await h.apiRequest(clientId, apiKey, pFrontOnly + "/identity-check/document", { side: "front", image: JPEG, consent: true });
        await IdentityCorrection.updateOne({ clientId, websiteUsernameId: "u-front-only" }, { $set: { status: "pending_review" } });
        const propFront = await IdentityCorrection.findOne({ clientId, websiteUsernameId: "u-front-only" }).lean();
        const detailFront = await h.backofficeRequest({ path: `/identity-corrections/${propFront.correctionId}?clientId=${clientId}`, bridgeClientId: clientId, bridgeKey });
        const blockedFrontOnly = await h.backofficeRequest({
            method: "PATCH",
            path: `/identity-corrections/${propFront.correctionId}/decision`,
            bridgeClientId: clientId,
            bridgeKey,
            body: {
                clientId, decision: "approve", operatorId: "op-1", operatorRole: "compliance",
                reason: "Intento de aprobar con OCR frontal aislado sin reverso.",
                expectedProfileVersion: detailFront.data.data.currentProfileVersion,
                expectedProfileFingerprint: detailFront.data.data.currentProfileFingerprint
            }
        });
        assert.equal(blockedFrontOnly.status, 409);
        assert.equal(blockedFrontOnly.data.code, "IDENTITY_CORRECTION_INSUFFICIENT_EVIDENCE");

        // 8C. Propuesta obsoleta (el perfil ya avanzó de identityVersion=0 a 1) NO puede aprobarse ni siquiera enviando la nueva versión/fingerprint del perfil.
        const staleClient = "bo-hardening-stale";
        const staleApiKey = "api-key-hardening-stale";
        const staleBridgeKey = "6".repeat(64);
        await seedMerchant(staleClient, staleApiKey);
        await authorizeProcessor(staleClient, "configured-processor");
        await h.seedBridgeKey(staleClient, staleBridgeKey);
        await h.configureIdentityServices(staleClient, ["ine_ocr_front", "ine_ocr_back"]);
        await h.apiRequest(staleClient, staleApiKey, "/api/v1/rfc/profile", {
            clientId: staleClient, websiteUsernameId: "u-stale-prop", customerName: "JAVIER ANTONIO BENITEZ ISAS", phone: "+12025550123", email: "stale@example.test",
            nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISAS", fechaNacimiento: "1990-05-15",
            webSiteKycStatus: "verified", kycProvider: "sumsub", kycReferenceId: "kyc-u-stale-prop"
        });
        const staleBank = {
            clientId: staleClient, websiteUsernameId: "u-stale-prop", customerName: "JAVIER ANTONIO BENITEZ ISAS", beneficiaryName: "JAVIER ANTONIO BENITEZ ISLAS",
            transactionId: "dep-u-stale-prop", paymentProcessor: "configured-processor", amount: 500, clabe: CLABE, confirmedData: true
        };
        await h.apiRequest(staleClient, staleApiKey, "/api/v1/deposits", staleBank);
        await h.apiRequest(staleClient, staleApiKey, "/api/v1/accounts/verified", staleBank);
        const staleOpened = await h.apiRequest(staleClient, staleApiKey, "/api/v1/withdrawals/session", {
            clientId: staleClient, websiteUsernameId: "u-stale-prop", customerName: "JAVIER ANTONIO BENITEZ ISAS", withdrawalAmount: 100, currency: "MXN"
        }, "wd-u-stale-prop");
        const pStale = "/withdrawal-api/" + (staleOpened.data.portalKey || staleOpened.data.sessionId);
        const stStale = await h.apiRequest(staleClient, staleApiKey, pStale + "/state");
        const candStale = stStale.data.reviews.find(r => r.canCollectIdentityEvidence);
        await h.apiRequest(staleClient, staleApiKey, pStale + "/name-review/start", { verificationId: candStale.reviewVerificationId });
        await h.apiRequest(staleClient, staleApiKey, pStale + "/identity-check/document", { side: "front", image: JPEG, consent: true });
        await h.apiRequest(staleClient, staleApiKey, pStale + "/identity-check/document", { side: "back", image: JPEG, consent: true });
        const propStale = await IdentityCorrection.findOne({ clientId: staleClient, websiteUsernameId: "u-stale-prop" }).lean();
        assert.equal(propStale.status, "pending_review");
        // Simula cambio posterior del perfil tras generarse la propuesta.
        await WithdrawalProfile.updateOne({ clientId: staleClient, websiteUsernameId: "u-stale-prop" }, { $set: { identityVersion: 1 } });
        const detailStale = await h.backofficeRequest({ path: `/identity-corrections/${propStale.correctionId}?clientId=${staleClient}`, bridgeClientId: staleClient, bridgeKey: staleBridgeKey });
        assert.equal(detailStale.data.data.currentProfileVersion, 1);
        const blockedStale = await h.backofficeRequest({
            method: "PATCH",
            path: `/identity-corrections/${propStale.correctionId}/decision`,
            bridgeClientId: staleClient,
            bridgeKey: staleBridgeKey,
            body: {
                clientId: staleClient, decision: "approve", operatorId: "op-1", operatorRole: "compliance",
                reason: "Intento de aprobar propuesta antigua enviando nueva versión actual.",
                expectedProfileVersion: detailStale.data.data.currentProfileVersion,
                expectedProfileFingerprint: detailStale.data.data.currentProfileFingerprint
            }
        });
        assert.equal(blockedStale.status, 409);
        assert.equal(blockedStale.data.code, "IDENTITY_PROFILE_CONCURRENT_CHANGE");
    } finally {
        await h.cleanup();
    }
});
