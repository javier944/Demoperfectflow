import assert from "node:assert/strict";
import test from "node:test";
import { ineBirthConsistency } from "../src/utils/ineDocumentConsistency.js";
import { evaluateAwsIdentityData } from "../src/services/pldAwsIdentity.service.js";
import { publicStandaloneIdentityData } from "../src/controllers/standaloneIdentity.controller.js";

test("Compara el nacimiento observado sin completar el siglo o campos faltantes", () => {
    assert.equal(ineBirthConsistency("1990-01-02", { birthDateYYMMDD: "900102" }), "match");
    assert.equal(ineBirthConsistency("02/01/1990", { birthDateYYMMDD: "900102" }), "match");
    assert.equal(ineBirthConsistency("1990-01-02", { birthDateYYMMDD: "900103" }), "mismatch");
    assert.equal(ineBirthConsistency("1990-02-30", { birthDateYYMMDD: "900230" }), "unknown");
    assert.equal(ineBirthConsistency("1990-01-02", {}), "unknown");
    assert.equal(ineBirthConsistency("1990-01-02", { birthDateYYMMDD: "9001" }), "unknown");
    assert.equal(ineBirthConsistency("1990-01-02", { reason: "MRZ_SECOND_LINE_UNTRUSTED" }), "untrusted");
    assert.equal(ineBirthConsistency("1990-01-02", { reason: "MRZ_SECOND_LINE_INCONSISTENT" }), "untrusted");
});

test("Una discrepancia entre las caras mantiene PLD en revision aun con otros controles aprobados", () => {
    const result = evaluateAwsIdentityData({
        ocrFront: { fecha_nacimiento: "1990-01-02" }, ocrBack: {}, backConsistency: { birthDateYYMMDD: "900103" },
        liveness: { passed: true }, faceMatch: { passed: true }, officialIne: { valid: true }, officialCurp: { valid: true },
        mode: "aws_verificamex_hybrid", expectedName: "PERSONA DE PRUEBA"
    });
    assert.deepEqual(result, { status: "review", reason: "IDENTITY_DATA_MISMATCH" });
});

test("Auditoria interna cifrada no aumenta el contrato publico", () => {
    const data = { status: "completed", serviceId: "ine_ocr_back", result: { side: "back", fields: {}, documentConsistency: { birthDateYYMMDD: "900102", reason: "observed" }, officialValidation: false } };
    const view = publicStandaloneIdentityData(data);
    assert.deepEqual(view.result, { side: "back", fields: {}, officialValidation: false });
    assert.ok(data.result.documentConsistency);
    const pending = { status: "processing", result: null };
    assert.equal(publicStandaloneIdentityData(pending), pending);
});
