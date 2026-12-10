/** Pruebas integrales de corrección de identidad tras lectura INE, custodia cifrada de CURP y confirmación de RFC nuevo. */
import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { randomUUID, createHash } from "node:crypto";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import WithdrawalSession from "../src/models/WithdrawalSession.js";
import WithdrawalTransaction from "../src/models/WithdrawalTransaction.js";
import WithdrawalIdentityCheck from "../src/models/WithdrawalIdentityCheck.js";
import IdentityCorrection from "../src/models/IdentityCorrection.js";
import AccountVerification from "../src/models/AccountVerification.js";
import FiscalRfcValidation from "../src/models/FiscalRfcValidation.js";
import BillingEvent from "../src/models/BillingEvent.js";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import StandaloneIdentityServicePolicy from "../src/models/StandaloneIdentityServicePolicy.js";
import RiskAlert from "../src/models/RiskAlert.js";
import PldAudit from "../src/models/PldAudit.js";
import { defaultRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { defaultStandaloneIdentityServices } from "../src/services/standaloneIdentityPolicy.service.js";
import { generarRfc } from "../src/services/rfc.service.js";
import { sealProfileCurp, openProfileCurp, computeIdentityCoreFingerprint } from "../src/services/identityCorrection.service.js";
import { validateCapturedRfc } from "../src/services/fiscalRfcValidation.service.js";
import { evaluateWithdrawalDocument } from "../src/services/withdrawalIdentity.service.js";
import { standaloneIdentityInput } from "../src/services/standaloneIdentityProvider.service.js";
import { reusablePldFiscalEvidence } from "../src/services/pldFiscal.service.js";
import { validateCurpRenapo } from "../src/services/verificamexOfficial.service.js";
import { evidenceKey } from "../src/services/pldEvidence.service.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { seedMerchant, authorizeProcessor } from "./helpers/authFixtures.js";
import { withProfileContactFixture } from "./helpers/profileFixtures.js";
import BackofficeBridgeCredential from "../src/models/BackofficeBridgeCredential.js";

const JPEG = { mimeType: "image/jpeg", base64: Buffer.from("ffd8ffe000104a4649460001ffd9", "hex").toString("base64") };
const CLABE = "721180100045293748";
const EVIDENCE_KEY = "a".repeat(64);
const BACKOFFICE_SECRET = "b".repeat(64);

async function startHarness({ providerHandler }) {
    const env = {
        PLD_IDENTITY_ENABLED: "false",
        IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY,
        PLD_EVIDENCE_KEY: "c".repeat(64),
        VERIFICAMEX_API_KEY: "synthetic-not-real",
        PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET: BACKOFFICE_SECRET,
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

    const jsonResponse = (payload, status = 200) => new Response(JSON.stringify(payload), {
        status, headers: { "Content-Type": "application/json" }
    });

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

    const backofficeRequest = async ({ method = "GET", path, body, bridgeClientId = null, bridgeKey = null, infraSecret = null }) => {
        const headers = { "Content-Type": "application/json" };
        if (bridgeKey) {
            headers["X-Backoffice-Secret"] = bridgeKey;
            if (bridgeClientId) headers["X-Backoffice-Client-Id"] = bridgeClientId;
        }
        if (infraSecret) headers["X-Backoffice-Secret"] = infraSecret;
        const response = await originalFetch(base + "/internal/backoffice" + path, {
            method,
            headers,
            ...(body === undefined ? {} : { body: JSON.stringify(body) })
        });
        return { status: response.status, data: await response.json() };
    };

    const configureIdentityServices = async (clientId, enabledIds, { identityMatchMode = "balanced", withdrawalIds = enabledIds } = {}) => {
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
                withdrawalIdentityServices: Object.fromEntries(withdrawalIds.map(id => [id, true])),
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

    return { apiRequest, backofficeRequest, seedBridgeKey, configureIdentityServices, providerCalls, jsonResponse, cleanup };
}

function standardOfficialProvider({
    name = "JAVIER ANTONIO", father = "BENITEZ", mother = "ISLAS", dob = "15/05/1990",
    curp = "BEIJ900515HDFNLS09", expiry = "31/12/2032", cic = "123456789", idCiudadano = "987654321",
    ineValid = true, renapoValid = true, renapoCitizen = null, satHandler = null, throwOnOfficial = null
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
            const record = renapoCitizen || {
                curp,
                nombres: name,
                primerApellido: father,
                segundoApellido: mother,
                fechaNacimiento: dob
            };
            return json({
                data: {
                    object: "citizeninformations",
                    citizen: { status: true, codigo: 0, registros: renapoValid ? [record] : [] }
                }
            });
        }
        if (pathname.startsWith("/identity/v1/miscellaneous/sat/rfc-data/")) {
            const requestedRfc = decodeURIComponent(pathname.split("/").pop());
            if (satHandler) return satHandler(requestedRfc);
            return json({
                rfc: {
                    valor: requestedRfc,
                    es_valido: true,
                    razon_social: `${name} ${father} ${mother}`.trim()
                }
            });
        }
        return json({ error: "unexpected_endpoint" }, 404);
    };
}

test("1. Apellido mal escrito (ISAS/ISLAS) + evidencia oficial: corrige atómicamente, cifra CURP, pide confirmar RFC NUEVO y autoriza sin repetir OCR", async () => {
    const owner = { clientId: "corr-auto-1", websiteUsernameId: "player-isas" };
    const apiKey = "api-key-corr-auto-1";
    const h = await startHarness({ providerHandler: standardOfficialProvider() });
    try {
        await seedMerchant(owner.clientId, apiKey);
        await authorizeProcessor(owner.clientId, "configured-processor");
        await h.configureIdentityServices(owner.clientId, ["ine_ocr_front", "ine_ocr_back", "ine_nominal", "curp_renapo"],
            { withdrawalIds: ["ine_ocr_front", "ine_ocr_back"] });

        const oldRfc = generarRfc({ nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISAS", fechaNacimiento: "1990-05-15" }).rfc;
        const newRfc = generarRfc({ nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISLAS", fechaNacimiento: "1990-05-15" }).rfc;
        assert.notEqual(oldRfc, newRfc);

        const kycRes = await h.apiRequest(owner.clientId, apiKey, "/api/v1/rfc/profile", {
            ...owner, customerName: "JAVIER ANTONIO BENITEZ ISAS", phone: "+12025550123", email: "isas@example.test",
            nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISAS", fechaNacimiento: "1990-05-15",
            webSiteKycStatus: "verified", kycProvider: "sumsub", kycReferenceId: "kyc-isas-1"
        });
        assert.equal(kycRes.status, 200);
        assert.equal(kycRes.data.fiscalIdentity.rfc, oldRfc);

        // KYC público sigue protegiendo KYC_IMMUTABLE_IDENTITY.
        const immutableRes = await h.apiRequest(owner.clientId, apiKey, "/api/v1/rfc/profile", {
            ...owner, customerName: "JAVIER ANTONIO BENITEZ ISLAS", phone: "+12025550123", email: "isas@example.test",
            nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISLAS", fechaNacimiento: "1990-05-15",
            webSiteKycStatus: "verified", kycProvider: "sumsub", kycReferenceId: "kyc-isas-1"
        });
        assert.equal(immutableRes.status, 409);
        assert.equal(immutableRes.data.code, "KYC_IMMUTABLE_IDENTITY");

        const bankPayload = {
            ...owner, customerName: "JAVIER ANTONIO BENITEZ ISAS", beneficiaryName: "JAVIER ANTONIO BENITEZ ISLAS",
            transactionId: "dep-isas-1", paymentProcessor: "configured-processor", amount: 500, clabe: CLABE, confirmedData: true
        };
        assert.equal((await h.apiRequest(owner.clientId, apiKey, "/api/v1/deposits", bankPayload)).status, 201);
        await h.apiRequest(owner.clientId, apiKey, "/api/v1/accounts/verified", bankPayload);

        const opened = await h.apiRequest(owner.clientId, apiKey, "/api/v1/withdrawals/session", {
            ...owner, customerName: "JAVIER ANTONIO BENITEZ ISAS", withdrawalAmount: 100, currency: "MXN"
        }, "wd-isas-1");
        assert.equal(opened.status, 201);
        const portal = "/withdrawal-api/" + (opened.data.portalKey || opened.data.sessionId);

        const state1 = await h.apiRequest(owner.clientId, apiKey, portal + "/state");
        assert.equal(state1.data.scenario, "identity_review");
        const candidate = state1.data.reviews.find(r => r.canCollectIdentityEvidence);
        assert.ok(candidate);

        // Iniciar captura INE directa sin confirmar RFC antiguo.
        const started = await h.apiRequest(owner.clientId, apiKey, portal + "/name-review/start", { verificationId: candidate.reviewVerificationId });
        assert.equal(started.status, 200);
        assert.equal(started.data.scenario, "identity_check_required");
        assert.equal(started.data.identityCheck.officialChecksIncluded, true);
        assert.deepEqual(started.data.identityCheck.pending, ["ine_ocr_front", "ine_ocr_back", "ine_nominal", "curp_renapo"]);
        assert.equal(h.providerCalls.length, 0);

        // Booleanos del navegador deben ser rechazados (400).
        const spoof = await h.apiRequest(owner.clientId, apiKey, portal + "/identity-check/document", {
            side: "front", image: JPEG, consent: true, verified: true, applyCorrection: true
        });
        assert.equal(spoof.status, 400);
        assert.equal(spoof.data.code, "WITHDRAWAL_IDENTITY_INVALID_BODY");

        // Enviar frente INE: discrepancia corregible, permanece pendiente para capturar reverso sin autorizar todavía.
        const frontRes = await h.apiRequest(owner.clientId, apiKey, portal + "/identity-check/document", {
            side: "front", image: JPEG, consent: true
        });
        assert.equal(frontRes.status, 200);
        assert.equal(frontRes.data.data.status, "pending");
        assert.equal(frontRes.data.data.ready, false);
        assert.equal(frontRes.data.data.correctionStatus, "collecting");
        assert.deepEqual(frontRes.data.data.completed, ["ine_ocr_front"]);
        assert.equal(frontRes.data.data.nextStep, "document");
        assert.ok(!JSON.stringify(frontRes.data).includes("BEIJ900515HDFNLS09"));

        // Enviar reverso INE -> ejecuta ine_nominal y curp_renapo -> aplica corrección atómica.
        const backRes = await h.apiRequest(owner.clientId, apiKey, portal + "/identity-check/document", {
            side: "back", image: JPEG, consent: true
        });
        assert.equal(backRes.status, 200, JSON.stringify(backRes.data));
        assert.equal(backRes.data.data.status, "verified");
        assert.equal(backRes.data.data.ready, true);
        assert.equal(backRes.data.data.nameReviewOnly, false);
        assert.equal(backRes.data.data.profileCorrected, true);
        assert.equal(backRes.data.data.correctionStatus, "applied");
        assert.equal(backRes.data.data.clabe, CLABE);
        assert.equal(backRes.data.data.rfcConfirmationRequired, true);
        assert.ok(!JSON.stringify(backRes.data).includes("BEIJ900515HDFNLS09"));

        // Verificar perfil actualizado atómicamente, versión incrementada, CURP cifrada (no plaintext).
        const updatedProfile = await WithdrawalProfile.findOne(owner).select("+curpEncrypted +curpDigest").lean();
        assert.equal(updatedProfile.fiscalIdentity.apellidoMaterno, "ISLAS");
        assert.equal(updatedProfile.customerName, "JAVIER ANTONIO BENITEZ ISLAS");
        assert.equal(updatedProfile.fiscalIdentity.rfc, newRfc);
        assert.equal(updatedProfile.fiscalIdentity.rfcSource, "calculated");
        assert.equal(updatedProfile.fiscalIdentity.status, "generated");
        assert.equal(updatedProfile.identityVersion, 1);
        assert.ok(updatedProfile.curpEncrypted && !updatedProfile.curpEncrypted.includes("BEIJ900515HDFNLS09"));
        assert.equal(updatedProfile.fiscalIdentity.curp, undefined);
        assert.equal(openProfileCurp(updatedProfile, evidenceKey(EVIDENCE_KEY)), "BEIJ900515HDFNLS09");

        // Auditoría e IdentityCorrection persistidas sin texto plano.
        const corrDoc = await IdentityCorrection.findOne(owner).lean();
        assert.equal(corrDoc.status, "applied");
        assert.equal(corrDoc.authorizationType, "official_corroborated");
        assert.equal(corrDoc.profileVersionBefore, 0);
        assert.equal(corrDoc.profileVersionAfter, 1);
        assert.equal(corrDoc.rfcChanged, true);
        assert.ok(!JSON.stringify(corrDoc).includes("BEIJ900515HDFNLS09"));
        assert.equal(await PldAudit.countDocuments({ ...owner, action: "identity_correction_auto_applied" }), 1);

        // Seleccionar cuenta -> HTTP 428 exige confirmar el RFC NUEVO (jamás acepta el antiguo!).
        const needNewRfc = await h.apiRequest(owner.clientId, apiKey, portal + "/select-account", { clabe: CLABE });
        assert.equal(needNewRfc.status, 428, JSON.stringify(needNewRfc.data));
        assert.equal(needNewRfc.data.scenario, "identity_required");
        assert.equal(needNewRfc.data.rfc, newRfc);

        const confirmOld = await h.apiRequest(owner.clientId, apiKey, portal + "/confirm-identity", {
            clabe: CLABE, rfc: oldRfc, confirmed: true
        });
        assert.equal(confirmOld.status, 422);

        // Confirmar RFC NUEVO -> sólo declaración (satVerified: false), no validación SAT.
        const confirmNew = await h.apiRequest(owner.clientId, apiKey, portal + "/confirm-identity", {
            clabe: CLABE, rfc: newRfc, confirmed: true
        });
        assert.equal(confirmNew.status, 200);
        assert.equal(confirmNew.data.satVerified, false);
        assert.equal(confirmNew.data.rfcSource, "customer_confirmed_unverified");

        const callsBeforeApproval = h.providerCalls.length;
        assert.equal(callsBeforeApproval, 4); // front, back, ine_nominal, curp_renapo

        // Autorizar retiro en la misma sesión SIN repetir OCR ni duplicar cobros.
        const approved = await h.apiRequest(owner.clientId, apiKey, portal + "/select-account", { clabe: CLABE });
        assert.equal(approved.status, 200, JSON.stringify(approved.data));
        assert.equal(approved.data.scenario, "approved");
        assert.equal(approved.data.account.rfc, newRfc);
        assert.equal(h.providerCalls.length, 4);
        assert.equal(await BillingEvent.countDocuments({ ...owner, eventType: "identity_ocr_front" }), 1);
        assert.equal(await BillingEvent.countDocuments({ ...owner, eventType: "identity_ocr_back" }), 1);
        assert.equal(await BillingEvent.countDocuments({ ...owner, eventType: "identity_ine_nominal" }), 1);
        assert.equal(await BillingEvent.countDocuments({ ...owner, eventType: "identity_curp_renapo" }), 1);
        assert.equal(await BillingEvent.countDocuments({ ...owner, eventType: "withdrawal_management" }), 1);
        assert.equal(await WithdrawalTransaction.countDocuments(owner), 1);
    } finally {
        await h.cleanup();
    }
});

test("2. Rechazo del RFC NUEVO -> validación SAT con datos corregidos -> autoriza SIN repetir OCR; fallo técnico SAT conserva estado diferido", async () => {
    const owner1 = { clientId: "corr-sat-1", websiteUsernameId: "player-sat-ok" };
    const owner2 = { clientId: "corr-sat-2", websiteUsernameId: "player-sat-fail" };
    const apiKey1 = "api-key-sat-1";
    const apiKey2 = "api-key-sat-2";
    let failSat = false;
    const h = await startHarness({
        providerHandler: standardOfficialProvider({
            satHandler: rfc => {
                if (failSat) return new Response(JSON.stringify({ error: "sat_down" }), { status: 503, headers: { "Content-Type": "application/json" } });
                return new Response(JSON.stringify({
                    rfc: { valor: rfc, es_valido: true, razon_social: "JAVIER ANTONIO BENITEZ ISLAS" }
                }), { status: 200, headers: { "Content-Type": "application/json" } });
            }
        })
    });
    const runToRfcPrompt = async (owner, apiKey) => {
        await seedMerchant(owner.clientId, apiKey);
        await authorizeProcessor(owner.clientId, "configured-processor");
        await h.configureIdentityServices(owner.clientId, ["ine_ocr_front", "ine_ocr_back", "ine_nominal", "curp_renapo"]);
        await h.apiRequest(owner.clientId, apiKey, "/api/v1/rfc/profile", {
            ...owner, customerName: "JAVIER ANTONIO BENITEZ ISAS", phone: "+12025550123", email: "sat@example.test",
            nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISAS", fechaNacimiento: "1990-05-15",
            webSiteKycStatus: "verified", kycProvider: "sumsub", kycReferenceId: "kyc-" + owner.websiteUsernameId
        });
        const bank = {
            ...owner, customerName: "JAVIER ANTONIO BENITEZ ISAS", beneficiaryName: "JAVIER ANTONIO BENITEZ ISLAS",
            transactionId: "dep-" + owner.websiteUsernameId, paymentProcessor: "configured-processor", amount: 500, clabe: CLABE, confirmedData: true
        };
        await h.apiRequest(owner.clientId, apiKey, "/api/v1/deposits", bank);
        await h.apiRequest(owner.clientId, apiKey, "/api/v1/accounts/verified", bank);
        const opened = await h.apiRequest(owner.clientId, apiKey, "/api/v1/withdrawals/session", {
            ...owner, customerName: "JAVIER ANTONIO BENITEZ ISAS", withdrawalAmount: 100, currency: "MXN"
        }, "wd-" + owner.websiteUsernameId);
        const portal = "/withdrawal-api/" + (opened.data.portalKey || opened.data.sessionId);
        const st = await h.apiRequest(owner.clientId, apiKey, portal + "/state");
        const cand = st.data.reviews.find(r => r.canCollectIdentityEvidence);
        await h.apiRequest(owner.clientId, apiKey, portal + "/name-review/start", { verificationId: cand.reviewVerificationId });
        await h.apiRequest(owner.clientId, apiKey, portal + "/identity-check/document", { side: "front", image: JPEG, consent: true });
        await h.apiRequest(owner.clientId, apiKey, portal + "/identity-check/document", { side: "back", image: JPEG, consent: true });
        const prompt = await h.apiRequest(owner.clientId, apiKey, portal + "/select-account", { clabe: CLABE });
        assert.equal(prompt.status, 428);
        return portal;
    };
    try {
        // Rama A: SAT valida el RFC real con homoclave distinta -> autoriza sin repetir OCR.
        const portal1 = await runToRfcPrompt(owner1, apiKey1);
        const callsAfterOcr1 = h.providerCalls.length;
        const realSatRfc = "BEIJ900515SAT";
        const satRes = await h.apiRequest(owner1.clientId, apiKey1, portal1 + "/validate-rfc", { clabe: CLABE, rfc: realSatRfc });
        assert.equal(satRes.status, 200, JSON.stringify(satRes.data));
        assert.equal(satRes.data.satVerified, true);
        assert.equal(satRes.data.rfcSource, "sat_provider");
        const approved1 = await h.apiRequest(owner1.clientId, apiKey1, portal1 + "/select-account", { clabe: CLABE });
        assert.equal(approved1.status, 200, JSON.stringify(approved1.data));
        assert.equal(approved1.data.scenario, "approved");
        assert.equal(approved1.data.account.rfc, realSatRfc);
        // Solo 1 llamada adicional (SAT); cero repeticiones de OCR/INE/RENAPO.
        assert.equal(h.providerCalls.length, callsAfterOcr1 + 1);
        assert.equal(h.providerCalls.filter(c => c.pathname.includes("/ocr/")).length, 2);

        // Rama B: SAT falla técnicamente (503) -> conserva estado diferido y bloquea confirmar el RFC rechazado.
        failSat = true;
        const portal2 = await runToRfcPrompt(owner2, apiKey2);
        const ocrCallsBeforeSat2 = h.providerCalls.filter(c => c.pathname.includes("/ocr/")).length;
        const satFail = await h.apiRequest(owner2.clientId, apiKey2, portal2 + "/validate-rfc", { clabe: CLABE, rfc: "BEIJ900515XX9" });
        assert.equal(satFail.status, 503);
        assert.equal(satFail.data.code, "RFC_PROVIDER_DEFERRED");
        const retrySelect = await h.apiRequest(owner2.clientId, apiKey2, portal2 + "/select-account", { clabe: CLABE });
        assert.equal(retrySelect.status, 428);
        assert.equal(retrySelect.data.code, "RFC_PROVIDER_DEFERRED");
        const newCalcRfc = generarRfc({ nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISLAS", fechaNacimiento: "1990-05-15" }).rfc;
        const blockedConfirm = await h.apiRequest(owner2.clientId, apiKey2, portal2 + "/confirm-identity", {
            clabe: CLABE, rfc: newCalcRfc, confirmed: true
        });
        assert.equal(blockedConfirm.status, 422);
        assert.equal(blockedConfirm.data.code, "RFC_CORRECTION_REQUIRED");
        assert.equal(h.providerCalls.filter(c => c.pathname.includes("/ocr/")).length, ocrCallsBeforeSat2);
    } finally {
        await h.cleanup();
    }
});

test("3. CURP incorrecta en el perfil (misma persona) se corrige cifrada con evidencia oficial; CURP OCR dudosa bloquea sin modificar perfil", async () => {
    const ownerGood = { clientId: "corr-curp-1", websiteUsernameId: "player-curp-ok" };
    const ownerBad = { clientId: "corr-curp-2", websiteUsernameId: "player-curp-bad" };
    const apiKey1 = "api-key-curp-1";
    const apiKey2 = "api-key-curp-2";
    let mode = "good";
    const h = await startHarness({
        providerHandler: (pathname, body) => {
            if (mode === "bad") {
                return standardOfficialProvider({
                    name: "ANA MARIA", father: "GARCIA", mother: "LOPEZ", dob: "15/05/1990",
                    curp: "GALA900599MDFRPN09" // Fecha imposible en CURP OCR
                })(pathname, body);
            }
            return standardOfficialProvider({
                name: "ANA MARIA", father: "GARCIA", mother: "LOPEZ", dob: "15/05/1990",
                curp: "GALA900515MDFRPN09"
            })(pathname, body);
        }
    });
    const setupAccount = async (owner, apiKey) => {
        await seedMerchant(owner.clientId, apiKey);
        await authorizeProcessor(owner.clientId, "configured-processor");
        await h.configureIdentityServices(owner.clientId, ["ine_ocr_front", "ine_ocr_back", "ine_nominal", "curp_renapo"]);
        await h.apiRequest(owner.clientId, apiKey, "/api/v1/rfc/profile", {
            ...owner, customerName: "ANA MARIA GARCIA LOPEZ", phone: "+12025550123", email: "curp@example.test",
            nombres: "ANA MARIA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPEZ", fechaNacimiento: "1990-05-15",
            webSiteKycStatus: "verified", kycProvider: "sumsub", kycReferenceId: "kyc-" + owner.websiteUsernameId
        });
        // Sembrar CURP previa incorrecta cifrada en el perfil.
        const wrongSealed = sealProfileCurp("GALA900515MDFZZZ01", owner.clientId, owner.websiteUsernameId, evidenceKey(EVIDENCE_KEY));
        await WithdrawalProfile.updateOne(owner, { $set: wrongSealed });
        const bank = {
            ...owner, customerName: "ANA MARIA GARCIA LOPEZ", beneficiaryName: "ANA MARIA GARCIA LOPEZ",
            transactionId: "dep-" + owner.websiteUsernameId, paymentProcessor: "configured-processor", amount: 500, clabe: CLABE, confirmedData: true
        };
        await h.apiRequest(owner.clientId, apiKey, "/api/v1/deposits", bank);
        await h.apiRequest(owner.clientId, apiKey, "/api/v1/accounts/verified", bank);
        const opened = await h.apiRequest(owner.clientId, apiKey, "/api/v1/withdrawals/session", {
            ...owner, customerName: "ANA MARIA GARCIA LOPEZ", withdrawalAmount: 100, currency: "MXN"
        }, "wd-" + owner.websiteUsernameId);
        const portal = "/withdrawal-api/" + (opened.data.portalKey || opened.data.sessionId);
        // OCR primero antes de confirmar RFC.
        const reqId = await h.apiRequest(owner.clientId, apiKey, portal + "/select-account", { clabe: CLABE });
        assert.equal(reqId.status, 403);
        assert.equal(reqId.data.scenario, "identity_check_required");
        return portal;
    };
    try {
        // Caso bueno: CURP errónea en perfil, documento y RENAPO de misma persona -> corrige CURP cifrada.
        const portal1 = await setupAccount(ownerGood, apiKey1);
        const f1 = await h.apiRequest(ownerGood.clientId, apiKey1, portal1 + "/identity-check/document", { side: "front", image: JPEG, consent: true });
        assert.equal(f1.data.data.correctionStatus, "collecting");
        const b1 = await h.apiRequest(ownerGood.clientId, apiKey1, portal1 + "/identity-check/document", { side: "back", image: JPEG, consent: true });
        assert.equal(b1.data.data.status, "verified");
        assert.equal(b1.data.data.correctionStatus, "applied");
        const p1 = await WithdrawalProfile.findOne(ownerGood).select("+curpEncrypted").lean();
        assert.equal(openProfileCurp(p1, evidenceKey(EVIDENCE_KEY)), "GALA900515MDFRPN09");
        assert.equal(p1.identityVersion, 1);

        // Caso malo: CURP OCR con fecha imposible -> se detiene en CURP_REVIEW sin consultar reverso ni modificar perfil.
        mode = "bad";
        const callsBefore = h.providerCalls.length;
        const portal2 = await setupAccount(ownerBad, apiKey2);
        const f2 = await h.apiRequest(ownerBad.clientId, apiKey2, portal2 + "/identity-check/document", { side: "front", image: JPEG, consent: true });
        assert.equal(f2.data.data.status, "review");
        assert.equal(f2.data.data.reviewReason, "CURP_REVIEW");
        assert.equal(h.providerCalls.length, callsBefore + 1); // Sólo frente OCR, cero reverso ni RENAPO.
        const p2 = await WithdrawalProfile.findOne(ownerBad).select("+curpEncrypted").lean();
        assert.equal(openProfileCurp(p2, evidenceKey(EVIDENCE_KEY)), "GALA900515MDFZZZ01");
        assert.equal(p2.identityVersion, 0);
    } finally {
        await h.cleanup();
    }
});

test("4. Fecha contradictoria, titular distinto y RFC previamente verificado SAT nunca se auto-aplican ni borran evidencia fiscal histórica", async () => {
    const apiKey = "api-key-neg-1";
    let scenario = "birth";
    const h = await startHarness({
        providerHandler: (pathname, body) => {
            if (scenario === "birth") {
                return standardOfficialProvider({
                    name: "ANA MARIA", father: "GARCIA", mother: "LOPEZ", dob: "20/08/1992",
                    curp: "GALA920820MDFRPN09"
                })(pathname, body);
            }
            if (scenario === "other_person") {
                return standardOfficialProvider({
                    name: "CARLOS ROBERTO", father: "MENDOZA", mother: "SOTO", dob: "15/05/1990",
                    curp: "MESC900515HDFRPN09"
                })(pathname, body);
            }
            return standardOfficialProvider({
                name: "JAVIER ANTONIO", father: "BENITEZ", mother: "ISLAS", dob: "15/05/1990",
                curp: "BEIJ900515HDFNLS09"
            })(pathname, body);
        }
    });
    const setupFlow = async (clientId, userId, profileData, bankName, { verifySat = false } = {}) => {
        await seedMerchant(clientId, apiKey);
        await authorizeProcessor(clientId, "configured-processor");
        await h.configureIdentityServices(clientId, ["ine_ocr_front", "ine_ocr_back", "ine_nominal", "curp_renapo"]);
        await h.apiRequest(clientId, apiKey, "/api/v1/rfc/profile", {
            clientId, websiteUsernameId: userId, phone: "+12025550123", email: userId + "@example.test",
            webSiteKycStatus: "verified", kycProvider: "sumsub", kycReferenceId: "kyc-" + userId,
            ...profileData
        });
        let satDoc = null;
        if (verifySat) {
            const oldRfc = generarRfc(profileData).rfc;
            satDoc = await FiscalRfcValidation.create({
                clientId, websiteUsernameId: userId, sessionId: "prior-session", kycReferenceId: "kyc-" + userId,
                verificationId: "0".repeat(24), rfc: oldRfc, status: "verified", provider: "verificamex_sat",
                satValid: true, nameMatch: true, birthDateMatch: true, registeredName: profileData.customerName,
                checkedAt: new Date()
            });
            await WithdrawalProfile.updateOne({ clientId, websiteUsernameId: userId }, {
                $set: {
                    "fiscalIdentity.rfc": oldRfc,
                    "fiscalIdentity.suppliedRfc": oldRfc,
                    "fiscalIdentity.rfcSource": "sat_provider",
                    "fiscalIdentity.status": "confirmed",
                    "fiscalIdentity.satValidationId": String(satDoc._id),
                    "fiscalIdentity.satKycReferenceId": "kyc-" + userId,
                    "fiscalIdentity.satVerifiedAt": new Date()
                }
            });
        }
        const bank = {
            clientId, websiteUsernameId: userId, customerName: profileData.customerName, beneficiaryName: bankName,
            transactionId: "dep-" + userId, paymentProcessor: "configured-processor", amount: 500, clabe: CLABE, confirmedData: true
        };
        await h.apiRequest(clientId, apiKey, "/api/v1/deposits", bank);
        await h.apiRequest(clientId, apiKey, "/api/v1/accounts/verified", bank);
        const opened = await h.apiRequest(clientId, apiKey, "/api/v1/withdrawals/session", {
            clientId, websiteUsernameId: userId, customerName: profileData.customerName, withdrawalAmount: 100, currency: "MXN"
        }, "wd-" + userId);
        const portal = "/withdrawal-api/" + (opened.data.portalKey || opened.data.sessionId);
        return { portal, satDoc };
    };
    try {
        // 4A. Fecha contradictoria sin corroboración bancaria de RFC -> pending_review, perfil intacto.
        scenario = "birth";
        const { portal: pBirth } = await setupFlow("neg-birth", "u-birth", {
            customerName: "ANA MARIA GARCIA LOPEZ", nombres: "ANA MARIA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPEZ", fechaNacimiento: "1990-05-15"
        }, "ANA MARIA GARCIA LOPEZ");
        const s1 = await h.apiRequest("neg-birth", apiKey, pBirth + "/select-account", { clabe: CLABE });
        assert.equal(s1.status, 403);
        assert.equal(s1.data.scenario, "identity_check_required");
        await h.apiRequest("neg-birth", apiKey, pBirth + "/identity-check/document", { side: "front", image: JPEG, consent: true });
        const bRes = await h.apiRequest("neg-birth", apiKey, pBirth + "/identity-check/document", { side: "back", image: JPEG, consent: true });
        assert.equal(bRes.data.data.status, "review");
        assert.equal(bRes.data.data.ready, false);
        assert.equal(bRes.data.data.reviewReason, "IDENTITY_CORRECTION_PENDING_REVIEW");
        const profBirth = await WithdrawalProfile.findOne({ clientId: "neg-birth", websiteUsernameId: "u-birth" }).lean();
        assert.equal(profBirth.fiscalIdentity.fechaNacimiento, "1990-05-15");
        assert.equal(profBirth.identityVersion, 0);
        const corrBirth = await IdentityCorrection.findOne({ clientId: "neg-birth" }).lean();
        assert.equal(corrBirth.status, "pending_review");
        assert.equal(corrBirth.reason, "BIRTH_DATE_CONTRADICTION_REVIEW");

        // 4B. Titular distinto -> detiene en el frente sin consultar reverso ni padrones.
        scenario = "other_person";
        const callsBeforeOther = h.providerCalls.length;
        const { portal: pOther } = await setupFlow("neg-other", "u-other", {
            customerName: "ANA MARIA GARCIA LOPEZ", nombres: "ANA MARIA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPEZ", fechaNacimiento: "1990-05-15"
        }, "ANA MARIA GARCIA LOPEZ");
        const s2 = await h.apiRequest("neg-other", apiKey, pOther + "/select-account", { clabe: CLABE });
        assert.equal(s2.status, 403);
        assert.equal(s2.data.scenario, "identity_check_required");
        const oRes = await h.apiRequest("neg-other", apiKey, pOther + "/identity-check/document", { side: "front", image: JPEG, consent: true });
        assert.equal(oRes.data.data.status, "review");
        assert.equal(oRes.data.data.reviewReason, "NAME_REVIEW");
        assert.equal(h.providerCalls.length, callsBeforeOther + 1);
        assert.equal(await IdentityCorrection.countDocuments({ clientId: "neg-other" }), 0);

        // 4C. RFC previamente verificado ante SAT -> NO se sobreescribe automáticamente; evidencia SAT histórica permanece intacta.
        scenario = "sat_conflict";
        const { portal: pSat, satDoc } = await setupFlow("neg-sat", "u-sat", {
            customerName: "JAVIER ANTONIO BENITEZ ISAS", nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISAS", fechaNacimiento: "1990-05-15"
        }, "JAVIER ANTONIO BENITEZ ISLAS", { verifySat: true });
        const stSat = await h.apiRequest("neg-sat", apiKey, pSat + "/state");
        const candSat = stSat.data.reviews.find(r => r.canCollectIdentityEvidence);
        await h.apiRequest("neg-sat", apiKey, pSat + "/name-review/start", { verificationId: candSat.reviewVerificationId });
        await h.apiRequest("neg-sat", apiKey, pSat + "/identity-check/document", { side: "front", image: JPEG, consent: true });
        const satConflictRes = await h.apiRequest("neg-sat", apiKey, pSat + "/identity-check/document", { side: "back", image: JPEG, consent: true });
        assert.equal(satConflictRes.data.data.status, "review");
        assert.equal(satConflictRes.data.data.ready, false);
        const profSat = await WithdrawalProfile.findOne({ clientId: "neg-sat", websiteUsernameId: "u-sat" }).lean();
        assert.equal(profSat.fiscalIdentity.apellidoMaterno, "ISAS");
        assert.equal(profSat.fiscalIdentity.rfcSource, "sat_provider");
        assert.equal(profSat.fiscalIdentity.satValidationId, String(satDoc._id));
        const corrSat = await IdentityCorrection.findOne({ clientId: "neg-sat" }).lean();
        assert.equal(corrSat.status, "pending_review");
        assert.equal(corrSat.reason, "VERIFIED_RFC_CONFLICT_REVIEW");
        assert.equal(corrSat.preservedFiscalValidationId, String(satDoc._id));
        assert.ok(await FiscalRfcValidation.findById(satDoc._id).lean());
    } finally {
        await h.cleanup();
    }
});

test("5. Regresiones de auditoría: validación SAT pre-corrección nunca se reutiliza, RFC SAT con prefijo distinto reutiliza OCR y CURP con sexo X es compatible", async () => {
    const h = await startHarness({ providerHandler: standardOfficialProvider() });
    try {
        const clientId = "reg-sat-x";
        const userId = "player-sat-x";
        const sessionId = "sess-sat-x-1";
        const rfcBefore = generarRfc({
            nombres: "ANA MARIA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPEZ", fechaNacimiento: "1990-05-15"
        }).rfc;

        // 5A. Validación SAT previa a una corrección (identityVersion=0) JAMÁS se reutiliza tras cambiar identidad (identityVersion=1).
        const createdBefore = new Date(Date.now() - 60000);
        await FiscalRfcValidation.create({
            clientId,
            websiteUsernameId: userId,
            sessionId,
            kycReferenceId: "kyc-sat-x",
            identityVersion: 0,
            verificationId: "0".repeat(24),
            rfc: rfcBefore,
            status: "verified",
            provider: "verificamex_sat",
            satValid: true,
            nameMatch: true,
            birthDateMatch: true,
            registeredName: "ANA MARIA GARCIA LOPEZ",
            checkedAt: createdBefore,
            createdAt: createdBefore
        });

        const correctedProfile = {
            kycReferenceId: "kyc-sat-x",
            webSiteKycStatus: "verified",
            identityVersion: 1,
            lastIdentityCorrectedAt: new Date(),
            fiscalIdentity: {
                nombres: "ANA MARIA",
                apellidoPaterno: "GARCIA",
                apellidoMaterno: "LOPEZ",
                fechaNacimiento: "1990-05-15",
                rfc: rfcBefore,
                rfcSource: "calculated"
            }
        };
        await assert.rejects(
            () => validateCapturedRfc(
                { session: { clientId, websiteUsernameId: userId, sessionId }, profile: correctedProfile, verificationId: "0".repeat(24), rfc: rfcBefore, requestId: "req-1" },
                { query: async () => { throw new Error("No debe consultar ni reutilizar SAT previo"); } }
            ),
            error => error.status === 409 && error.code === "RFC_IDENTITY_CHANGED"
        );
        // El registro histórico de SAT se conserva intacto para auditoría.
        assert.equal(await FiscalRfcValidation.countDocuments({ clientId, sessionId, rfc: rfcBefore }), 1);

        // 5B. RFC confirmado ante SAT con prefijo de 4 letras distinto al calculado (misma fecha) conserva huella OCR reutilizable y aprueba documento sin repetir OCR.
        const baseProfile = {
            customerName: "ANA MARIA GARCIA LOPEZ",
            webSiteKycStatus: "verified",
            kycReferenceId: "kyc-sat-x",
            fiscalIdentity: {
                nombres: "ANA MARIA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPEZ",
                fechaNacimiento: "1990-05-15", rfc: rfcBefore, rfcSource: "calculated"
            }
        };
        const satAltPrefixProfile = {
            ...baseProfile,
            fiscalIdentity: { ...baseProfile.fiscalIdentity, rfc: "GXLX900515AB1", rfcSource: "sat_provider" }
        };
        const fpBefore = computeIdentityCoreFingerprint({ clientId, websiteUsernameId: userId, sessionId, profile: baseProfile, clabe: CLABE, verificationId: "0".repeat(24), bankName: "ANA MARIA GARCIA LOPEZ", policyFingerprint: "pf-1", key: evidenceKey(EVIDENCE_KEY), storedCurp: "GALA900515MDFRPN00" });
        const fpAfterSat = computeIdentityCoreFingerprint({ clientId, websiteUsernameId: userId, sessionId, profile: satAltPrefixProfile, clabe: CLABE, verificationId: "0".repeat(24), bankName: "ANA MARIA GARCIA LOPEZ", policyFingerprint: "pf-1", key: evidenceKey(EVIDENCE_KEY), storedCurp: "GALA900515MDFRPN00" });
        assert.equal(fpBefore, fpAfterSat);

        const docEval = evaluateWithdrawalDocument(
            {
                nombres: "ANA MARIA",
                primer_apellido: "GARCIA",
                segundo_apellido: "LOPEZ",
                fecha_nacimiento: "1990-05-15",
                curp: "GALA900515XDFRPN09",
                vigencia: String(new Date().getUTCFullYear() + 2)
            },
            satAltPrefixProfile,
            { verifiedBeneficiaryName: "ANA MARIA GARCIA LOPEZ", bankEvidenceConfirmed: true, bankDataMatchesClabe: true, source: "stp" }
        );
        assert.equal(docEval.match, true, JSON.stringify(docEval));

        // 5C. CURP no binaria (sexo X, INE 2023) es aceptada de extremo a extremo (standalone + RENAPO oficial)
        // y evidencia SAT de identityVersion=0 no se reutiliza en PLD tras incrementar identityVersion=1.
        const standaloneCurp = standaloneIdentityInput("curp_renapo", {
            websiteUsernameId: userId,
            consent: true,
            curp: "GALA900515XDFRPN09"
        });
        assert.equal(standaloneCurp.curp, "GALA900515XDFRPN09");

        const renapoX = await validateCurpRenapo(
            { curp: "GALA900515XDFRPN09" },
            {
                send: async () => ({
                    ok: true,
                    json: async () => ({
                        data: {
                            citizen: {
                                status: true,
                                codigo: 0,
                                registros: [{ curp: "GALA900515XDFRPN09", nombres: "ANA MARIA", primerApellido: "GARCIA", segundoApellido: "LOPEZ", fechaNacimiento: "15/05/1990" }]
                            }
                        }
                    })
                })
            }
        );
        assert.equal(renapoX.checked, true);
        assert.equal(renapoX.valid, true);

        const oldSatEvidence = {
            _id: "507f1f77bcf86cd799439011",
            clientId,
            websiteUsernameId: userId,
            kycReferenceId: "kyc-sat-x",
            identityVersion: 0,
            provider: "verificamex_sat",
            status: "verified",
            satValid: true,
            nameMatch: true,
            birthDateMatch: true,
            rfc: rfcBefore,
            registeredName: "ANA MARIA GARCIA LOPEZ",
            checkedAt: createdBefore,
            createdAt: createdBefore
        };
        const pldReusableAfterCorrection = reusablePldFiscalEvidence(
            oldSatEvidence,
            {
                ...correctedProfile,
                clientId,
                websiteUsernameId: userId,
                customerName: "ANA MARIA GARCIA LOPEZ",
                fiscalIdentity: {
                    ...correctedProfile.fiscalIdentity,
                    rfcSource: "sat_provider",
                    suppliedRfc: rfcBefore,
                    satValidationId: String(oldSatEvidence._id)
                }
            },
            { nombres: "ANA MARIA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPEZ", fechaNacimiento: "1990-05-15" }
        );
        assert.equal(pldReusableAfterCorrection, false);
    } finally {
        await h.cleanup();
    }
});
