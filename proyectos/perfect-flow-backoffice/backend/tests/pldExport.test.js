import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { buildExpedientePdf, buildExpedienteZip, expedienteFiles, expedienteChecklist } from "../src/services/pldExport.service.js";

const storageId = "a".repeat(64);
const bytes = Buffer.from("fixture-evidence");
const file = { storageId, mimeType: "application/pdf", size: bytes.length, type: "beneficial_owner_declaration", status: "pending_review" };
const data = { websiteUsernameId: "fixture-user", identity: { verified: true, status: "verified" }, identityData: { legalName: "ANA MARÍA DE EJEMPLO", curp: "CURP EJEMPLO" },
    fiscal: { verified: false }, profileRecorded: false, declarationsRecorded: false, declarations: { knowsBeneficialOwner: true }, documents: [file], identityAttempts: [{ files: [file] }] };
const options = { clientId: "fixture", operator: "operador", generatedAt: new Date("2026-11-28T20:00:00Z") };

test("PDF corporativo y ZIP contienen inventario y evidencias sin duplicar", async () => {
    assert.equal(expedienteFiles(data).length, 1);
    assert.ok(expedienteChecklist(data).some(row => row[1].includes("Identificar")));
    assert.ok(expedienteChecklist(data).some(row => row[1].includes("Juegos con apuesta por internet")));
    assert.ok(expedienteChecklist(data).some(row => row[1].includes("325 UMA") && row[1].includes("645 UMA")));
    assert.ok(expedienteChecklist(data).some(row => row[1].includes("historial completo de juego")));
    const pdf = await buildExpedientePdf(data, options);
    assert.match(pdf.subarray(0, 8).toString(), /%PDF-/);
    let reads = 0;
    const archive = await buildExpedienteZip(data, options, async id => { assert.equal(id, storageId); reads++; return { mimeType: file.mimeType, content: bytes.toString("base64") }; });
    const zip = await JSZip.loadAsync(archive);
    assert.equal(reads, 1);
    assert.ok(zip.file("Expediente-PLD.pdf"));
    assert.equal(JSON.parse(await zip.file("expediente.json").async("string")).websiteUsernameId, "fixture-user");
    const inventory = JSON.parse(await zip.file("inventario.json").async("string"));
    assert.equal(inventory.files.length, 1);
    assert.deepEqual(await zip.file(inventory.files[0].filename).async("nodebuffer"), bytes);
});

test("ZIP no entrega archivo incompleto cuando falta evidencia o tamaño excede límite", async () => {
    await assert.rejects(buildExpedienteZip(data, options, async () => ({ mimeType: "image/png", content: bytes.toString("base64") })), { code: "PLD_EVIDENCE_INVALID" });
    await assert.rejects(buildExpedienteZip({ ...data, identityAttempts: [], documents: [{ ...file, size: 200*1024*1024 }] }, options, async () => { throw new Error("must not fetch"); }), { code: "PLD_EXPORT_TOO_LARGE" });
});
