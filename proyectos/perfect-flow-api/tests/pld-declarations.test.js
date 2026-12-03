import test from "node:test";
import assert from "node:assert/strict";
import { normalizePldPrivacyNotice, declarationConsent, declarationFingerprint, declarationStatus, preparePldDeclarations, preparePldDeclarationsReview, preserveDeclarationReview } from "../src/services/pldDeclarations.service.js";
import { encryptJson, evidenceContext } from "../src/services/pldEvidence.service.js";
import { defaultRiskPolicy, validateRiskPolicy } from "../src/services/risk/riskPolicy.js";

const notice = { pldPrivacyNoticeVersion: "avisov1" };
const input = { fundsOwnAndOnOwnBehalf: true, knowsBeneficialOwner: false, dataAccurate: true, privacyNoticeAccepted: true };
const portal = { session: { sessionId: "fixture-withdrawal" } };

test("El portal no requiere URL ni versión del aviso aceptado con el casino", () => {
    const consent = declarationConsent({});
    assert.ok(consent.version);
    assert.equal(consent.privacyNoticeVersion, null);
    assert.equal(consent.privacyNoticeAcceptanceSource, "customer_confirmed_at_merchant");
    assert.equal(consent.privacyNoticeUrl, undefined);
    assert.deepEqual(normalizePldPrivacyNotice(notice), notice);
    assert.deepEqual(normalizePldPrivacyNotice({ ...notice, pldPrivacyNoticeUrl: "https://example.test/legacy" }), notice);
    assert.equal(validateRiskPolicy({ ...defaultRiskPolicy(), ...notice, pldPrivacyNoticeUrl: "legacy" }).pldPrivacyNoticeUrl, undefined);
    assert.throws(() => normalizePldPrivacyNotice({ pldPrivacyNoticeVersion: 123 }), { code: "INVALID_PLD_POLICY" });
    assert.throws(() => normalizePldPrivacyNotice({ pldPrivacyNoticeVersion: "A".repeat(129) }), { code: "INVALID_PLD_POLICY" });
});

test("el portal registra sólo una aceptación explícita con versión vigente y referencia generada", () => {
    const consent = declarationConsent(notice);
    assert.throws(() => preparePldDeclarations({ ...input, declarationConsentVersion: consent.version }, { portal, consent: null }), { code: "PLD_DECLARATIONS_CONSENT_CHANGED" });
    const changed = declarationConsent({ ...notice, pldPrivacyNoticeVersion: "avisov2" });
    assert.notEqual(changed.version, consent.version);
    assert.throws(() => preparePldDeclarations({ ...input, declarationConsentVersion: consent.version }, { portal, consent: changed }), { code: "PLD_DECLARATIONS_CONSENT_CHANGED" });
    assert.throws(() => preparePldDeclarations({ ...input, dataAccurate: false, declarationConsentVersion: consent.version }, { portal, consent }));
    assert.throws(() => preparePldDeclarations({ ...input, signatureReference: "manual", declarationConsentVersion: consent.version }, { portal, consent }));
    const recorded = preparePldDeclarations({ ...input, declarationConsentVersion: consent.version }, { portal, consent, requestId: "fixture" });
    assert.equal(recorded.privacyNoticeVersion, notice.pldPrivacyNoticeVersion);
    assert.equal(recorded.withdrawalSessionId, portal.session.sessionId);
    assert.equal(recorded.source, "withdrawal_portal");
    assert.equal(recorded.privacyNoticeAcceptanceSource, "customer_confirmed_at_merchant");
    assert.ok(recorded.confirmedAt instanceof Date);
    assert.equal(recorded.acceptedAt, undefined);
    assert.equal(recorded.privacyNoticeUrl, undefined);
    assert.throws(() => preparePldDeclarations({ ...input, privacyNoticeAccepted: false, declarationConsentVersion: consent.version }, { portal, consent }));
    assert.match(recorded.signatureReference, /^[0-9a-f-]{36}$/);
});

test("Backoffice registra evidencia del titular y no confunde al operador con quien aceptó", () => {
    const supplied = { ...input, privacyNoticeVersion: "v1", signatureReference: "evidence-123" };
    assert.throws(() => preparePldDeclarations(supplied, { operator: "admin" }));
    const saved = preparePldDeclarations({ ...supplied, recordedByMerchant: true }, { operator: "admin" });
    assert.equal(saved.recordedBy, "admin");
    assert.equal(saved.source, "merchant_backoffice");
    assert.equal(saved.signatureReference, "evidence-123");
    assert.equal(saved.acceptedAt, undefined);
    assert.ok(saved.recordedAt instanceof Date);
});

