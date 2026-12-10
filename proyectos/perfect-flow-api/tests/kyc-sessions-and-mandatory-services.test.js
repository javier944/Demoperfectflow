import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { runStandaloneIdentityOperation } from "../src/services/standaloneIdentityOperation.service.js";
import { isValidCurpCheckDigit } from "../src/services/awsIdentity.service.js";
import {
    COMMERCIAL_SERVICE_IDS,
    KYC_SESSION_PRESETS,
    buildDefaultMerchantProductPolicy,
    saveMerchantProductPolicy
} from "../src/services/merchantProductPolicy.service.js";
import { buildSessionCompositionOverview } from "../src/services/sessionCatalog.service.js";
import { defaultBankProviderPolicy } from "../src/utils/bankProviderPolicy.js";
import { BILLING_EVENT_TYPES } from "../src/config/billingEvents.js";

const TEST_KEY = "b".repeat(64);
const ADMIN = { userId: "admin-1", username: "admin", role: "admin" };

function makeMemoryProductStore() {
    const docs = [];
    return {
        docs,
        findOne: filter => {
            const matched = docs.filter(d => Object.entries(filter).every(([k, v]) => d[k] === v));
            return {
                sort: () => ({ lean: async () => (matched.length ? { ...matched[matched.length - 1] } : null) }),
                lean: async () => (matched.length ? { ...matched[matched.length - 1] } : null)
            };
        },
        create: async row => {
            const copy = { ...row };
            docs.push(copy);
            return copy;
        }
    };
}

function makeMemoryOpStore() {
    const docs = [];
    return {
        docs,
        findOne: filter => ({
            select: () => ({
                lean: async () => {
                    const hit = docs.find(d => Object.entries(filter).every(([k, v]) => d[k] === v));
                    return hit ? { ...hit } : null;
                }
            })
        }),
        create: async row => { docs.push({ ...row }); return row; },
        updateOne: async (filter, update) => {
            const hit = docs.find(d => Object.entries(filter).every(([k, v]) => d[k] === v));
            if (!hit) return { matchedCount: 0 };
            if (update.$set) Object.assign(hit, update.$set);
            return { matchedCount: 1 };
        }
    };
}

test("Standalone APIs name_matching and ine_document_math run deterministically and emit dedicated $0 external billing events", async () => {
    assert.ok(BILLING_EVENT_TYPES.includes("name_matching"));
    assert.ok(BILLING_EVENT_TYPES.includes("ine_document_math"));
    assert.ok(BILLING_EVENT_TYPES.includes("pld_identity_verification_internal"));

    const productStore = makeMemoryProductStore();
    const opStore = makeMemoryOpStore();
    const bills = [];
    const env = { IDENTITY_SERVICE_EVIDENCE_KEY: TEST_KEY };

    const exact = await runStandaloneIdentityOperation({
        clientId: "1",
        serviceId: "name_matching",
        idempotencyKey: "nm-exact-001",
        body: {
            websiteUsernameId: "player-nm-1",
            consent: true,
            expectedName: "JAVIER ANTONIO BENITEZ ISLAS",
            receivedName: "Javier Antonio Benitez Islas"
        }
    }, {
        env,
        store: opStore,
        productPolicyStore: productStore,
        transaction: async fn => fn(null),
        bill: async payload => bills.push(payload)
    });
    assert.equal(exact.status, "completed");
    assert.equal(exact.provider, "perfectflow");
    assert.equal(exact.billingEventType, "name_matching");
    assert.equal(exact.result.match, true);
    assert.equal(exact.result.score, 100);
    assert.equal(bills[0].eventType, "name_matching");
    assert.equal(bills[0].verificationSource, "perfectflow");

    const spelling = await runStandaloneIdentityOperation({
        clientId: "1",
        serviceId: "name_matching",
        idempotencyKey: "nm-spell-002",
        body: {
            websiteUsernameId: "player-nm-1",
            consent: true,
            expectedName: "JAVIER ANTONIO BENITEZ ISAS",
            receivedName: "JAVIER ANTONIO BENITEZ ISLAS",
            mode: "balanced"
        }
    }, {
        env,
        store: opStore,
        productPolicyStore: productStore,
        transaction: async fn => fn(null),
        bill: async payload => bills.push(payload)
    });
    assert.equal(spelling.result.match, false);
    assert.equal(spelling.result.decision, "review");
    assert.equal(spelling.result.minorSpellingDifference, true);

    const curpPrefix = "LOGA900515MDFPRN0";
    const validCurp = Array.from({ length: 10 }, (_, d) => `${curpPrefix}${d}`).find(isValidCurpCheckDigit);
    assert.ok(validCurp, "Debe generar una CURP sintetica con digito verificador RENAPO valido");

    const mathRes = await runStandaloneIdentityOperation({
        clientId: "1",
        serviceId: "ine_document_math",
        idempotencyKey: "math-001",
        body: {
            websiteUsernameId: "player-nm-1",
            consent: true,
            frontFields: {
                nombres: "ANA MARIA",
                primer_apellido: "LOPEZ",
                segundo_apellido: "GARCIA",
                fecha_nacimiento: "1990-05-15",
                curp: validCurp
            }
        }
    }, {
        env,
        store: opStore,
        productPolicyStore: productStore,
        transaction: async fn => fn(null),
        bill: async payload => bills.push(payload)
    });
    assert.equal(mathRes.status, "completed");
    assert.equal(mathRes.provider, "perfectflow");
    assert.equal(mathRes.billingEventType, "ine_document_math");
    assert.equal(mathRes.result.valid, true);
    assert.equal(mathRes.result.curpCheckDigit, true);
    assert.equal(mathRes.result.curpFrontBirthMatch, true);
    assert.ok(typeof mathRes.result.rfcRecalculado === "string" && mathRes.result.rfcRecalculado.length === 13);
    assert.equal(bills[2].eventType, "ine_document_math");
});

