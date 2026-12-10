import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import DepositTransaction from "../src/models/DepositTransaction.js";
import { normalizeDepositDeviceEvidence, normalizeRegistrationEvidence } from "../src/utils/depositDeviceEvidence.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { seedMerchant } from "./helpers/authFixtures.js";
import { getRequestData } from "../src/services/depositVerification.service.js";
import { profileContactFixture } from "./helpers/profileFixtures.js";

test("Contrato de IP obligatoria: registrationIp en registro y gameIp en juego sin device ni MAC", () => {
    for (const value of [null, undefined, "", "  "]) {
        assert.throws(() => normalizeRegistrationEvidence({ registrationIp: value }), { status: 400, code: "REGISTRATION_IP_REQUIRED" });
        assert.throws(() => normalizeDepositDeviceEvidence({ gameIp: value }), { status: 400, code: "GAME_IP_REQUIRED" });
    }
    assert.deepEqual(normalizeRegistrationEvidence({}, { required: false }), {});
    assert.deepEqual(normalizeDepositDeviceEvidence({}, { required: false }), {});

    assert.deepEqual(
        normalizeDepositDeviceEvidence({ gameIp: "2001:0db8::1", deviceId: "ignored-device", deviceMac: "02:34:56:78:9A:BC" }),
        { clientIp: "2001:db8::1" }
    );
    assert.deepEqual(
        normalizeDepositDeviceEvidence({ clientIp: "192.0.2.20", gameIp: "192.0.2.20" }),
        { clientIp: "192.0.2.20" }
    );
    assert.deepEqual(
        normalizeRegistrationEvidence({ registrationIp: " 192.0.2.20 ", registrationDeviceId: "ignored", registrationDeviceMac: "02:34:56:78:9A:BC" }),
        { registrationIp: "192.0.2.20" }
    );
    assert.throws(() => normalizeDepositDeviceEvidence({ gameIp: "192.0.2.20", clientIp: "192.0.2.21" }), { status: 400, code: "IP_EVIDENCE_CONFLICT" });
    for (const bad of ["not-an-ip", "999.0.0.1", 123, {}]) {
        assert.throws(() => normalizeRegistrationEvidence({ registrationIp: bad }), { status: 400, code: "INVALID_CLIENT_IP" });
        assert.throws(() => normalizeDepositDeviceEvidence({ gameIp: bad }), { status: 400, code: "INVALID_CLIENT_IP" });
    }

    const bankRequest = getRequestData({
        transactionId: "fixture", customerName: "PRUEBA", beneficiaryName: "PRUEBA",
        paymentProcessor: "fixture", amount: 10, currency: "MXN", clabe: "002010000000000001", confirmedData: false,
        gameIp: "192.0.2.20"
    }, { customerName: "PRUEBA", websiteUsernameId: "fixture" });
    assert.ok(bankRequest);
    assert.equal(bankRequest.gameIp, undefined);
    assert.equal(bankRequest.clientIp, undefined);

    assert.equal(WithdrawalProfile.schema.path("registrationIp").options.select, false);
    assert.equal(WithdrawalProfile.schema.path("registrationEvidenceAt").options.select, false);
    assert.equal(WithdrawalProfile.schema.path("registrationDeviceId"), undefined);
    assert.equal(WithdrawalProfile.schema.path("registrationDeviceMac"), undefined);
    assert.equal(DepositTransaction.schema.path("clientIp").options.select, false);
    assert.equal(DepositTransaction.schema.path("deviceId"), undefined);
    assert.equal(DepositTransaction.schema.path("deviceMac"), undefined);
    assert.ok(WithdrawalProfile.schema.indexes().some(([fields]) => fields.clientId === 1 && fields.registrationIp === 1));
    assert.ok(DepositTransaction.schema.indexes().some(([fields]) => fields.clientId === 1 && fields.clientIp === 1));
});