test("Fondos y beneficiario son declaraciones independientes, sin aprobar terceros por inferencia", () => {
    const consent = declarationConsent(notice);
    const prepare = data => preparePldDeclarations({ ...input, ...data, declarationConsentVersion: consent.version }, { consent, portal });
    assert.throws(() => prepare({ fundsOwnAndOnOwnBehalf: undefined }), { code: "PLD_DECLARATIONS_REQUIRED" });
    assert.throws(() => prepare({ knowsBeneficialOwner: undefined }), { code: "PLD_DECLARATIONS_REQUIRED" });
    assert.equal(prepare({}).reviewRequired, false);
    assert.equal(prepare({ fundsOwnAndOnOwnBehalf: false }).reviewRequired, true);
    assert.throws(() => prepare({ knowsBeneficialOwner: true }), { code: "PLD_DECLARATIONS_REQUIRED" });
    assert.throws(() => prepare({ knowsBeneficialOwner: true, beneficialOwnerInfoAvailable: true }), { code: "PLD_DECLARATIONS_REQUIRED" });
    const known = prepare({ knowsBeneficialOwner: true, beneficialOwnerInfoAvailable: true, beneficialOwnerName: "Javier Álvarez" });
    assert.equal(known.beneficialOwnerName, "JAVIER ÁLVAREZ");
    assert.equal(known.reviewRequired, true);
    const noDetails = prepare({ knowsBeneficialOwner: true, beneficialOwnerInfoAvailable: false });
    assert.equal(noDetails.beneficialOwnerName, null);
    assert.equal(noDetails.reviewRequired, true);
});

test("Revisión se vincula a declaración exacta, no sustituye aceptación y no permite corregir para omitir revisión", () => {
    const previous = process.env.PLD_EVIDENCE_KEY;
    process.env.PLD_EVIDENCE_KEY = "ab".repeat(32);
    try {
        const owner = { clientId: "merchant", websiteUsernameId: "player" };
        const scoped = { ...owner, sessionId: "case" };
        const consent = declarationConsent(notice);
        const prepare = data => preparePldDeclarations({ ...input, ...data, declarationConsentVersion: consent.version }, { consent, portal });
        const statement = prepare({ fundsOwnAndOnOwnBehalf: false });
        const dossier = { declarations: encryptJson(statement, evidenceContext(scoped, "declarations")) };
        assert.equal(declarationStatus(owner, dossier), "review_pending");
        assert.equal(declarationStatus(owner, { declarations: encryptJson({ knowsBeneficialOwner: false, dataAccurate: true }, evidenceContext(scoped, "declarations")) }), "missing");
        const fingerprint = declarationFingerprint(statement);
        const reviewOptions = { owner, dossier, operator: "fixture-operator", requestId: "request-review" };
        assert.throws(() => preparePldDeclarationsReview({ status: "accepted", declarationFingerprint: "stale", reason: "revisión", evidenceReference: "doc" }, reviewOptions), { code: "PLD_DECLARATIONS_REVIEW_CONFLICT" });
        assert.throws(() => preparePldDeclarationsReview({ status: "accepted", declarationFingerprint: fingerprint, reason: "revisión" }, reviewOptions));
        const review = preparePldDeclarationsReview({ status: "rejected", declarationFingerprint: fingerprint, reason: "datos faltantes" }, reviewOptions);
        dossier.declarationsReview = encryptJson(review, evidenceContext(scoped, "declarationsReview"));
        assert.equal(declarationStatus(owner, dossier), "review_rejected");
        const correction = preserveDeclarationReview(prepare({}), statement);
        const corrected = { ...dossier, declarations: encryptJson(correction, evidenceContext(scoped, "declarations")) };
        assert.equal(declarationStatus(owner, corrected), "review_pending");
        const final = preparePldDeclarationsReview({ status: "accepted", declarationFingerprint: declarationFingerprint(correction), reason: "constancia cotejada", evidenceReference: "review-1" }, { ...reviewOptions, dossier: corrected });
        corrected.declarationsReview = encryptJson(final, evidenceContext(scoped, "declarationsReview"));
        assert.equal(declarationStatus(owner, corrected), "review_accepted");
        assert.equal(final.reason, "CONSTANCIA COTEJADA");
    } finally {
        if (previous === undefined) delete process.env.PLD_EVIDENCE_KEY; else process.env.PLD_EVIDENCE_KEY = previous;
    }
});