test("MerchantProductPolicy enforces mandatory name_matching, ine_document_math, face_comparison dependencies, and manual bank separation", async () => {
    for (const id of ["bank_validation_manual", "name_matching", "ine_document_math", "withdrawal_management"]) {
        assert.ok(COMMERCIAL_SERVICE_IDS.includes(id));
    }

    const store = makeMemoryProductStore();
    const base = buildDefaultMerchantProductPolicy({
        standaloneServices: {
            ine_ocr_front: { enabled: true },
            ine_ocr_back: { enabled: true },
            face_liveness: { enabled: true },
            face_comparison: { enabled: true }
        },
        pldActive: false
    });

    // 1. KYC sin name_matching -> rechazado 400
    await assert.rejects(
        () => saveMerchantProductPolicy("1", {
            expectedVersion: 0,
            changeId: randomUUID(),
            reason: "Prueba rechazo KYC sin match de nombres obligatorio",
            services: { ...base.services, name_matching: { contracted: true, enabled: false } },
            sessions: { ...base.sessions, account_verification: { contracted: false, enabled: false }, withdrawal: { contracted: false, enabled: false } },
            sessionCompositions: { identity_verification: { preset: "custom", requiredServices: ["ine_ocr_front", "ine_document_math"] } }
        }, ADMIN, {}, store),
        err => err.status === 400 && err.code === "INCOMPATIBLE_PRODUCT_POLICY" && /name_matching/i.test(err.message)
    );

    // 2. KYC con OCR pero sin ine_document_math -> rechazado 400
    await assert.rejects(
        () => saveMerchantProductPolicy("1", {
            expectedVersion: 0,
            changeId: randomUUID(),
            reason: "Prueba rechazo KYC con OCR sin validacion matematica obligatoria",
            services: { ...base.services, ine_document_math: { contracted: true, enabled: false } },
            sessions: { ...base.sessions, account_verification: { contracted: false, enabled: false }, withdrawal: { contracted: false, enabled: false } },
            sessionCompositions: { identity_verification: { preset: "custom", requiredServices: ["ine_ocr_front", "name_matching"] } }
        }, ADMIN, {}, store),
        err => err.status === 400 && err.code === "INCOMPATIBLE_PRODUCT_POLICY" && /ine_document_math/i.test(err.message)
    );

    // 3. KYC con face_comparison sin face_liveness -> rechazado 400
    await assert.rejects(
        () => saveMerchantProductPolicy("1", {
            expectedVersion: 0,
            changeId: randomUUID(),
            reason: "Prueba rechazo comparacion facial sin prueba de vida",
            services: base.services,
            sessions: { ...base.sessions, account_verification: { contracted: false, enabled: false }, withdrawal: { contracted: false, enabled: false } },
            sessionCompositions: { identity_verification: { preset: "custom", requiredServices: ["ine_ocr_front", "ine_document_math", "name_matching", "face_comparison"] } }
        }, ADMIN, {}, store),
        err => err.status === 400 && err.code === "INCOMPATIBLE_PRODUCT_POLICY" && /Prueba de vida/i.test(err.message)
    );

    // 4. Verificacion bancaria funciona con SOLO validacion bancaria manual + name_matching obligatorio, y KYC Biometrico en paquete unico
    const saved = await saveMerchantProductPolicy("1", {
        expectedVersion: 0,
        changeId: randomUUID(),
        reason: "Configurar KYC Biometrico en paquete unico y validacion bancaria solo manual",
        services: {
            ...base.services,
            bank_validation: { contracted: true, enabled: false },
            bank_validation_manual: { contracted: true, enabled: true }
        },
        sessions: {
            account_verification: { contracted: true, enabled: true },
            identity_verification: { contracted: true, enabled: true },
            pld_expedient: { contracted: false, enabled: false },
            withdrawal: { contracted: true, enabled: true }
        },
        sessionBillingModes: { identity_verification: "package" },
        sessionCompositions: {
            identity_verification: {
                preset: "kyc_biometric",
                requiredServices: [...KYC_SESSION_PRESETS.kyc_biometric.requiredServices]
            }
        }
    }, ADMIN, {}, store);

    assert.equal(saved.version, 1);
    assert.equal(saved.sessionBillingModes.identity_verification, "package");
    assert.equal(saved.sessionCompositions.identity_verification.preset, "kyc_biometric");
    assert.deepEqual(saved.sessionCompositions.identity_verification.requiredServices, [...KYC_SESSION_PRESETS.kyc_biometric.requiredServices]);

    // 5. Catalogo agrupa en los 3 bloques (kyc, kyc_pld, additional) con alias /api/v1/kyc-sessions
    const overview = buildSessionCompositionOverview({
        clientId: "1",
        bankPolicy: defaultBankProviderPolicy(),
        productPolicy: saved,
        standalone: {
            policy: { version: 1, services: { ine_ocr_front: { enabled: true, primaryProvider: "perfect_flow_ocr" }, ine_ocr_back: { enabled: true, primaryProvider: "perfect_flow_ocr" }, face_liveness: { enabled: true, primaryProvider: "perfect_flow_liveness" }, face_comparison: { enabled: true, primaryProvider: "perfect_flow_liveness" } } },
            configured: { ine_ocr_front: { perfect_flow_ocr: true }, ine_ocr_back: { perfect_flow_ocr: true }, face_liveness: { perfect_flow_liveness: true }, face_comparison: { perfect_flow_liveness: true } }
        },
        env: { VERIFICAMEX_API_KEY: "test-key" }
    });
    const kyc = overview.sessions.find(s => s.id === "identity_verification");
    const pld = overview.sessions.find(s => s.id === "pld_expedient");
    const bank = overview.sessions.find(s => s.id === "account_verification");
    assert.equal(kyc.block, "kyc");
    assert.equal(kyc.endpoint, "/api/v1/identity-sessions");
    assert.equal(kyc.aliasEndpoint, "/api/v1/kyc-sessions");
    assert.equal(pld.block, "kyc_pld");
    assert.equal(bank.block, "additional");
    assert.ok(overview.individualServices.some(s => s.id === "name_matching"));
    assert.ok(overview.individualServices.some(s => s.id === "ine_document_math"));
    assert.ok(overview.individualServices.some(s => s.id === "bank_validation_manual"));
    assert.ok(overview.individualServices.some(s => s.id === "withdrawal_management"));
});
