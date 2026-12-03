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

const mac = "02:34:56:78:9A:BC";
const secondMac = "06:34:56:78:9A:BC";

test("MAC opcional normalizada e independiente de deviceId y de IP", () => {
    for (const value of [null, undefined, "", "  "]) {
        assert.deepEqual(normalizeRegistrationEvidence({ registrationDeviceMac: value }), {});
        assert.deepEqual(normalizeDepositDeviceEvidence({ deviceMac: value }), {});
    }
    for (const value of ["02-34-56-78-9a-bc", "023456789abc", " 02:34:56:78:9a:bc "]) {
        assert.deepEqual(normalizeDepositDeviceEvidence({ deviceId: "device-fixture", gameIp: "2001:0db8::1", deviceMac: value }),
            { deviceId: "device-fixture", clientIp: "2001:db8::1", deviceMac: mac });
        assert.deepEqual(normalizeRegistrationEvidence({ registrationDeviceMac: value, registrationIp: "192.0.2.20" }),
            { registrationIp: "192.0.2.20", registrationDeviceMac: mac });
    }
    for (const value of [3, {}, "023456789a", "023456789abcdd", "02:34-56:78:9a:bc", "02:34:56:78:xx:bc",
        "00:00:00:00:00:00", "FF:FF:FF:FF:FF:FF", "01:34:56:78:9A:BC", "02:00:00:00:00:00"]) {
        assert.throws(() => normalizeDepositDeviceEvidence({ deviceMac: value }), { status: 400, code: "INVALID_DEVICE_MAC" });
        assert.throws(() => normalizeRegistrationEvidence({ registrationDeviceMac: value }), { status: 400, code: "INVALID_DEVICE_MAC" });
    }
    // Sin MAC no se genera una a partir de una IP o de un identificador opaco.
    assert.deepEqual(normalizeDepositDeviceEvidence({ deviceId: "023456789abc", clientIp: "192.0.2.20" }),
        { deviceId: "023456789abc", clientIp: "192.0.2.20" });
    const bankRequest = getRequestData({ transactionId: "fixture", customerName: "PRUEBA", beneficiaryName: "PRUEBA",
        paymentProcessor: "fixture", amount: 10, currency: "MXN", clabe: "002010000000000001", confirmedData: false,
        gameIp: "192.0.2.20", deviceId: "fixture-browser", deviceMac: mac }, { customerName: "PRUEBA", websiteUsernameId: "fixture" });
    assert.ok(bankRequest);
    assert.equal(bankRequest.gameIp, undefined);
    assert.equal(bankRequest.clientIp, undefined);
    assert.equal(bankRequest.deviceId, undefined);
    assert.equal(bankRequest.deviceMac, undefined);
    assert.equal(WithdrawalProfile.schema.path("registrationDeviceMacEvidenceAt").options.select, false);
    assert.equal(WithdrawalProfile.schema.path("registrationDeviceMac").options.select, false);
    assert.equal(DepositTransaction.schema.path("deviceMac").options.select, false);
    assert.ok(WithdrawalProfile.schema.indexes().some(([fields]) => fields.clientId === 1 && fields.registrationDeviceMac === 1));
    assert.ok(DepositTransaction.schema.indexes().some(([fields]) => fields.clientId === 1 && fields.deviceMac === 1));
});

