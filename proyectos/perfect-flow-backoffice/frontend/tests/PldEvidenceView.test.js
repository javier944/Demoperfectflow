import test from "node:test";
import assert from "node:assert/strict";
import PldEvidenceView, { evidenceFileName } from "../src/application/PldEvidenceView.js";

const video = { type: "VIDEO", mimeType: "video/webm", storageId: "ab".repeat(32), size: 907928, status: "provider_evidence", url: "https://storage.invalid/private-token" };
const image = { type: "INE_FRONT", mimeType: "image/jpeg", storageId: "bc".repeat(32), size: 33691, status: "provider_evidence" };
const supplied = { type: "comprobante_domicilio", mimeType: "application/pdf", storageId: "cd".repeat(32), status: "pending_review", documentId: "fixture-doc" };
class Node {
    constructor(tag) { this.tag = tag; this.children = []; this.attributes = {}; }
    set textContent(text) { this.text = text; this.children = []; }
    get textContent() { return (this.text || "") + this.children.map(child => child.textContent).join(" "); }
    append(...children) { this.children.push(...children); }
    setAttribute(key, value) { this.attributes[key] = value; }
    click() { this.clicked = true; }
    find(predicate) { return [this, ...this.children.flatMap(child => child.find(() => true))].filter(predicate); }
}

test("Usa nombres de archivo seguros, con extensión WebM y referencia sin datos personales", () => {
    assert.equal(evidenceFileName(video), "pld-video-verificacion-abababababab.webm");
    assert.equal(evidenceFileName({ ...video, type: "../video-personal" }), "pld-evidencia-abababababab.webm");
    assert.equal(evidenceFileName({ ...video, storageId: "../video" }), null);
    assert.equal(evidenceFileName({ ...video, mimeType: "text/html" }), null);
});

test("Presenta intentos históricos y conserva los documentos adicionales sin duplicarlos", () => {
    const savedDocument = globalThis.document;
    globalThis.document = { createElement: tag => new Node(tag) };
    try {
        const root = new Node("main"), reviewed = [];
        const view = new PldEvidenceView({ customerId: "player", apiUrl: "", headers: () => ({}), renderReview: (_, file) => reviewed.push(file.documentId) });
        view.render(root, {
            identityAttempts: [
                { sessionId: "no-evidence", status: "failed", evidenceStatus: "not_available", files: [] },
                { sessionId: "historical-review", status: "review", evidenceStatus: "complete", files: [video, image] },
                { sessionId: "pending-attempt", status: "review", evidenceStatus: "pending", files: [] },
            ],
            documents: [video, supplied],
        }, "historical-review");
        const selected = root.find(node => node.className?.includes("pld-evidence__attempt--selected"));
        assert.equal(selected.length, 1);
        assert.match(selected[0].textContent, /historical-review/);
        assert.match(selected[0].textContent, /En revisión/);
        assert.match(selected[0].textContent, /Video de verificación/);
        assert.match(root.textContent, /Archivo de evidencias pendiente/);
        assert.match(root.textContent, /proveedor no entregó evidencias/);
        const buttons = root.find(node => node.tag === "button");
        assert.equal(buttons.length, 3);
        assert.deepEqual(reviewed, ["fixture-doc"]);
        assert.doesNotMatch(root.textContent, /storage.invalid|private-token/);
    } finally { globalThis.document = savedDocument; }
});

test("Descarga únicamente desde el endpoint propio de archivos y no abre el enlace del proveedor", async () => {
    const savedDocument = globalThis.document;
    const links = [], calls = [], errors = [];
    globalThis.document = { createElement: tag => { const node = new Node(tag); if (tag === "a") links.push(node); return node; } };
    try {
        const view = new PldEvidenceView({ customerId: "player+test", apiUrl: "http://backoffice.test", headers: () => ({ Authorization: "Bearer synthetic" }), onError: msg => errors.push(msg),
            request: async (url, options) => { calls.push({ url, options }); return new Response(Buffer.from([1, 2]), { headers: { "Content-Type": "video/webm" } }); } });
        const button = new Node("button");
        await view.download(video, evidenceFileName(video), button);
        assert.equal(calls[0].url, "http://backoffice.test/api/pld/expedients/player%2Btest/files/" + video.storageId);
        assert.equal(calls[0].options.headers.Authorization, "Bearer synthetic");
        assert.equal(calls[0].options.cache, "no-store");
        assert.match(links[0].href, /^blob:/);
        assert.equal(links[0].download, evidenceFileName(video));
        assert.equal(links[0].clicked, true);
        assert.equal(button.disabled, false);
        assert.deepEqual(errors, []);
        view.request = async () => new Response("Not media", { headers: { "Content-Type": "text/html" } });
        await view.download(video, evidenceFileName(video), button);
        assert.equal(links.length, 1);
        assert.equal(errors.length, 1);
    } finally { globalThis.document = savedDocument; }
});