test("API exige registrationIp en registro/KYC y gameIp en depósitos sin sobrescribir la IP inicial", async () => {
    const app = (await import("../src/app.js")).default;
    const oldDeployment = process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID;
    process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID = "";
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const owner = "ip-contract-merchant";
    const key = "fixture-key";
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const request = async (path, body) => {
        const response = await fetch("http://127.0.0.1:" + server.address().port + "/api/v1/" + path, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Client-Id": owner, "X-API-Key": key },
            body: JSON.stringify(body)
        });
        return { status: response.status, body: await response.json() };
    };
    const { registrationIp: _ignoredRegIp, ...contactOnly } = profileContactFixture;
    const customer = { websiteUsernameId: "ip-player", customerName: "ANA MARIA GARCIA LOPEZ", ...contactOnly };
    const kyc = {
        ...customer, nombres: "ANA MARIA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPEZ",
        fechaNacimiento: "1990-05-15", webSiteKycStatus: "verified", kycProvider: "fixture", kycReferenceId: "fixture-kyc"
    };
    try {
        await seedMerchant(owner, key);
        const missingReg = await request("accounts/profile", customer);
        assert.equal(missingReg.status, 400);
        assert.equal(missingReg.body.code, "REGISTRATION_IP_REQUIRED");

        const invalidReg = await request("accounts/profile", { ...customer, registrationIp: "invalid-ip" });
        assert.equal(invalidReg.status, 400);
        assert.equal(invalidReg.body.code, "INVALID_CLIENT_IP");

        const missingKyc = await request("rfc/profile", kyc);
        assert.equal(missingKyc.status, 400);
        assert.equal(missingKyc.body.code, "REGISTRATION_IP_REQUIRED");
        assert.equal(await WithdrawalProfile.countDocuments({ clientId: owner }), 0);

        const newProfile = await request("accounts/profile", { ...customer, registrationIp: "192.0.2.20" });
        assert.equal(newProfile.status, 201, JSON.stringify(newProfile.body));
        assert.equal(JSON.stringify(newProfile.body).includes("192.0.2.20"), false);

        const repeated = await request("accounts/profile", { ...customer, registrationIp: "192.0.2.21" });
        assert.equal(repeated.status, 200, JSON.stringify(repeated.body));
        // Perfil ya registrado con registrationIp puede enviar KYC sin repetir registrationIp
        const fiscal = await request("rfc/profile", kyc);
        assert.equal(fiscal.status, 200, JSON.stringify(fiscal.body));

        const storedProfile = await WithdrawalProfile.findOne({ clientId: owner, websiteUsernameId: customer.websiteUsernameId })
            .select("+registrationIp +registrationEvidenceAt").lean();
        assert.equal(storedProfile.registrationIp, "192.0.2.20");
        assert.ok(storedProfile.registrationEvidenceAt instanceof Date);

        const fiscalOnly = { ...kyc, websiteUsernameId: "fiscal-only", kycReferenceId: "fixture-kyc-2", registrationIp: "192.0.2.22" };
        assert.equal((await request("rfc/profile", fiscalOnly)).status, 200);
        const storedFiscal = await WithdrawalProfile.findOne({ clientId: owner, websiteUsernameId: "fiscal-only" })
            .select("+registrationIp").lean();
        assert.equal(storedFiscal.registrationIp, "192.0.2.22");

        const deposit = {
            websiteUsernameId: customer.websiteUsernameId, customerName: customer.customerName,
            transactionId: "ip-deposit", paymentProcessor: "fixture", amount: 50, currency: "MXN", confirmedData: false
        };
        const missingDepositIp = await request("deposits", deposit);
        assert.equal(missingDepositIp.status, 400);
        assert.equal(missingDepositIp.body.code, "GAME_IP_REQUIRED");

        const invalidDepositIp = await request("deposits", { ...deposit, gameIp: "not-an-ip" });
        assert.equal(invalidDepositIp.status, 400);
        assert.equal(invalidDepositIp.body.code, "INVALID_CLIENT_IP");
        assert.equal(await DepositTransaction.countDocuments({ clientId: owner }), 0);

        const registered = await request("deposits", { ...deposit, gameIp: "192.0.2.23" });
        assert.equal(registered.status, 201, JSON.stringify(registered.body));
        assert.equal(JSON.stringify(registered.body).includes("192.0.2.23"), false);

        const repeatBody = { ...deposit, clientIp: "192.0.2.23" };
        const repeatDeposit = await request("deposits", repeatBody);
        assert.equal(repeatDeposit.status, 200, JSON.stringify(repeatDeposit.body));
        assert.equal(repeatDeposit.body.alreadyRegistered, true);

        await DepositTransaction.updateOne({ clientId: owner, transactionId: deposit.transactionId }, { $set: { requestHash: null } });
        assert.equal((await request("deposits", repeatBody)).status, 200);

        const conflict = await request("deposits", { ...deposit, gameIp: "192.0.2.24" });
        assert.equal(conflict.status, 409);
        assert.equal(conflict.body.code, "DEPOSIT_IDEMPOTENCY_CONFLICT");

        const persisted = await DepositTransaction.findOne({ clientId: owner, transactionId: deposit.transactionId })
            .select("+clientIp").lean();
        assert.equal(persisted.clientIp, "192.0.2.23");
    } finally {
        await new Promise(resolve => server.close(resolve));
        memory.restore();
        if (oldDeployment === undefined) delete process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID;
        else process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID = oldDeployment;
    }
});
