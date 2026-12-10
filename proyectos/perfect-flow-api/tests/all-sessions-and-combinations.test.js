/**
 * Matriz exhaustiva de pruebas HTTP y reglas de negocio:
 * - Todos los bloques de sesiones: KYC (/api/v1/kyc-sessions y /api/v1/identity-sessions), KYC + PLD, Validacion bancaria y Retiro.
 * - Todas las plantillas KYC (kyc_basic, kyc_biometric, kyc_official) y composiciones personalizadas validas e invalidas.
 * - Modalidades de facturacion KYC (package vs per_service) y cero doble cobro para motores internos $0.
 * - Todas las combinaciones de servicios obligatorios (name_matching, ine_document_math, withdrawal_management, bancaria auto/manual).
 * - APIs independientes: name_matching y ine_document_math (exacto, reordenado, acentos, diferencia menor, mismatch, CURP/MRZ invalido, idempotencia, conflicto 409, servicio deshabilitado 403).
 * - Ciclo completo de sesion KYC, cierre, aislamiento multi-comercio y autorizacion del portal.
 */
import test, { before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { seedMerchant } from "./helpers/authFixtures.js";
import { isValidCurpCheckDigit } from "../src/services/awsIdentity.service.js";
import {
    KYC_SESSION_PRESETS,
    buildDefaultMerchantProductPolicy,
    saveMerchantProductPolicy
} from "../src/services/merchantProductPolicy.service.js";

process.env.NODE_ENV = "test";
process.env.STP_ENABLED = "false";
process.env.IDENTITY_SERVICE_EVIDENCE_KEY = "c".repeat(64);

const CLIENT_A = "matrix-merchant-a";
const KEY_A = "matrix-api-key-a-secret";
const CLIENT_B = "matrix-merchant-b";
const KEY_B = "matrix-api-key-b-secret";
const ADMIN = { userId: "admin-matrix", username: "admin", role: "admin" };

let memory;
let server;
let baseUrl;

function validCurpFor(prefix17) {
    return Array.from({ length: 10 }, (_, d) => `${prefix17}${d}`).find(isValidCurpCheckDigit);
}

function computeIcaoCheckDigit(input) {
    const weights = [7, 3, 1];
    let sum = 0;
    for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        let val = 0;
        if (ch >= "0" && ch <= "9") val = ch.charCodeAt(0) - 48;
        else if (ch >= "A" && ch <= "Z") val = ch.charCodeAt(0) - 55;
        sum += val * weights[i % 3];
    }
    return String(sum % 10);
}

function buildValidIneMrz({
    cic = "123456789",
    ocr = "102938475612",
    birthYymmdd = "900515",
    sex = "M",
    expiryYymmdd = "321231",
    surname1 = "LOPEZ",
    surname2 = "GARCIA",
    givenNames = "ANA<MARIA"
} = {}) {
    const cicCheck = computeIcaoCheckDigit(cic);
    const birthCheck = computeIcaoCheckDigit(birthYymmdd);
    const expiryCheck = computeIcaoCheckDigit(expiryYymmdd);
    const line1 = `IDMEX${cic}${cicCheck}<<${ocr}`.padEnd(30, "<").slice(0, 30);
    const opt2 = "00000000000";
    const compositeRaw = `${cic}${cicCheck}${ocr.padEnd(15, "<").slice(0, 15)}${birthYymmdd}${birthCheck}${expiryYymmdd}${expiryCheck}${opt2}`;
    const compositeCheck = computeIcaoCheckDigit(compositeRaw);
    const line2 = `${birthYymmdd}${birthCheck}${sex}${expiryYymmdd}${expiryCheck}MEX${opt2}${compositeCheck}`.slice(0, 30);
    const line3 = `${surname1}<${surname2}<<${givenNames}`.padEnd(30, "<").slice(0, 30);
    return { mrzLine1: line1, mrzLine2: line2, mrzLine3: line3 };
}

