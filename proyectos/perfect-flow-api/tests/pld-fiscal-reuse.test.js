import test from "node:test";
import assert from "node:assert/strict";
import FiscalRfcValidation from "../src/models/FiscalRfcValidation.js";
import { findPldFiscalEvidence, fiscalIdentityForIne, registeredPldRfc, reusablePldFiscalEvidence } from "../src/services/pldFiscal.service.js";

const owner = { clientId: "fixture-tenant", websiteUsernameId: "fixture-user" };
const identity = { legalName: "ANA GARCIA LOPEZ", nombres: "ANA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPEZ", fechaNacimiento: "1990-05-15" };
const rfc = "GALA900515ABC";
const checkedAt = new Date("2026-11-28");
const evidence = { ...owner, _id: "fixture-fiscal", kycReferenceId: "old-kyc", rfc, status: "verified", provider: "verificamex_sat",
    satValid: true, nameMatch: true, birthDateMatch: true, registeredName: identity.legalName, checkedAt };
const profile = { ...owner, webSiteKycStatus: "verified", customerName: identity.legalName, kycReferenceId: "old-kyc",
    fiscalIdentity: { ...identity, rfc, suppliedRfc: rfc, rfcSource: "sat_provider", status: "confirmed", satVerifiedAt: checkedAt,
        satValidationId: evidence._id, confirmationReferenceId: "original-withdrawal" } };
const now = { date: "2026-11-28", time: "12:00:00" };
const calculatedRfc = "GALA900515AAA";

test("RFC calculado sin confirmación explícita nunca se considera candidato registrado", () => {
    assert.equal(registeredPldRfc(profile), rfc);
    for (const source of ["calculated", "customer_confirmed_unverified", undefined]) assert.equal(registeredPldRfc({
        fiscalIdentity: { rfc, suppliedRfc: rfc, rfcSource: source, status: "confirmed" }
    }), null);
    assert.equal(registeredPldRfc({ fiscalIdentity: { rfc, suppliedRfc: "GALA900515ZZZ", rfcSource: "kyc_provider" } }), null);
    assert.equal(registeredPldRfc({ fiscalIdentity: { rfc: "xaxx010101000", rfcSource: "captured" } }), null);
    assert.equal(registeredPldRfc({ fiscalIdentity: { suppliedRfc: rfc.toLowerCase(), rfcSource: "kyc_provider" } }), rfc);
});

test("mantiene prueba SAT original sólo si coincide con antigua y nueva identidad", () => {
    const original = { ...evidence };
    assert.equal(reusablePldFiscalEvidence(evidence, profile, identity), true);
    const updated = fiscalIdentityForIne(profile, identity, calculatedRfc, evidence, now);
    assert.equal(updated.rfc, rfc);
    assert.equal(updated.rfcSource, "sat_provider");
    assert.equal(updated.satValidationId, evidence._id);
    assert.equal(updated.satKycReferenceId, "old-kyc");
    assert.equal(updated.satVerifiedAt, checkedAt);
    assert.deepEqual(evidence, original);
    for (const wrong of [
        { ...evidence, clientId: "other" },
        { ...evidence, websiteUsernameId: "other" },
        { ...evidence, kycReferenceId: "unrelated" },
        { ...evidence, satValid: false },
        { ...evidence, nameMatch: undefined },
        { ...evidence, birthDateMatch: false },
        { ...evidence, registeredName: "OTRA PERSONA" },
        { ...evidence, checkedAt: null }
    ]) {
        assert.equal(reusablePldFiscalEvidence(wrong, profile, identity), false);
        const candidate = fiscalIdentityForIne(profile, identity, calculatedRfc, wrong, now);
        assert.equal(candidate.rfcSource, "captured");
        assert.equal(candidate.satValidationId, undefined);
    }
    assert.equal(fiscalIdentityForIne(profile, { ...identity, fechaNacimiento: "1991-05-15" }, calculatedRfc, evidence, now).rfcSource, "calculated");
    assert.equal(fiscalIdentityForIne(profile, { ...identity, legalName: "OTRA PERSONA" }, calculatedRfc, evidence, now).rfcSource, "calculated");
});

test("evidencia histórica se consulta por id, dueño, RFC original; sólo reutiliza con identidad compatible", async t => {
    const updated = { ...profile, kycReferenceId: "new-kyc", fiscalIdentity: fiscalIdentityForIne(profile, identity, calculatedRfc, evidence, now) };
    let calls = 0;
    t.mock.method(FiscalRfcValidation, "findOne", filter => {
        calls++;
        assert.deepEqual(filter, { ...owner, _id: evidence._id, status: "verified", kycReferenceId: "old-kyc", rfc });
        return { lean: async () => evidence, session() { return this; } };
    });
    assert.equal(await findPldFiscalEvidence(owner, updated, undefined, identity), evidence);
    assert.equal(await findPldFiscalEvidence(owner, updated, undefined, { ...identity, fechaNacimiento: "1991-05-15" }), null);
    assert.equal(await findPldFiscalEvidence(owner, updated), null);
    assert.equal(await findPldFiscalEvidence({ ...owner, clientId: "other" }, updated, undefined, identity), null);
    assert.equal(await findPldFiscalEvidence(owner, { ...updated, fiscalIdentity: { ...updated.fiscalIdentity, rfcSource: "calculated" } }, undefined, identity), null);
    assert.equal(calls, 3);
});

test("la prueba verificada histórica del mismo KYC conserva compatibilidad, no una contradicción expresa", async t => {
    let result = { ...evidence, satValid: undefined, nameMatch: undefined, birthDateMatch: undefined, registeredName: undefined };
    t.mock.method(FiscalRfcValidation, "findOne", () => ({ lean: async () => result }));
    assert.equal(await findPldFiscalEvidence(owner, profile), result);
    result = { ...result, satValid: false };
    assert.equal(await findPldFiscalEvidence(owner, profile), null);
});
test("conserva la confirmación expresa del titular sin inventar una evidencia SAT", () => {
    const selfConfirmed = { ...profile, fiscalIdentity: { ...identity, rfc: calculatedRfc, rfcSource: "calculated", status: "confirmed",
        confirmationSource: "customer_self_attestation", confirmationReferenceId: "fixture-withdrawal", confirmedDate: "2026-11-28" } };
    assert.equal(registeredPldRfc(selfConfirmed), calculatedRfc);
    const updated = fiscalIdentityForIne(selfConfirmed, identity, calculatedRfc, null, now);
    assert.equal(updated.rfcSource, "calculated");
    assert.equal(updated.confirmationSource, "customer_self_attestation");
    assert.equal(updated.status, "confirmed");
    assert.equal(updated.satValidationId, undefined);
    assert.equal(registeredPldRfc({ ...profile, fiscalIdentity: updated }), calculatedRfc);
});