test("API de registro y depósitos conserva MAC opcional y no altera evidencia al repetir", async () => {
    const app = (await import("../src/app.js")).default;
    const oldDeployment = process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID;
    process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID = "";
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const owner = "mac-contract-merchant";
    const key = "fixture-key";
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const request = async (path, body) => {
        const response = await fetch("http://127.0.0.1:" + server.address().port + "/api/v1/" + path,
            { method: "POST", headers: { "Content-Type": "application/json", "X-Client-Id": owner, "X-API-Key": key },
                body: JSON.stringify(body) });
        return { status: response.status, body: await response.json() };
    };
    const customer = { websiteUsernameId: "mac-player", customerName: "ANA MARIA GARCIA LOPEZ", ...profileContactFixture };
    const kyc = { ...customer, nombres: "ANA MARIA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPEZ",
        fechaNacimiento: "1990-05-15", webSiteKycStatus: "verified", kycProvider: "fixture", kycReferenceId: "fixture-kyc" };
    try {
        await seedMerchant(owner, key);
        const invalidRegistration = await request("accounts/profile", { ...customer, registrationDeviceMac: "invalid" });
        assert.equal(invalidRegistration.status, 400);
        assert.equal(invalidRegistration.body.code, "INVALID_DEVICE_MAC");
        const invalidKyc = await request("rfc/profile", { ...kyc, registrationDeviceMac: "invalid" });
        assert.equal(invalidKyc.status, 400);
        assert.equal(invalidKyc.body.code, "INVALID_DEVICE_MAC");
        assert.equal(await WithdrawalProfile.countDocuments({ clientId: owner }), 0);

        const newProfile = await request("accounts/profile", { ...customer, registrationDeviceMac: "02-34-56-78-9a-bc",
            registrationIp: "192.0.2.20", registrationDeviceId: "fixture-registration" });
        assert.equal(newProfile.status, 201, JSON.stringify(newProfile.body));
        assert.equal(JSON.stringify(newProfile.body).includes(mac), false);
        const firstTimestamp = (await WithdrawalProfile.findOne({ clientId: owner, websiteUsernameId: customer.websiteUsernameId })
            .select("+registrationDeviceMacEvidenceAt").lean()).registrationDeviceMacEvidenceAt;
        assert.ok(firstTimestamp instanceof Date);
        const repeated = await request("accounts/profile", { ...customer, registrationDeviceMac: secondMac,
            registrationIp: "192.0.2.21", registrationDeviceId: "fixture-other" });
        assert.equal(repeated.status, 200, JSON.stringify(repeated.body));
        const fiscal = await request("rfc/profile", { ...kyc, registrationDeviceMac: secondMac });
        assert.equal(fiscal.status, 200, JSON.stringify(fiscal.body));
        const storedProfile = await WithdrawalProfile.findOne({ clientId: owner, websiteUsernameId: customer.websiteUsernameId })
            .select("+registrationDeviceMac +registrationDeviceMacEvidenceAt +registrationIp +registrationDeviceId").lean();
        assert.equal(storedProfile.registrationDeviceMac, mac);
        assert.deepEqual(storedProfile.registrationDeviceMacEvidenceAt, firstTimestamp);
        assert.equal(storedProfile.registrationIp, "192.0.2.20");
        assert.equal(storedProfile.registrationDeviceId, "fixture-registration");

        const fiscalOnly = { ...kyc, websiteUsernameId: "fiscal-only", kycReferenceId: "fixture-kyc-2",
            registrationDeviceMac: "063456789abc", registrationIp: "192.0.2.22" };
        assert.equal((await request("rfc/profile", fiscalOnly)).status, 200);
        const storedFiscal = await WithdrawalProfile.findOne({ clientId: owner, websiteUsernameId: "fiscal-only" })
            .select("+registrationIp +registrationDeviceMac").lean();
        assert.equal(storedFiscal.registrationDeviceMac, secondMac);
        assert.equal(storedFiscal.registrationIp, "192.0.2.22");

        const deposit = { websiteUsernameId: customer.websiteUsernameId, customerName: customer.customerName,
            transactionId: "mac-deposit", paymentProcessor: "fixture", amount: 50, currency: "MXN", confirmedData: false };
        const invalidDeposit = await request("deposits", { ...deposit, deviceMac: "not-a-mac" });
        assert.equal(invalidDeposit.status, 400);
        assert.equal(invalidDeposit.body.code, "INVALID_DEVICE_MAC");
        assert.equal(await DepositTransaction.countDocuments({ clientId: owner }), 0);

        const registered = await request("deposits", { ...deposit, deviceMac: "02-34-56-78-9a-bc", gameIp: "192.0.2.23",
            deviceId: "fixture-application" });
        assert.equal(registered.status, 201, JSON.stringify(registered.body));
        assert.equal(JSON.stringify(registered.body).includes(mac), false);
        const repeatBody = { ...deposit, deviceMac: "023456789abc", clientIp: "192.0.2.23", deviceId: "fixture-application" };
        const repeatDeposit = await request("deposits", repeatBody);
        assert.equal(repeatDeposit.status, 200, JSON.stringify(repeatDeposit.body));
        assert.equal(repeatDeposit.body.alreadyRegistered, true);

        // También reconstruye la huella si un registro anterior no dispone de requestHash.
        await DepositTransaction.updateOne({ clientId: owner, transactionId: deposit.transactionId }, { $set: { requestHash: null } });
        assert.equal((await request("deposits", repeatBody)).status, 200);
        const conflict = await request("deposits", { ...repeatBody, deviceMac: secondMac });
        assert.equal(conflict.status, 409);
        assert.equal(conflict.body.code, "DEPOSIT_IDEMPOTENCY_CONFLICT");
        const persisted = await DepositTransaction.findOne({ clientId: owner, transactionId: deposit.transactionId })
            .select("+deviceMac +clientIp +deviceId").lean();
        assert.equal(persisted.deviceMac, mac);
        assert.equal(persisted.clientIp, "192.0.2.23");
        assert.equal(persisted.deviceId, "fixture-application");

        const noMac = { ...deposit, transactionId: "no-mac-deposit" };
        assert.equal((await request("deposits", noMac)).status, 201);
        assert.equal((await request("deposits", { ...noMac, deviceMac: null })).status, 200);
        assert.equal(await DepositTransaction.countDocuments({ clientId: owner }), 2);
        const savedWithout = await DepositTransaction.findOne({ clientId: owner, transactionId: noMac.transactionId }).select("+deviceMac").lean();
        assert.equal(savedWithout.deviceMac == null, true);
    } finally {
        await new Promise(resolve => server.close(resolve));
        memory.restore();
        if (oldDeployment === undefined) delete process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID;
        else process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID = oldDeployment;
    }
});