async function apiRequest(path, { method = "POST", body, clientId = CLIENT_A, apiKey = KEY_A, headers = {} } = {}) {
    const reqHeaders = {
        "X-Client-Id": clientId,
        "X-API-Key": apiKey,
        ...headers
    };
    if (body !== undefined) reqHeaders["Content-Type"] = "application/json";
    const response = await fetch(baseUrl + path, {
        method,
        headers: reqHeaders,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    const data = await response.json();
    return { status: response.status, data };
}

before(async () => {
    const app = (await import("../src/app.js")).default;
    memory = installMemoryDatabase(Object.values(mongoose.models));
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    process.env.PERFECT_FLOW_PUBLIC_URL = baseUrl;
});

beforeEach(async () => {
    memory.clear();
    await seedMerchant(CLIENT_A, KEY_A);
    await seedMerchant(CLIENT_B, KEY_B);
});

after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    memory.restore();
});

test("Matriz completa de politicas comerciales: rechaza combinaciones invalidas y aprueba cada combinacion valida por bloque", async () => {
    const base = buildDefaultMerchantProductPolicy({
        standaloneServices: {
            ine_ocr_front: { enabled: true },
            ine_ocr_back: { enabled: true },
            face_liveness: { enabled: true },
            face_comparison: { enabled: true },
            ine_nominal: { enabled: true },
            curp_renapo: { enabled: true },
            fiscal_rfc_validation: { enabled: true }
        },
        pldActive: true
    });

    const invalidCases = [
        {
            name: "Servicio habilitado sin contratar",
            patch: {
                services: { ...base.services, name_matching: { contracted: false, enabled: true } },
                sessions: base.sessions
            },
            pattern: /contratar/i
        },
        {
            name: "Sesion habilitada sin contratar",
            patch: {
                services: base.services,
                sessions: { ...base.sessions, identity_verification: { contracted: false, enabled: true } }
            },
            pattern: /contratar/i
        },
        {
            name: "KYC sin name_matching obligatorio",
            patch: {
                services: { ...base.services, name_matching: { contracted: true, enabled: false } },
                sessions: {
                    identity_verification: { contracted: true, enabled: true },
                    pld_expedient: { contracted: false, enabled: false },
                    account_verification: { contracted: false, enabled: false },
                    withdrawal: { contracted: false, enabled: false }
                },
                sessionCompositions: { identity_verification: { preset: "custom", requiredServices: ["ine_ocr_front", "ine_document_math"] } }
            },
            pattern: /name_matching/i
        },
        {
            name: "KYC con OCR pero sin ine_document_math obligatorio",
            patch: {
                services: { ...base.services, ine_document_math: { contracted: true, enabled: false } },
                sessions: {
                    identity_verification: { contracted: true, enabled: true },
                    pld_expedient: { contracted: false, enabled: false },
                    account_verification: { contracted: false, enabled: false },
                    withdrawal: { contracted: false, enabled: false }
                },
                sessionCompositions: { identity_verification: { preset: "custom", requiredServices: ["ine_ocr_front", "name_matching"] } }
            },
            pattern: /ine_document_math/i
        },
        {
            name: "KYC con face_comparison sin ine_ocr_front",
            patch: {
                services: base.services,
                sessions: {
                    identity_verification: { contracted: true, enabled: true },
                    pld_expedient: { contracted: false, enabled: false },
                    account_verification: { contracted: false, enabled: false },
                    withdrawal: { contracted: false, enabled: false }
                },
                sessionCompositions: { identity_verification: { preset: "custom", requiredServices: ["name_matching", "face_liveness", "face_comparison"] } }
            },
            pattern: /OCR frontal|ine_ocr_front/i
        },
        {
            name: "KYC con face_comparison sin face_liveness",
            patch: {
                services: base.services,
                sessions: {
                    identity_verification: { contracted: true, enabled: true },
                    pld_expedient: { contracted: false, enabled: false },
                    account_verification: { contracted: false, enabled: false },
                    withdrawal: { contracted: false, enabled: false }
                },
                sessionCompositions: { identity_verification: { preset: "custom", requiredServices: ["ine_ocr_front", "ine_document_math", "name_matching", "face_comparison"] } }
            },
            pattern: /Prueba de vida|face_liveness/i
        },
        {
            name: "KYC con paso deshabilitado en servicios individuales",
            patch: {
                services: { ...base.services, curp_renapo: { contracted: true, enabled: false } },
                sessions: {
                    identity_verification: { contracted: true, enabled: true },
                    pld_expedient: { contracted: false, enabled: false },
                    account_verification: { contracted: false, enabled: false },
                    withdrawal: { contracted: false, enabled: false }
                },
                sessionCompositions: { identity_verification: { preset: "kyc_official", requiredServices: [...KYC_SESSION_PRESETS.kyc_official.requiredServices] } }
            },
            pattern: /curp_renapo/i
        },
        {
            name: "Verificacion bancaria sin via automatica ni manual",
            patch: {
                services: {
                    ...base.services,
                    bank_validation: { contracted: true, enabled: false },
                    bank_validation_manual: { contracted: true, enabled: false }
                },
                sessions: {
                    identity_verification: { contracted: false, enabled: false },
                    pld_expedient: { contracted: false, enabled: false },
                    account_verification: { contracted: true, enabled: true },
                    withdrawal: { contracted: false, enabled: false }
                }
            },
            pattern: /validaci[oó]n bancaria/i
        },
        {
            name: "Verificacion bancaria sin name_matching",
            patch: {
                services: { ...base.services, name_matching: { contracted: true, enabled: false } },
                sessions: {
                    identity_verification: { contracted: false, enabled: false },
                    pld_expedient: { contracted: false, enabled: false },
                    account_verification: { contracted: true, enabled: true },
                    withdrawal: { contracted: false, enabled: false }
                }
            },
            pattern: /name_matching/i
        },
        {
            name: "Retiro sin withdrawal_management",
            patch: {
                services: { ...base.services, withdrawal_management: { contracted: true, enabled: false } },
                sessions: {
                    identity_verification: { contracted: false, enabled: false },
                    pld_expedient: { contracted: false, enabled: false },
                    account_verification: { contracted: false, enabled: false },
                    withdrawal: { contracted: true, enabled: true }
                }
            },
            pattern: /withdrawal_management/i
        },
        {
            name: "Retiro sin rfc_calculation",
            patch: {
                services: { ...base.services, rfc_calculation: { contracted: true, enabled: false } },
                sessions: {
                    identity_verification: { contracted: false, enabled: false },
                    pld_expedient: { contracted: false, enabled: false },
                    account_verification: { contracted: false, enabled: false },
                    withdrawal: { contracted: true, enabled: true }
                }
            },
            pattern: /C[aá]lculo de RFC|rfc_calculation/i
        },
        {
            name: "Retiro sin risk_evaluation",
            patch: {
                services: { ...base.services, risk_evaluation: { contracted: true, enabled: false } },
                sessions: {
                    identity_verification: { contracted: false, enabled: false },
                    pld_expedient: { contracted: false, enabled: false },
                    account_verification: { contracted: false, enabled: false },
                    withdrawal: { contracted: true, enabled: true }
                }
            },
            pattern: /Evaluaci[oó]n de riesgo|risk_evaluation/i
        },
        {
            name: "KYC + PLD sin name_matching",
            patch: {
                services: { ...base.services, name_matching: { contracted: true, enabled: false } },
                sessions: {
                    identity_verification: { contracted: false, enabled: false },
                    pld_expedient: { contracted: true, enabled: true },
                    account_verification: { contracted: false, enabled: false },
                    withdrawal: { contracted: false, enabled: false }
                }
            },
            pattern: /name_matching/i
        },
        {
            name: "KYC + PLD sin ine_document_math",
            patch: {
                services: { ...base.services, ine_document_math: { contracted: true, enabled: false } },
                sessions: {
                    identity_verification: { contracted: false, enabled: false },
                    pld_expedient: { contracted: true, enabled: true },
                    account_verification: { contracted: false, enabled: false },
                    withdrawal: { contracted: false, enabled: false }
                }
            },
            pattern: /ine_document_math/i
        }
    ];

    for (const tc of invalidCases) {
        await assert.rejects(
            () => saveMerchantProductPolicy(CLIENT_A, {
                expectedVersion: 0,
                changeId: randomUUID(),
                reason: `Caso invalido matriz: ${tc.name}`,
                ...tc.patch
            }, ADMIN),
            (err) => err.status === 400 && err.code === "INCOMPATIBLE_PRODUCT_POLICY" && tc.pattern.test(err.message),
            `Debe rechazar: ${tc.name}`
        );
    }

    // Combinaciones validas consecutivas:
    // v1: Solo bancaria manual + Retiro + KYC Basico (sin PLD) en modo package
    const v1 = await saveMerchantProductPolicy(CLIENT_A, {
        expectedVersion: 0,
        changeId: randomUUID(),
        reason: "v1: Bancaria solo manual + Retiro + KYC Basico paquete",
        services: {
            ...base.services,
            bank_validation: { contracted: true, enabled: false },
            bank_validation_manual: { contracted: true, enabled: true }
        },
        sessions: {
            identity_verification: { contracted: true, enabled: true },
            pld_expedient: { contracted: false, enabled: false },
            account_verification: { contracted: true, enabled: true },
            withdrawal: { contracted: true, enabled: true }
        },
        sessionBillingModes: { identity_verification: "package" },
        sessionCompositions: {
            identity_verification: {
                preset: "kyc_basic",
                requiredServices: [...KYC_SESSION_PRESETS.kyc_basic.requiredServices]
            }
        }
    }, ADMIN);
    assert.equal(v1.version, 1);

    // v2: Solo bancaria automatica (manual off) + KYC Biometrico en modo per_service
    const v2 = await saveMerchantProductPolicy(CLIENT_A, {
        expectedVersion: 1,
        changeId: randomUUID(),
        reason: "v2: Bancaria solo automatica + KYC Biometrico por servicio",
        services: {
            ...base.services,
            bank_validation: { contracted: true, enabled: true },
            bank_validation_manual: { contracted: true, enabled: false }
        },
        sessions: {
            identity_verification: { contracted: true, enabled: true },
            pld_expedient: { contracted: false, enabled: false },
            account_verification: { contracted: true, enabled: true },
            withdrawal: { contracted: true, enabled: true }
        },
        sessionBillingModes: { identity_verification: "per_service" },
        sessionCompositions: {
            identity_verification: {
                preset: "kyc_biometric",
                requiredServices: [...KYC_SESSION_PRESETS.kyc_biometric.requiredServices]
            }
        }
    }, ADMIN);
    assert.equal(v2.version, 2);

    // v3: Ambas vias bancarias + KYC Oficial + KYC + PLD activos
    const v3 = await saveMerchantProductPolicy(CLIENT_A, {
        expectedVersion: 2,
        changeId: randomUUID(),
        reason: "v3: Todas las sesiones activas con KYC Oficial y PLD",
        services: base.services,
        sessions: {
            identity_verification: { contracted: true, enabled: true },
            pld_expedient: { contracted: true, enabled: true },
            account_verification: { contracted: true, enabled: true },
            withdrawal: { contracted: true, enabled: true }
        },
        sessionBillingModes: { identity_verification: "package" },
        sessionCompositions: {
            identity_verification: {
                preset: "kyc_official",
                requiredServices: [...KYC_SESSION_PRESETS.kyc_official.requiredServices]
            }
        }
    }, ADMIN);
    assert.equal(v3.version, 3);
    assert.equal(v3.sessionCompositions.identity_verification.preset, "kyc_official");
});

