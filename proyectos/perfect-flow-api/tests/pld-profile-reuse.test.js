import test from "node:test";
import assert from "node:assert/strict";
import PldCase from "../src/models/PldCase.js";
import PldIdentitySession from "../src/models/PldIdentitySession.js";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import { encryptJson, evidenceContext } from "../src/services/pldEvidence.service.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { normalizePldProfile, preparePldProfile, verifiedIneAddress } from "../src/services/pldProfile.service.js";

const owner = { clientId: "1", websiteUsernameId: "fixture-pld" };
const input = { countryOfBirth: "México", nationality: "Mexicana", occupation: "Comerciante", phone: "+12025550123", email: "Player@example.test", addressConfirmed: true };
const row = { ...owner, sessionId: "fixture-identity", status: "verified", providerId: "fixture-provider", evidenceStatus: "complete" };
const identity = { legalName: "ANA GARCIA LOPEZ", expiryYear: 2099, address: "  CALLE EJEMPLO 42, COL. CENTRO  " };
const profile = { customerName: identity.legalName, webSiteKycStatus: "verified", kycReferenceId: row.providerId };
const address = { street: "Calle ejemplo", exteriorNumber: "42", interiorNumber: "1", neighborhood: "Centro",
    postalCode: "00000", municipality: "Municipio", state: "Estado", country: "México" };

test("conserva el domicilio estructurado del comercio y no altera evidencia o declaraciones", async () => {
    const memory = installMemoryDatabase([PldCase, PldIdentitySession, WithdrawalProfile]);
    try {
    const saved = await preparePldProfile(owner, { ...input, address, domicileEvidence: "approved", declarationsRecorded: true });
    assert.deepEqual(saved.address, Object.fromEntries(Object.entries(address).filter(([key]) => key !== "interiorNumber").map(([key,value]) => [key,value.toLocaleUpperCase("es-MX")])));
    assert.equal(saved.interiorNumber, "1");
    assert.equal(saved.domicileEvidence, "pending_review");
    assert.equal(saved.declarationsRecorded, undefined);
    assert.equal(saved.phone, input.phone);
    assert.equal(saved.email, input.email);
    } finally { memory.restore(); }
});

test("requiere datos explícitos y que el titular confirme el domicilio", () => {
    assert.throws(() => normalizePldProfile({ ...input, address, addressConfirmed: false }), { code: "PLD_PROFILE_INVALID" });
    assert.throws(() => normalizePldProfile({ ...input, address, occupation: "" }), { code: "PLD_PROFILE_INVALID" });
    assert.throws(() => normalizePldProfile({ ...input, address, nationality: null }), { code: "PLD_PROFILE_INVALID" });
    assert.throws(() => normalizePldProfile({ ...input, address, countryOfBirth: "" }), { code: "PLD_PROFILE_INVALID" });
    assert.throws(() => normalizePldProfile({ ...input, address: { ...address, street: "" } }), { code: "PLD_PROFILE_INVALID" });
    assert.throws(() => normalizePldProfile({ ...input, address, email: "invalido" }), { code: "PLD_PROFILE_INVALID" });
    assert.throws(() => normalizePldProfile({ ...input, address, phone: "" }), { code: "PLD_PROFILE_INVALID" });
    assert.throws(() => normalizePldProfile({ ...input, address, addressSource: "automatic" }), { code: "PLD_PROFILE_INVALID" });
    assert.throws(() => normalizePldProfile(null), { code: "PLD_PROFILE_INVALID" });
});

test("utiliza exactamente el domicilio de la INE ligada, sin deducir sus componentes ni aprobarlo", () => {
    const verified = verifiedIneAddress(row, identity, profile);
    const result = normalizePldProfile({ ...input, addressSource: "verified_ine", address: { raw: "domicilio inventado" } }, verified);
    assert.deepEqual(result.address, { raw: identity.address.trim(), source: "verified_ine", identitySessionId: row.sessionId });
    assert.equal(result.addressSource, "verified_ine");
    assert.equal(result.interiorNumber, null);
    assert.equal(result.addressConfirmed, true);
    assert.equal(result.domicileEvidence, "pending_review");
    assert.equal(result.nationality, input.nationality.toLocaleUpperCase("es-MX"));
    assert.equal(result.occupation, input.occupation.toLocaleUpperCase("es-MX"));
    assert.throws(() => normalizePldProfile({ ...input, addressSource: "verified_ine" }), { code: "PLD_INE_ADDRESS_UNAVAILABLE" });
    assert.throws(() => normalizePldProfile({ ...input, addressSource: "verified_ine", addressConfirmed: false }, verified), { code: "PLD_PROFILE_INVALID" });
});

test("no reutiliza identificación vencida, incompleta, pendiente, de otro titular o sin dirección", () => {
    const now = new Date("2026-11-28T00:00:00Z");
    for (const [attempt, data, current] of [
        [{ ...row, status: "review" }, identity, profile],
        [{ ...row, evidenceStatus: "pending" }, identity, profile],
        [{ ...row, providerId: null }, identity, profile],
        [{ ...row, providerMode: "aws_only" }, identity, profile],
        [row, { ...identity, expiryYear: 2025 }, profile],
        [row, { ...identity, address: "" }, profile],
        [row, { ...identity, legalName: "OTRO NOMBRE COMPLETO" }, profile],
        [row, identity, { ...profile, kycReferenceId: "otro" }],
        [row, identity, { ...profile, webSiteKycStatus: "pending" }]
    ]) assert.throws(() => verifiedIneAddress(attempt, data, current, now), { code: "PLD_INE_ADDRESS_UNAVAILABLE" });
});

test("consulta únicamente identidad vinculada al comercio y usuario de la transacción", async t => {
    const before = process.env.PLD_EVIDENCE_KEY;
    process.env.PLD_EVIDENCE_KEY = "a".repeat(64);
    try {
        const session = {};
        const query = (result, expectedSelect) => ({
            select(value) { assert.equal(value, expectedSelect); return this; },
            session(value) { assert.equal(value, session); return this; },
            lean: async () => result
        });
        const encrypted = { ...row, identity: encryptJson(identity, evidenceContext(row, "identity")) };
        t.mock.method(PldCase, "findOne", filter => {
            assert.deepEqual(filter, owner);
            return query({ identitySessionId: row.sessionId }, "identitySessionId +domicile +profile");
        });
        t.mock.method(PldIdentitySession, "findOne", filter => {
            assert.deepEqual(filter, { ...owner, sessionId: row.sessionId, status: "verified", providerMode: { $ne: "aws_only" } });
            return query(encrypted, "+identity");
        });
        t.mock.method(WithdrawalProfile, "findOne", filter => {
            assert.deepEqual(filter, owner);
            return query(profile, "+phone +email +occupation +countryOfBirth");
        });
        const result = await preparePldProfile(owner, { ...input, addressSource: "verified_ine" }, session);
        assert.equal(result.address.raw, identity.address.trim());
    } finally {
        if (before === undefined) delete process.env.PLD_EVIDENCE_KEY;
        else process.env.PLD_EVIDENCE_KEY = before;
    }
});