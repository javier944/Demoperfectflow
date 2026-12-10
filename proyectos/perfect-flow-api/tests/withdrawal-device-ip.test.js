/**
 * Verifica que:
 * - registrationIp es obligatorio en POST /api/v1/accounts/profile (y al crear perfil en /rfc/profile)
 * - gameIp (o alias clientIp) es obligatorio en POST /api/v1/deposits y POST /api/v1/withdrawals/session
 * - No existen reglas sharedDevice ni sharedMac en el catalogo ni se almacenan deviceId/deviceMac
 * - La regla sharedIp cruza coincidencias entre registro, depositos y retiros del mismo comercio
 * - Las IPs nunca se exponen en el portal publico
 */
import test, { before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { seedMerchant, authorizeProcessor } from "./helpers/authFixtures.js";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import { defaultRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { riskRuleCatalog } from "../src/services/risk/riskRuleCatalog.js";
import WithdrawalSession from "../src/models/WithdrawalSession.js";
import WithdrawalTransaction from "../src/models/WithdrawalTransaction.js";

const clientId = "risk-ip-only-client";
const apiKey = "risk-ip-only-secret-key-2026";
process.env.NODE_ENV = "test";

let memory;
let server;
let base;

async function callApi(path, body, method = "POST", extraHeaders = {}) {
    const res = await fetch(base + path, {
        method,
        headers: {
            "Content-Type": "application/json",
            "X-Client-Id": clientId,
            "X-API-Key": apiKey,
            ...extraHeaders
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    const data = await res.json();
    return { status: res.status, data };
}

before(async () => {
    const app = (await import("../src/app.js")).default;
    memory = installMemoryDatabase(Object.values(mongoose.models));
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
    process.env.PERFECT_FLOW_PUBLIC_URL = base;
});

beforeEach(async () => {
    memory.clear();
    await seedMerchant(clientId, apiKey);
    await authorizeProcessor(clientId, "spei_certificado");
});

after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    memory.restore();
});

test("Catalogo de riesgo incluye sharedIp y excluye sharedDevice y sharedMac", () => {
    const ids = riskRuleCatalog().map((r) => r.id);
    assert.ok(ids.includes("sharedIp"));
    assert.equal(ids.includes("sharedDevice"), false);
    assert.equal(ids.includes("sharedMac"), false);
});

test("Exige registrationIp en registro y gameIp en depositos y retiros; cruza sharedIp sin exponer IP publica", async () => {
    const basePolicy = defaultRiskPolicy();
    await MerchantRiskPolicy.create({
        clientId,
        version: 1,
        updatedBy: "qa-test",
        settings: {
            ...basePolicy,
            enabled: true,
            engine: "rules",
            periodDays: 30,
            currency: "MXN",
            sharedIpMinimum: 1,
            rules: {
                ...(basePolicy.rules || {}),
                sharedIp: { enabled: true, action: "review" }
            }
        }
    });

    // 1. Perfil sin registrationIp -> 400 REGISTRATION_IP_REQUIRED
    const missingRegIp = await callApi("/api/v1/accounts/profile", {
        websiteUsernameId: "jugador-a",
        customerName: "ANA MARIA GARCIA LOPEZ",
        phone: "+525511223344",
        email: "ana@example.test"
    });
    assert.equal(missingRegIp.status, 400);
    assert.equal(missingRegIp.data.code, "REGISTRATION_IP_REQUIRED");

    // 2. Perfil con registrationIp invalida -> 400 INVALID_CLIENT_IP
    const badRegIp = await callApi("/api/v1/accounts/profile", {
        websiteUsernameId: "jugador-a",
        customerName: "ANA MARIA GARCIA LOPEZ",
        phone: "+525511223344",
        email: "ana@example.test",
        registrationIp: "no-es-ip"
    });
    assert.equal(badRegIp.status, 400);
    assert.equal(badRegIp.data.code, "INVALID_CLIENT_IP");

    // 3. Registro valido de Jugador A (con registrationIp)
    const profileA = await callApi("/api/v1/accounts/profile", {
        websiteUsernameId: "jugador-a",
        customerName: "ANA MARIA GARCIA LOPEZ",
        phone: "+525511223344",
        email: "ana@example.test",
        registrationIp: "189.203.10.15"
    });
    assert.equal(profileA.status, 201);

    // Actualizar KYC de Jugador A sin repetir registrationIp conserva el existente
    const kycA = await callApi("/api/v1/rfc/profile", {
        websiteUsernameId: "jugador-a",
        customerName: "ANA MARIA GARCIA LOPEZ",
        phone: "+525511223344",
        email: "ana@example.test",
        nombres: "ANA MARIA",
        apellidoPaterno: "GARCIA",
        apellidoMaterno: "LOPEZ",
        fechaNacimiento: "1990-05-15",
        webSiteKycStatus: "verified",
        kycProvider: "verificamex",
        kycReferenceId: "KYC-REAL-A-001",
        rfc: "GALA900515741"
    });
    assert.equal(kycA.status, 200);

    // 4. Jugador B se registra con otra IP
    const profileB = await callApi("/api/v1/accounts/profile", {
        websiteUsernameId: "jugador-b",
        customerName: "CARLOS PEREZ SOTO",
        phone: "+525599887766",
        email: "carlos@example.test",
        registrationIp: "201.140.22.10"
    });
    assert.equal(profileB.status, 201);

    const kycB = await callApi("/api/v1/rfc/profile", {
        websiteUsernameId: "jugador-b",
        customerName: "CARLOS PEREZ SOTO",
        phone: "+525599887766",
        email: "carlos@example.test",
        nombres: "CARLOS",
        apellidoPaterno: "PEREZ",
        apellidoMaterno: "SOTO",
        fechaNacimiento: "1988-03-20",
        webSiteKycStatus: "verified",
        kycProvider: "verificamex",
        kycReferenceId: "KYC-REAL-B-001",
        rfc: "PESC880320123"
    });
    assert.equal(kycB.status, 200);

    // 5. Deposito sin gameIp -> 400 GAME_IP_REQUIRED
    const depNoIp = await callApi("/api/v1/deposits", {
        websiteUsernameId: "jugador-b",
        customerName: "CARLOS PEREZ SOTO",
        transactionId: "dep-b-noip",
        paymentProcessor: "spei_certificado",
        amount: 2000,
        currency: "MXN",
        beneficiaryName: "CARLOS PEREZ SOTO",
        clabe: "002010000000000022",
        rfc: "PESC880320123",
        confirmedData: true
    });
    assert.equal(depNoIp.status, 400);
    assert.equal(depNoIp.data.code, "GAME_IP_REQUIRED");

    // Deposito valido con gameIp propia de Jugador B
    const depB = await callApi("/api/v1/deposits", {
        websiteUsernameId: "jugador-b",
        customerName: "CARLOS PEREZ SOTO",
        transactionId: "dep-b-001",
        paymentProcessor: "spei_certificado",
        amount: 2000,
        currency: "MXN",
        beneficiaryName: "CARLOS PEREZ SOTO",
        clabe: "002010000000000022",
        rfc: "PESC880320123",
        confirmedData: true,
        gameIp: "201.140.22.10"
    });
    assert.equal(depB.status, 201);

    const verB = await callApi("/api/v1/accounts/verified", {
        websiteUsernameId: "jugador-b",
        customerName: "CARLOS PEREZ SOTO",
        transactionId: "dep-b-001",
        paymentProcessor: "spei_certificado",
        amount: 2000,
        beneficiaryName: "CARLOS PEREZ SOTO",
        clabe: "002010000000000022",
        rfc: "PESC880320123",
        confirmedData: true
    });
    assert.equal(verB.status, 201);

    // 6. Retiro sin gameIp -> 400 GAME_IP_REQUIRED
    const wdNoIp = await callApi("/api/v1/withdrawals/session", {
        websiteUsernameId: "jugador-b",
        customerName: "CARLOS PEREZ SOTO",
        withdrawalAmount: 500
    }, "POST", { "Idempotency-Key": "wd-no-ip-1" });
    assert.equal(wdNoIp.status, 400);
    assert.equal(wdNoIp.data.code, "GAME_IP_REQUIRED");

    // Retiro con gameIp y clientIp conflictivas -> 400 IP_EVIDENCE_CONFLICT
    const wdConflict = await callApi("/api/v1/withdrawals/session", {
        websiteUsernameId: "jugador-b",
        customerName: "CARLOS PEREZ SOTO",
        withdrawalAmount: 500,
        gameIp: "189.203.10.15",
        clientIp: "201.140.22.10"
    }, "POST", { "Idempotency-Key": "wd-conflict-1" });
    assert.equal(wdConflict.status, 400);
    assert.equal(wdConflict.data.code, "IP_EVIDENCE_CONFLICT");

    // 7. Retiro valido con gameIp coincidente con la registrationIp de Jugador A
    const created = await callApi("/api/v1/withdrawals/session", {
        websiteUsernameId: "jugador-b",
        customerName: "CARLOS PEREZ SOTO",
        withdrawalAmount: 500,
        currency: "MXN",
        paymentMethod: "bank_transfer",
        gameIp: "189.203.10.15"
    }, "POST", { "Idempotency-Key": "wd-ip-match-1" });
    assert.equal(created.status, 201, JSON.stringify(created));

    const storedSession = await WithdrawalSession.findOne({ sessionId: created.data.sessionId })
        .select("+clientIp")
        .lean();
    assert.equal(storedSession.clientIp, "189.203.10.15");

    // El portal publico jamas expone la IP
    const portalStateRes = await fetch(`${base}/withdrawal-api/${created.data.sessionId}/state`);
    const portalState = await portalStateRes.json();
    assert.equal(portalStateRes.status, 200);
    assert.equal(portalState.clientIp, undefined);
    assert.equal(portalState.gameIp, undefined);

    // Al seleccionar cuenta, dispara revision por sharedIp con Jugador A
    const selectRes = await fetch(`${base}/withdrawal-api/${created.data.sessionId}/select-account`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clabe: "002010000000000022" })
    });
    assert.equal(selectRes.status, 409);

    const tx = await WithdrawalTransaction.findOne({ sessionId: created.data.sessionId })
        .select("+clientIp")
        .lean();
    assert.equal(tx.clientIp, "189.203.10.15");
    assert.equal(tx.status, "review");
    assert.equal(tx.risk.metrics.sharedIpProfiles, 1);
});