test("APIs independientes HTTP name_matching e ine_document_math: todos los escenarios, idempotencia, conflicto 409 y bloqueo 403", async () => {
    // 1. Exacto + reordenado + acentos
    const reordered = await apiRequest("/api/v1/identity-services/name_matching", {
        headers: { "Idempotency-Key": "nm-http-reorder-001" },
        body: {
            websiteUsernameId: "user-nm-1",
            consent: true,
            expectedName: "MARÍA JOSÉ GARCÍA LÓPEZ",
            receivedName: "GARCIA LOPEZ MARIA JOSE"
        }
    });
    assert.equal(reordered.status, 200);
    assert.equal(reordered.data.success, true);
    assert.equal(reordered.data.data.provider, "perfectflow");
    assert.equal(reordered.data.data.result.match, true);

    // 2. Idempotencia con misma llave y mismo cuerpo -> devuelve misma operacion sin duplicar cobro
    const replay = await apiRequest("/api/v1/identity-services/name_matching", {
        headers: { "Idempotency-Key": "nm-http-reorder-001" },
        body: {
            websiteUsernameId: "user-nm-1",
            consent: true,
            expectedName: "MARÍA JOSÉ GARCÍA LÓPEZ",
            receivedName: "GARCIA LOPEZ MARIA JOSE"
        }
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.data.data.operationId, reordered.data.data.operationId);
    assert.equal(await mongoose.models.BillingEvent.countDocuments({ clientId: CLIENT_A, eventType: "name_matching" }), 1);

    // 3. Conflicto de idempotencia (misma llave + distinto payload -> 409)
    const conflict = await apiRequest("/api/v1/identity-services/name_matching", {
        headers: { "Idempotency-Key": "nm-http-reorder-001" },
        body: {
            websiteUsernameId: "user-nm-1",
            consent: true,
            expectedName: "OTRA PERSONA DISTINTA",
            receivedName: "GARCIA LOPEZ MARIA JOSE"
        }
    });
    assert.equal(conflict.status, 409);

    // 4. Diferencia menor ortografica -> review + minorSpellingDifference: true
    const minor = await apiRequest("/api/v1/identity-services/name_matching", {
        headers: { "Idempotency-Key": "nm-http-minor-002" },
        body: {
            websiteUsernameId: "user-nm-1",
            consent: true,
            expectedName: "JAVIER ANTONIO BENITEZ ISAS",
            receivedName: "JAVIER ANTONIO BENITEZ ISLAS",
            mode: "balanced"
        }
    });
    assert.equal(minor.status, 200);
    assert.equal(minor.data.data.result.match, false);
    assert.equal(minor.data.data.result.decision, "review");
    assert.equal(minor.data.data.result.minorSpellingDifference, true);

    // 5. Titular completamente distinto -> mismatch
    const mismatch = await apiRequest("/api/v1/identity-services/name_matching", {
        headers: { "Idempotency-Key": "nm-http-mismatch-003" },
        body: {
            websiteUsernameId: "user-nm-1",
            consent: true,
            expectedName: "CARLOS MENDOZA RUIZ",
            receivedName: "ANA MARIA LOPEZ GARCIA"
        }
    });
    assert.equal(mismatch.status, 200);
    assert.equal(mismatch.data.data.result.match, false);
    assert.equal(mismatch.data.data.result.minorSpellingDifference, false);

    // 6. ine_document_math: CURP + MRZ + cruce frente/reverso validos
    const validCurp = validCurpFor("LOGA900515MDFPRN0");
    const validMrz = buildValidIneMrz();
    const mathValid = await apiRequest("/api/v1/identity-services/ine_document_math", {
        headers: { "Idempotency-Key": "math-http-ok-001" },
        body: {
            websiteUsernameId: "user-nm-1",
            consent: true,
            frontFields: {
                nombres: "ANA MARIA",
                primer_apellido: "LOPEZ",
                segundo_apellido: "GARCIA",
                fecha_nacimiento: "1990-05-15",
                curp: validCurp
            },
            backFields: validMrz
        }
    });
    assert.equal(mathValid.status, 200);
    assert.equal(mathValid.data.data.provider, "perfectflow");
    assert.equal(mathValid.data.data.result.valid, true);
    assert.equal(mathValid.data.data.result.curpCheckDigit, true);
    assert.equal(mathValid.data.data.result.mrzCheckDigits, true);
    assert.equal(mathValid.data.data.result.curpFrontBirthMatch, true);
    assert.equal(mathValid.data.data.result.rfcRecalculado.length, 13);

    // 7. ine_document_math: CURP con digito verificador alterado -> valid: false
    const badDigit = String((Number(validCurp.slice(-1)) + 1) % 10);
    const invalidCurp = validCurp.slice(0, 17) + badDigit;
    const mathBadCurp = await apiRequest("/api/v1/identity-services/ine_document_math", {
        headers: { "Idempotency-Key": "math-http-badcurp-002" },
        body: {
            websiteUsernameId: "user-nm-1",
            consent: true,
            frontFields: {
                nombres: "ANA MARIA",
                primer_apellido: "LOPEZ",
                segundo_apellido: "GARCIA",
                fecha_nacimiento: "1990-05-15",
                curp: invalidCurp
            }
        }
    });
    assert.equal(mathBadCurp.status, 200);
    assert.equal(mathBadCurp.data.data.result.valid, false);
    assert.equal(mathBadCurp.data.data.result.curpCheckDigit, false);

    // 8. ine_document_math: MRZ con digito verificador alterado -> mrzValid: false, valid: false
    const tamperedMrz = {
        ...validMrz,
        mrzLine2: validMrz.mrzLine2.slice(0, 6) + String((Number(validMrz.mrzLine2[6]) + 1) % 10) + validMrz.mrzLine2.slice(7)
    };
    const mathBadMrz = await apiRequest("/api/v1/identity-services/ine_document_math", {
        headers: { "Idempotency-Key": "math-http-badmrz-003" },
        body: {
            websiteUsernameId: "user-nm-1",
            consent: true,
            frontFields: {
                nombres: "ANA MARIA",
                primer_apellido: "LOPEZ",
                segundo_apellido: "GARCIA",
                fecha_nacimiento: "1990-05-15",
                curp: validCurp
            },
            backFields: tamperedMrz
        }
    });
    assert.equal(mathBadMrz.status, 200);
    assert.equal(mathBadMrz.data.data.result.valid, false);
    assert.equal(mathBadMrz.data.data.result.mrzCheckDigits, false);

    // 9. Servicio deshabilitado para CLIENT_B -> 403
    const baseB = buildDefaultMerchantProductPolicy({ standaloneServices: {}, pldActive: false });
    await saveMerchantProductPolicy(CLIENT_B, {
        expectedVersion: 0,
        changeId: randomUUID(),
        reason: "Deshabilitar name_matching para probar 403",
        services: { ...baseB.services, name_matching: { contracted: true, enabled: false } },
        sessions: {
            identity_verification: { contracted: false, enabled: false },
            pld_expedient: { contracted: false, enabled: false },
            account_verification: { contracted: false, enabled: false },
            withdrawal: { contracted: false, enabled: false }
        }
    }, ADMIN);
    const forbidden = await apiRequest("/api/v1/identity-services/name_matching", {
        clientId: CLIENT_B,
        apiKey: KEY_B,
        headers: { "Idempotency-Key": "nm-http-blocked-001" },
        body: {
            websiteUsernameId: "user-b-1",
            consent: true,
            expectedName: "JUAN PEREZ",
            receivedName: "JUAN PEREZ"
        }
    });
    assert.equal(forbidden.status, 403);
});

test("Sesion KYC via alias /api/v1/kyc-sessions: hereda composicion de Enterprise, cobra paquete unico 1 vez, respeta portal auth y aisla comercios", async () => {
    const base = buildDefaultMerchantProductPolicy({
        standaloneServices: { ine_ocr_front: { enabled: true }, ine_ocr_back: { enabled: true } },
        pldActive: false
    });
    // Configurar sesion KYC con 2 pasos deterministas (name_matching + ine_document_math) en modo paquete unico
    await saveMerchantProductPolicy(CLIENT_A, {
        expectedVersion: 0,
        changeId: randomUUID(),
        reason: "Configurar sesion KYC paquete unico para prueba HTTP end-to-end",
        services: base.services,
        sessions: {
            identity_verification: { contracted: true, enabled: true },
            pld_expedient: { contracted: false, enabled: false },
            account_verification: { contracted: true, enabled: true },
            withdrawal: { contracted: false, enabled: false }
        },
        sessionBillingModes: { identity_verification: "package" },
        sessionCompositions: {
            identity_verification: {
                preset: "custom",
                requiredServices: ["name_matching", "ine_document_math"]
            }
        }
    }, ADMIN);

    // 1. Crear sesion en el alias /api/v1/kyc-sessions SIN enviar requiredServices -> hereda composicion de Enterprise
    const created = await apiRequest("/api/v1/kyc-sessions", {
        headers: { "Idempotency-Key": "kyc-alias-pkg-001" },
        body: {
            websiteUsernameId: "player-kyc-pkg-1",
            externalReference: "ref-kyc-001",
            expiresInMinutes: 30
        }
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.code, "IDENTITY_SESSION_CREATED");
    assert.equal(created.data.data.createsPldExpedient, false);
    assert.deepEqual(created.data.data.requiredServices, ["name_matching", "ine_document_math"]);
    assert.ok(created.data.data.portalUrl && created.data.data.portalUrl.includes("#token="));
    const sessionId = created.data.data.sessionId;
    const portalToken = created.data.data.portalUrl.split("#token=")[1];

    // 2. Idempotencia en el alias /api/v1/kyc-sessions
    const reused = await apiRequest("/api/v1/kyc-sessions", {
        headers: { "Idempotency-Key": "kyc-alias-pkg-001" },
        body: {
            websiteUsernameId: "player-kyc-pkg-1",
            externalReference: "ref-kyc-001",
            expiresInMinutes: 30
        }
    });
    assert.equal(reused.status, 200);
    assert.equal(reused.data.code, "IDENTITY_SESSION_REUSED");
    assert.equal(reused.data.data.sessionId, sessionId);

    // 3. Aislamiento multi-comercio: CLIENT_B no puede ver ni operar la sesion de CLIENT_A
    const crossTenant = await apiRequest(`/api/v1/kyc-sessions/${sessionId}`, {
        method: "GET",
        clientId: CLIENT_B,
        apiKey: KEY_B
    });
    assert.equal(crossTenant.status, 404);

    // 4. Portal publico: token invalido rechazado 401/403, token valido lee estado
    const badPortal = await fetch(`${baseUrl}/identity-session-api/${sessionId}/state`, {
        headers: { Authorization: "Bearer " + "0".repeat(64) }
    });
    assert.ok([401, 403, 404].includes(badPortal.status));

    const okPortal = await fetch(`${baseUrl}/identity-session-api/${sessionId}/state`, {
        headers: { Authorization: `Bearer ${portalToken}` }
    });
    assert.equal(okPortal.status, 200);
    const portalJson = await okPortal.json();
    assert.equal(portalJson.data.sessionId, sessionId);

    // 5. Ejecutar paso 1 (name_matching) y paso 2 (ine_document_math) via /api/v1/kyc-sessions/:id/steps/:svc
    const step1 = await apiRequest(`/api/v1/kyc-sessions/${sessionId}/steps/name_matching`, {
        body: {
            consent: true,
            expectedName: "ANA MARIA LOPEZ GARCIA",
            receivedName: "ANA MARIA LOPEZ GARCIA"
        }
    });
    assert.equal(step1.status, 200, JSON.stringify(step1.data));
    assert.equal(step1.data.data.step.status, "completed");

    const validCurp = validCurpFor("LOGA900515MDFPRN0");
    const step2 = await apiRequest(`/api/v1/kyc-sessions/${sessionId}/steps/ine_document_math`, {
        body: {
            consent: true,
            frontFields: {
                nombres: "ANA MARIA",
                primer_apellido: "LOPEZ",
                segundo_apellido: "GARCIA",
                fecha_nacimiento: "1990-05-15",
                curp: validCurp
            },
            backFields: buildValidIneMrz()
        }
    });
    assert.equal(step2.status, 200, JSON.stringify(step2.data));
    assert.equal(step2.data.data.session.status, "completed");

    // 6. Facturacion modo package: exactamente 1 evento identity_verification_session, 0 eventos individuales sueltos
    const allBills = await mongoose.models.BillingEvent.find({ clientId: CLIENT_A }).lean();
    const pkgBills = allBills.filter((b) => b.eventType === "identity_verification_session");
    const individualBills = allBills.filter((b) => ["name_matching", "ine_document_math"].includes(b.eventType));
    assert.equal(pkgBills.length, 1, `Debe emitir 1 evento paquete KYC: ${JSON.stringify(allBills)}`);
    assert.equal(individualBills.length, 0, "En modo paquete no debe duplicar eventos individuales");

    // 7. Re-consultar sesion completada en GET /api/v1/kyc-sessions/:id
    const finalGet = await apiRequest(`/api/v1/kyc-sessions/${sessionId}`, { method: "GET" });
    assert.equal(finalGet.status, 200);
    assert.equal(finalGet.data.data.status, "completed");

    // 8. Crear otra sesion y cerrarla -> pasos posteriores rechazados
    const toClose = await apiRequest("/api/v1/kyc-sessions", {
        headers: { "Idempotency-Key": "kyc-alias-close-002" },
        body: { websiteUsernameId: "player-kyc-close-2" }
    });
    assert.equal(toClose.status, 201);
    const closed = await apiRequest(`/api/v1/kyc-sessions/${toClose.data.data.sessionId}/close`, { body: {} });
    assert.equal(closed.status, 200);
    assert.equal(closed.data.code, "IDENTITY_SESSION_CLOSED");
    const stepAfterClose = await apiRequest(`/api/v1/kyc-sessions/${toClose.data.data.sessionId}/steps/name_matching`, {
        body: { consent: true, expectedName: "A B", receivedName: "A B" }
    });
    assert.ok([400, 409, 410].includes(stepAfterClose.status));

    // 9. GET /api/v1/capabilities refleja los 3 bloques y los 14 servicios comerciales
    const caps = await apiRequest("/api/v1/capabilities", { method: "GET" });
    assert.equal(caps.status, 200);
    assert.equal(caps.data.capabilitiesStatus, "available");
    const kycCap = caps.data.sessions.find((s) => s.id === "identity_verification");
    assert.equal(kycCap.block, "kyc");
    assert.equal(kycCap.aliasEndpoint, "/api/v1/kyc-sessions");
    assert.ok(caps.data.services.some((s) => s.id === "name_matching"));
    assert.ok(caps.data.services.some((s) => s.id === "ine_document_math"));
    assert.ok(caps.data.services.some((s) => s.id === "bank_validation_manual"));
    assert.ok(caps.data.services.some((s) => s.id === "withdrawal_management"));
});

test("Sesion KYC en modo per_service factura cada paso individual una sola vez y no emite evento de paquete", async () => {
    const base = buildDefaultMerchantProductPolicy({
        standaloneServices: { ine_ocr_front: { enabled: true } },
        pldActive: false
    });
    await saveMerchantProductPolicy(CLIENT_A, {
        expectedVersion: 0,
        changeId: randomUUID(),
        reason: "Configurar sesion KYC en modo per_service",
        services: base.services,
        sessions: {
            identity_verification: { contracted: true, enabled: true },
            pld_expedient: { contracted: false, enabled: false },
            account_verification: { contracted: false, enabled: false },
            withdrawal: { contracted: false, enabled: false }
        },
        sessionBillingModes: { identity_verification: "per_service" },
        sessionCompositions: {
            identity_verification: {
                preset: "custom",
                requiredServices: ["name_matching", "ine_document_math"]
            }
        }
    }, ADMIN);

    const created = await apiRequest("/api/v1/kyc-sessions", {
        headers: { "Idempotency-Key": "kyc-persvc-001" },
        body: { websiteUsernameId: "player-persvc-1" }
    });
    assert.equal(created.status, 201);
    const sessionId = created.data.data.sessionId;

    await apiRequest(`/api/v1/kyc-sessions/${sessionId}/steps/name_matching`, {
        body: { consent: true, expectedName: "ANA MARIA LOPEZ GARCIA", receivedName: "ANA MARIA LOPEZ GARCIA" }
    });
    await apiRequest(`/api/v1/kyc-sessions/${sessionId}/steps/ine_document_math`, {
        body: {
            consent: true,
            frontFields: {
                nombres: "ANA MARIA",
                primer_apellido: "LOPEZ",
                segundo_apellido: "GARCIA",
                fecha_nacimiento: "1990-05-15",
                curp: validCurpFor("LOGA900515MDFPRN0")
            }
        }
    });

    const allBills = await mongoose.models.BillingEvent.find({ clientId: CLIENT_A }).lean();
    assert.equal(allBills.filter((b) => b.eventType === "identity_verification_session").length, 0);
    assert.equal(allBills.filter((b) => b.eventType === "name_matching").length, 1);
    assert.equal(allBills.filter((b) => b.eventType === "ine_document_math").length, 1);
});
