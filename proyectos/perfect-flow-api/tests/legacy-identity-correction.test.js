import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { evidenceKey, sealEvidence } from "../src/services/pldEvidence.service.js";
import { digestInput } from "../src/services/standaloneIdentityOperation.service.js";
import { standaloneIdentityInput } from "../src/services/standaloneIdentityProvider.service.js";
import { generarRfc } from "../src/services/rfc.service.js";
import {
    inspectIneFrontObservation, classifyDocumentDiscrepancy, evaluateCorrectionEligibility,
    validateLegacyKycReplacementEvidence, legacyCorrectionBankCorroborated
} from "../src/services/identityCorrection.service.js";

const services = ["ine_ocr_front", "ine_ocr_back", "ine_nominal", "curp_renapo", "face_liveness", "face_comparison"];
const key = evidenceKey("ab".repeat(32));
const owner = { clientId: "fixture-client", websiteUsernameId: "fixture-player" };
const now = new Date("2026-12-06T23:00:00.000Z");
const consentAt = new Date(now.getTime() - 120000);
const performedAt = new Date(now.getTime() - 60000);
const image = n => ({ mimeType: "image/jpeg", base64: Buffer.from([255, 216, 255, n, 255, 217]).toString("base64") });
const seal = (value, aad) => sealEvidence(Buffer.from(JSON.stringify(value)), JSON.stringify(aad), key).toString("base64");
const digest = value => createHmac("sha256", key).update(JSON.stringify(value)).digest("hex");
const queryStore = rows => ({
    findOne: filter => {
        const selected = rows.find(row => Object.entries(filter).every(([k, v]) => row[k] === v));
        return { select() { return this; }, session() { return this; }, async lean() { return selected || null; } };
    }
});

function fixture() {
    const fiscal = { nombres: "LUCIA", apellidoPaterno: "PEREZ", apellidoMaterno: "LOPE", fechaNacimiento: "1990-01-02" };
    const profile = { ...owner, customerName: "LUCIA PEREZ LOPE", kycProvider: "demo_simulation", kycReferenceId: "sim",
        webSiteKycStatus: "verified", identityVersion: 2, fiscalIdentity: { ...fiscal, rfc: generarRfc(fiscal).rfc, rfcSource: "calculated" } };
    const bank = { ...owner, _id: "bank-1", source: "external_validation", status: "review", bankProvider: "verificamex",
        clabe: "123456789012345678", verifiedBeneficiaryName: "LUCIA PEREZ LOPEZ", taxId: null,
        bankEvidenceConfirmed: true, bankDataMatchesClabe: true, trackingCode: "real-fixture-reference" };
    const front = { fields: { nombres: "LUCIA", primer_apellido: "PEREZ", segundo_apellido: "LOPEZ",
        fecha_nacimiento: "1990-01-02", curp: "PELL900102MDFRZC09", vigencia: 2032 } };
    const back = { fields: { cic: "123456789", id_ciudadano: "987654321" }, documentConsistency: { birthDateYYMMDD: "900102" } };
    const officialIne = { checked: true, valid: true };
    const officialCurp = { checked: true, valid: true, officialCitizen: {
        curp: front.fields.curp, nombres: "LUCIA", primerApellido: "PEREZ", segundoApellido: "LOPEZ", fechaNacimiento: "1990-01-02"
    } };
    const faceComparison = { match: true, similarity: 98 };
    const { observed } = inspectIneFrontObservation(front.fields, now);
    assert.ok(observed);
    const check = { ...owner, checkId: "check-1", sessionId: "withdrawal-1", correctionId: "correction-1",
        status: "processing", nameReviewOnly: true, correctionStatus: "collecting", consentAt, consentVersion: "withdrawal-identity-v1",
        services: [...services], completed: [...services], clabe: bank.clabe, verificationId: bank._id,
        operationRefs: {}, livenessSessionId: "liveness-1" };
    const refKey = id => "wd-id-" + digest([check.checkId, id]);
    const images = { front: image(1), back: image(2), live: image(3) };
    check.frontEvidence = seal(images.front, [...Object.values(owner), check.sessionId, check.checkId, "frontEvidence"]);
    check.backEvidence = seal(images.back, [...Object.values(owner), check.sessionId, check.checkId, "backEvidence"]);
    const ops = [];
    const put = (id, body, result, provider) => {
        const operationId = id + "-operation";
        check.operationRefs[id] = operationId;
        const operation = { ...owner, operationId, serviceId: id, idempotencyKey: refKey(id), status: "completed",
            provider, profileIdentityVersion: profile.identityVersion, consentAt: performedAt, completedAt: performedAt,
            providerSteps: [{ provider, service: id, status: "accepted", occurredAt: performedAt }],
            payloadHash: digestInput(key, id, standaloneIdentityInput(id, { ...body, ...owner, consent: true })),
            encryptedResult: seal(result, [...Object.values(owner), operationId, id]) };
        ops.push(operation);
    };
    put("ine_ocr_front", { image: images.front }, front, "aws");
    put("ine_ocr_back", { image: images.back }, back, "aws");
    put("ine_nominal", { cic: back.fields.cic, idCiudadano: back.fields.id_ciudadano }, officialIne, "verificamex");
    put("curp_renapo", { curp: observed.curp }, officialCurp, "verificamex");
    put("face_comparison", { sourceImage: images.front, targetImage: images.live }, faceComparison, "aws");
    const live = { ...owner, sessionId: check.livenessSessionId, idempotencyKey: refKey("face_liveness"),
        provider: "aws", status: "verified", providerStatus: "SUCCEEDED", providerSessionId: "aws-fixture",
        profileIdentityVersion: profile.identityVersion, consentAt: performedAt, providerAttemptedAt: performedAt,
        resultObservedAt: performedAt, billingRecordedAt: performedAt, evidenceCount: 1,
        sealedEvidence: seal({ confidence: 98, referenceImage: images.live.base64 }, [...Object.values(owner), check.livenessSessionId, "capture"]) };
    const correction = { ...owner, correctionId: check.correctionId, checkId: check.checkId, sessionId: check.sessionId,
        source: "withdrawal_identity", profileVersionBefore: profile.identityVersion,
        evidenceRefs: { ...check.operationRefs, face_liveness: check.livenessSessionId } };
    const candidate = { account: { clabe: bank.clabe, beneficiaryName: bank.verifiedBeneficiaryName, taxId: null } };
    const classification = classifyDocumentDiscrepancy(observed, profile, bank);
    const eligibility = { profile, bank, observed, classification, backEvidenceValid: true, backConsistencyResult: "match",
        ineNominalResult: officialIne, curpRenapoResult: officialCurp, requiredServices: services, completedServices: services,
        bankCorroborated: true, faceComparisonResult: faceComparison, livenessEvidenceVerified: true };
    const verify = () => validateLegacyKycReplacementEvidence({ profile, bank, check, correction, candidate,
        proposed: observed, key, now, deps: { operationStore: queryStore(ops), livenessStore: queryStore([live]) } });
    return { profile, bank, check, correction, candidate, observed, ops, live, images, eligibility, verify };
}

