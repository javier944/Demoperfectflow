import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { downloadProviderFile, validateEvidenceBytes, sealEvidence, openEvidence, evidenceContext } from "../src/services/pldEvidence.service.js";

// Cabecera EBML sintética con DocType=webm, Segment de tamaño conocido y un elemento Void.
const webm = Buffer.from("1a45dfa3874282847765626d1853806783ec8100", "hex");
const metadata = (bytes, overrides = {}) => ({
    id: "video-fixture", file_type: "VIDEO", mime_type: "video/webm", size: bytes.length,
    url: "https://storage.googleapis.com/evidence-fixture", ...overrides
});

test("WebM del proveedor admite la cabecera EBML con DocType webm y Segment", async () => {
    const file = metadata(webm);
    assert.deepEqual(validateEvidenceBytes(file, webm), webm);
    assert.deepEqual(await downloadProviderFile(file, async () => new Response(webm)), webm);
    const streamingWebm = Buffer.from("1a45dfa3874282847765626d18538067ffec8100", "hex");
    assert.deepEqual(validateEvidenceBytes(metadata(streamingWebm), streamingWebm), streamingWebm);
});

test("WebM rechaza texto, Matroska, cabeceras truncadas y Segment sin contenido", () => {
    for (const bytes of [
        Buffer.from("not-a-video"),
        Buffer.from("1a45dfa38b4282886d6174726f736b611853806783ec8100", "hex"),
        webm.subarray(0, 10),
        webm.subarray(0, 15),
        webm.subarray(0, webm.length - 1),
        Buffer.from("1a45dfa3874282847765626d1853806780", "hex")
    ]) assert.throws(() => validateEvidenceBytes(metadata(bytes), bytes), { code: "PLD_STORAGE_UNAVAILABLE" });
});

test("Videos conservan límites acotados, tamaño declarado y almacenamiento autorizado", async () => {
    let requests = 0;
    const send = async () => { requests++; return new Response(webm); };
    await assert.rejects(downloadProviderFile(metadata(webm, { size: 32 * 1024 * 1024 + 1 }), send));
    await assert.rejects(downloadProviderFile(metadata(webm, { mime_type: "image/jpeg", size: 8 * 1024 * 1024 + 1 }), send));
    await assert.rejects(downloadProviderFile(metadata(webm, { url: "https://storage.googleapis.com.example.test/fixture" }), send));
    await assert.rejects(downloadProviderFile(metadata(webm, { url: "http://storage.googleapis.com/fixture" }), send));
    assert.equal(requests, 0);
    await assert.rejects(downloadProviderFile(metadata(webm, { size: webm.length - 1 }), send));
    await assert.rejects(downloadProviderFile(metadata(webm, { size: webm.length + 1 }), send));
    assert.equal(requests, 2);
    const larger = Buffer.concat([Buffer.from("1a45dfa3874282847765626d18538067ff", "hex"), Buffer.alloc(9 * 1024 * 1024)]);
    assert.equal(validateEvidenceBytes(metadata(larger), larger), larger);
});

test("Video de identidad se conserva cifrado y autenticado para su comercio y sesión", () => {
    const key = randomBytes(32);
    const owner = { clientId: "tenant-a", websiteUsernameId: "player", sessionId: "session" };
    const context = evidenceContext(owner, "video-fixture");
    const encrypted = sealEvidence(validateEvidenceBytes(metadata(webm), webm), context, key);
    assert.notDeepEqual(encrypted, webm);
    assert.deepEqual(openEvidence(encrypted, context, key), webm);
    assert.throws(() => openEvidence(encrypted, evidenceContext({ ...owner, clientId: "tenant-b" }, "video-fixture"), key));
    const changed = Buffer.from(encrypted);
    changed[changed.length - 1] ^= 1;
    assert.throws(() => openEvidence(changed, context, key));
});
