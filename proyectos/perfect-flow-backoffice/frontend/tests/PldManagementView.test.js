import test from "node:test";
import assert from "node:assert/strict";
import PldManagementView from "../src/application/PldManagementView.js";

class Node {
    constructor(tag) { this.tag = tag; this.children = []; this.attributes = {}; this.value = ""; }
    set textContent(text) { this.text = text; this.children = []; }
    get textContent() { return (this.text || "") + this.children.map(child => child.textContent).join(" "); }
    append(...children) { this.children.push(...children); }
    setAttribute(key, value) { this.attributes[key] = value; }
    reportValidity() { return true; }
    find(predicate) { return [this, ...this.children.flatMap(child => child.find(() => true))].filter(predicate); }
}
const run = async operation => {
    const document = globalThis.document;
    globalThis.document = { createElement: tag => new Node(tag) };
    try {
        const root = new Node("section");
        const calls = [];
        const view = new PldManagementView({ customerId: "player+test", apiUrl: "http://backoffice.test", headers: () => ({ Authorization: "Bearer fixture" }), isCurrent: () => true,
            request: async (url, options) => { calls.push({ url, options }); return new Response(JSON.stringify({ success: true }), { headers: { "Content-Type": "application/json" } }); } });
        await operation(root, view, calls);
    } finally { globalThis.document = document; }
};
const field = (root, name) => root.find(node => node.name === name)[0];
const submit = (form) => form.onsubmit({ preventDefault() {} });

test("El expediente usa la dirección INE vigente sin pedir que el operador la divida; no confirma el domicilio por sí solo", async () => run(async (root, view, calls) => {
    view.render(root, { identity: { verified: true, sessionId: "current" }, identityData: { address: "Dirección OCR de prueba" }, profileRecorded: false });
    assert.match(root.textContent, /Domicilio de INE validada: Dirección OCR de prueba/);
    assert.equal(field(root, "addressSource").value, "verified_ine");
    assert.equal(field(root, "street").disabled, true);
    field(root, "countryOfBirth").value = "fixture";
    field(root, "nationality").value = "fixture";
    field(root, "occupation").value = "fixture";
    field(root, "phone").value = "+12025550123";
    field(root, "email").value = "player@example.test";
    const profile = root.find(node => node.tag === "form")[0];
    await submit(profile);
    assert.equal(calls.length, 0);
    field(root, "addressConfirmed").checked = true;
    await submit(profile);
    const body = JSON.parse(calls[0].options.body);
    assert.deepEqual(body, { countryOfBirth: "fixture", nationality: "fixture", occupation: "fixture", phone: "+12025550123", email: "player@example.test", addressConfirmed: true, addressSource: "verified_ine" });
    assert.equal(calls[0].url, "http://backoffice.test/api/pld/expedients/player%2Btest/profile");
}));

test("Un intento histórico no se presenta como domicilio INE confirmado", async () => run(async (root, view) => {
    view.render(root, { identity: { verified: true, sessionId: "current" }, identityData: { address: "Dirección histórica" } }, "historical");
    assert.equal(field(root, "addressSource"), undefined);
    assert.match(root.textContent, /Domicilio leído de la identificación consultada/);
    assert.equal(field(root, "street").disabled, false);
}));

test("Declaraciones requieren registrar la evidencia del titular, sin crear aceptación por él", async () => run(async (root, view, calls) => {
    view.render(root, {});
    const declarations = root.find(node => node.tag === "form")[1];
    field(root, "fundsOwnAndOnOwnBehalf").value = "true";
    field(root, "knowsBeneficialOwner").value = "false";
    field(root, "dataAccurate").checked = true;
    field(root, "privacyNoticeAccepted").checked = true;
    field(root, "privacyNoticeVersion").value = "fixture-v1";
    field(root, "signatureReference").value = "fixture-reference";
    await submit(declarations);
    assert.equal(calls.length, 0);
    field(root, "recordedByMerchant").checked = true;
    await submit(declarations);
    assert.deepEqual(JSON.parse(calls[0].options.body), { fundsOwnAndOnOwnBehalf: true, knowsBeneficialOwner: false, dataAccurate: true, privacyNoticeAccepted: true, privacyNoticeVersion: "fixture-v1", signatureReference: "fixture-reference", recordedByMerchant: true });
}));
test("La revisión necesita evidencia para aceptar y se vincula a la declaración exacta", async () => run(async (root, view, calls) => {
    view.render(root, { declarationsStatus: "review_pending", declarationsFingerprint: "digest" });
    const review = root.find(node => node.tag === "form")[2];
    field(root, "declarationsReviewStatus").value = "accepted";
    field(root, "declarationsReviewReason").value = "motivo cotejado";
    await submit(review);
    assert.equal(calls.length, 0);
    field(root, "declarationsReviewEvidence").value = "evidence-123";
    await submit(review);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "http://backoffice.test/api/pld/expedients/player%2Btest/declarations/review");
    assert.deepEqual(JSON.parse(calls[0].options.body), { declarationFingerprint: "digest", status: "accepted", reason: "MOTIVO COTEJADO", evidenceReference: "evidence-123" });
}));
test("Los documentos adicionales permanecen opcionales y sólo se envían archivos válidos al Backoffice", async () => run(async (root, view, calls) => {
    view.render(root, {});
    const documents = root.find(node => node.tag === "form")[2];
    const file = field(root, "document");
    assert.equal(file.accept, "application/pdf,image/jpeg,image/png");
    await submit(documents);
    assert.equal(calls.length, 0);
    file.files = [{ size: 4 * 1024 * 1024 + 1, type: "application/pdf" }];
    await submit(documents);
    assert.equal(calls.length, 0);
    file.files = [{ size: 5, type: "text/html" }];
    await submit(documents);
    assert.equal(calls.length, 0);
    const originalReader = globalThis.FileReader;
    try {
        globalThis.FileReader = class {
            readAsDataURL() { this.result = "data:application/pdf;base64,JVBERi0="; this.onload(); }
        };
        file.files = [{ size: 5, type: "application/pdf" }];
        await submit(documents);
        assert.deepEqual(JSON.parse(calls[0].options.body), { category: "address_proof", mimeType: "application/pdf", contentBase64: "JVBERi0=" });
        assert.equal(calls[0].url, "http://backoffice.test/api/pld/expedients/player%2Btest/documents");
    } finally { globalThis.FileReader = originalReader; }
}));
