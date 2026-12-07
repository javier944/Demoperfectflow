import test from "node:test";
import assert from "node:assert/strict";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import { getCustomerKycStatus } from "../src/controllers/integration.controller.js";

const owner = { clientId: "merchant-a", websiteUsernameId: "customer-a" };
const complete = {
    ...owner,
    webSiteKycStatus: "verified",
    kycReferenceId: "reference-real",
    fiscalIdentity: { nombres: "ANA", apellidoPaterno: "PRUEBA", apellidoMaterno: "SEGURA" }
};

test("estado KYC distingue registros históricos y verificación real sin promover simulaciones", async t => {
    let current;
    t.mock.method(WithdrawalProfile, "findOne", filter => {
        assert.deepEqual(filter, owner);
        return { select: selection => {
            assert.match(selection, /\bkycProvider\b/);
            return { lean: async () => current };
        } };
    });
    const request = { perfectFlowClientId: owner.clientId, params: { websiteUsernameId: owner.websiteUsernameId }, requestId: "local-test" };
    const invoke = async profile => {
        current = profile;
        const response = { locals: {}, status(code) { this.code = code; return this; }, json(data) { this.data = data; return this; } };
        await getCustomerKycStatus(request, response);
        assert.equal(response.code, 200);
        return response.data;
    };
    for (const kycProvider of ["demo_simulation", "DEMO_VALIDATION", "sandbox", " DEMO_SIMULATION "]) {
        const result = await invoke({ ...complete, kycProvider });
        assert.equal(result.webSiteKycStatus, "not_verified");
        assert.equal(result.alreadyVerified, false);
        assert.equal(result.identityReverificationRequired, true);
        assert.equal(result.customerName, null);
    }
    const actual = await invoke({ ...complete, kycProvider: "verificamex_v3" });
    assert.equal(actual.alreadyVerified, true);
    assert.equal(actual.customerName, "ANA PRUEBA SEGURA");
    const absent = await invoke(null);
    assert.equal(absent.alreadyVerified, false);
    assert.equal(absent.webSiteKycStatus, "not_verified");
    const incomplete = await invoke({ ...complete, kycProvider: "merchant_kyc", kycReferenceId: null });
    assert.equal(incomplete.alreadyVerified, false);
    assert.equal(incomplete.customerName, null);
    assert.equal(incomplete.webSiteKycStatus, "not_verified");
    assert.equal((await invoke(complete)).alreadyVerified, false);
});