test("legacy: sólo nueva evidencia real completa, incluido banco independiente, permite propuesta automática", () => {
    const f = fixture();
    assert.equal(evaluateCorrectionEligibility(f.eligibility).decision, "auto_apply");
    for (const input of [
        { livenessEvidenceVerified: false }, { faceComparisonResult: { match: false } },
        { requiredServices: services.filter(id => id !== "curp_renapo") }, { completedServices: ["ine_ocr_front", "ine_ocr_back"] },
        { bank: { ...f.bank, source: "demo_validation" } }, { bank: { ...f.bank, source: "payment_processor" } },
        { bank: { ...f.bank, bankEvidenceConfirmed: false } }, { bankCorroborated: false },
        { ineNominalResult: { checked: true, valid: false } }, { curpRenapoResult: { checked: true, valid: true } },
        { classification: { ...f.eligibility.classification, verifiedRfcConflict: true } },
        { classification: { ...f.eligibility.classification, pldCurpConflict: true } }
    ]) assert.equal(evaluateCorrectionEligibility({ ...f.eligibility, ...input }).decision, "pending_review");
    assert.equal(legacyCorrectionBankCorroborated(f.bank, f.observed), true);
});

test("legacy: el expediente fresco con seis comprobaciones cifradas, vinculadas y titular confirmado se admite", async () => {
    assert.deepEqual(await fixture().verify(), { provider: "perfect_flow_identity", reference: "check-1" });
});

test("legacy: reenviar referencias anteriores, omitir evidencia o sustituir imágenes nunca promueve perfil", async () => {
    const mutations = [
        f => { f.check.status = "review"; },
        f => { f.check.completed.pop(); },
        f => { f.check.correctionId = "foreign"; },
        f => { f.check.consentAt = undefined; },
        f => { f.correction.evidenceRefs.face_liveness = "foreign"; },
        f => { f.ops[0].profileIdentityVersion--; },
        f => { f.ops[0].idempotencyKey = "foreign"; },
        f => { f.ops[0].clientId = "other"; },
        f => { f.ops[0].providerSteps[0].status = "uncertain"; },
        f => { f.ops[0].encryptedResult = "invalid"; },
        f => { f.ops[1].payloadHash = "different-image"; },
        f => { f.ops[2].provider = "aws"; },
        f => { f.ops[3].encryptedResult = seal({ checked: true, valid: false }, [...Object.values(owner), f.ops[3].operationId, f.ops[3].serviceId]); },
        f => { f.ops[4].encryptedResult = seal({ match: false }, [...Object.values(owner), f.ops[4].operationId, f.ops[4].serviceId]); },
        f => { f.live.status = "review"; },
        f => { f.live.billingRecordedAt = undefined; },
        f => { f.live.consentAt = new Date(consentAt.getTime() - 1000); },
        f => { f.live.providerSessionId = undefined; },
        f => { f.live.sealedEvidence = seal({ confidence: 98, referenceImage: image(4).base64 }, [...Object.values(owner), f.live.sessionId, "capture"]); },
        f => { f.live.sealedEvidence = seal({ confidence: 79, referenceImage: f.images.live.base64 }, [...Object.values(owner), f.live.sessionId, "capture"]); },
        f => { f.bank.source = "payment_processor"; },
        f => { f.bank._id = "older"; },
        f => { f.bank.verifiedBeneficiaryName = "OTRA PERSONA"; },
        f => { f.bank.manuallyAuthorized = true; },
        f => { f.observed.apellidoMaterno = "OTRO"; }
    ];
    for (const [index, mutate] of mutations.entries()) {
        const f = fixture();
        mutate(f);
        await assert.rejects(f.verify(), { code: "DEMO_SIMULATION_CORRECTION_FORBIDDEN" }, "mutación " + index);
    }
});
