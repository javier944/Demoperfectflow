/** Ráfaga sintética con el mismo procesador OpenCV; no realiza solicitudes a proveedores. */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PF_PLAYWRIGHT_MODULE || "playwright");
const root = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "pf-document-burst-"));
const { asset, writeOpenCVAsset } = require("../webpack.opencv.cjs");
let server, browser;
try {
    writeOpenCVAsset(temp);
    const paths = Object.fromEntries(["DocumentBurst.js", "DocumentPhoto.js", "DocumentQuality.js", "DocumentOpenCV.js", "DocumentLocalOcr.js", "DocumentLocalOcrLoader.js"].map(file =>
        ["/shared/" + file, path.join(root, "public", "shared", file)]));
    paths["/shared/" + asset] = path.join(temp, asset);
    server = http.createServer((req, res) => {
        res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; img-src 'self' data:");
        if (req.url === "/") return res.writeHead(200, { "Content-Type": "text/html; charset=UTF-8" }).end("<!DOCTYPE html><title>Ráfaga local</title>");
        const filename = paths[req.url];
        if (!filename) return res.writeHead(404).end();
        res.setHeader("Content-Type", "text/javascript; charset=UTF-8");
        fs.createReadStream(filename).pipe(res);
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH ||
        "C:/Program Files/Google/Chrome/Application/chrome.exe" });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const external = [], errors = [];
    await context.route("**/*", route => {
        if (route.request().url().startsWith(origin + "/")) return route.continue();
        external.push(route.request().url());
        return route.abort();
    });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin);
    const result = await page.evaluate(async () => {
        const { selectDocumentPhoto, rankDocumentCandidate } = await import("/shared/DocumentBurst.js");
        const { prepareDocumentPhoto } = await import("/shared/DocumentPhoto.js");
        const { loadDocumentOpenCV } = await import("/shared/DocumentOpenCV.js");
        const cv = await loadDocumentOpenCV();
        const fixture = async (name, { blur = 0, angle = .055, cut = false, glare = false, texture = false, noCard = false } = {}) => {
            const card = document.createElement("canvas"), canvas = document.createElement("canvas");
            card.width = 1200;
            card.height = 756;
            canvas.width = 1600;
            canvas.height = 1200;
            let ctx = card.getContext("2d");
            ctx.fillStyle = "#d9d9d9";
            ctx.fillRect(0, 0, card.width, card.height);
            ctx.fillStyle = "#333";
            ctx.font = "bold 44px sans-serif";
            ctx.fillText("TARJETA FICTICIA " + name, 105, 92);
            ctx.font = "25px sans-serif";
            for (let n = 0; n < 12; n++) {
                ctx.fillText("DATOS SINTÉTICOS PARA PRUEBA " + n, 360, 160 + 44 * n);
                ctx.fillText("X X X X", 95, 160 + 44 * n);
            }
            ctx.fillRect(75, 180, 210, 280);
            ctx.fillStyle = "#999";
            for (let i = 0; i < 18; i++) ctx.fillRect(85, 185 + i * 14, 180, 5);
            if (glare) {
                ctx.fillStyle = "#fff";
                ctx.fillRect(360, 185, 415, 420);
            }
            ctx = canvas.getContext("2d");
            ctx.fillStyle = "#434852";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            if (texture) {
                ctx.strokeStyle = "#aaa"; ctx.lineWidth = 7;
                for (let i = -canvas.height; i < canvas.width; i += 21) {
                    ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i + canvas.height, canvas.height); ctx.stroke();
                }
            }
            if (!noCard) {
                ctx.translate(cut ? 370 : 800, 600);
                ctx.rotate(angle);
                ctx.filter = blur ? `blur(${blur}px)` : "none";
                ctx.drawImage(card, -600, -378);
            }
            const originalBlob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", .94));
            const source = await createImageBitmap(originalBlob);
            canvas.width = canvas.height = card.width = card.height = 0;
            return { name, source, originalBlob, sourceType: "still" };
        };
        const blurred = await fixture("movida", { blur: 14, texture: true });
        const sharp = await fixture("nitida", { angle: .25 });
        const mild = await fixture("ligera", { angle: .25, blur: 3 });
        const glare = await fixture("reflejo", { glare: true });
        const cut = await fixture("corte", { cut: true });
        const background = await fixture("fondo", { texture: true, noCard: true });
        const candidates = [blurred, sharp, mild, glare, cut, background];
        const rank = candidate => rankDocumentCandidate(candidate, { cv });
        const ranks = Object.fromEntries(candidates.map(candidate => [candidate.name, rank(candidate)]));
        const order = [];
        const selected = await selectDocumentPhoto([blurred, sharp, background], {
            rankPhoto: rank, preparePhoto: async (source, options) => {
                order.push(candidates.find(candidate => candidate.source === source)?.name);
                return prepareDocumentPhoto(source, options);
            }
        });
        // Verifica que el navegador no sustituya ni mezcle originales de otra foto.
        const bytes = new Uint8Array(await sharp.originalBlob.arrayBuffer());
        const original = atob(selected?.originalImage?.base64 || "");
        const preserved = original.length === bytes.length && bytes.every((byte, i) => byte === original.charCodeAt(i));
        const noReady = await selectDocumentPhoto([blurred, glare, cut]);
        candidates.forEach(candidate => candidate.source.close());
        return { ranks, order, status: selected?.status, preserved, noReady: { status: noReady?.status, failure: noReady?.quality?.failure } };
    });
    console.log(JSON.stringify(result, null, 2));
    const { ranks } = result;
    for (const key of ["movida", "reflejo", "corte", "fondo"]) {
        assert.ok(ranks.nitida.tier > ranks[key].tier ||
            ranks.nitida.tier === ranks[key].tier && ranks.nitida.score > ranks[key].score, JSON.stringify(ranks));
    }
    assert.ok(ranks.nitida.tier > ranks.ligera.tier ||
        ranks.nitida.tier === ranks.ligera.tier && ranks.nitida.score >= ranks.ligera.score, JSON.stringify(ranks));
    assert.deepEqual(result.order, ["nitida"]);
    assert.equal(result.status, "ready");
    assert.equal(result.preserved, true);
    assert.notEqual(result.noReady.status, "ready");
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    console.log("Ráfaga local: selección por documento, original correcto y rechazo de fotografías insuficientes comprobados.");
} finally {
    if (browser) await browser.close();
    if (server) await new Promise(resolve => server.close(resolve));
    for (const filename of fs.readdirSync(temp)) fs.unlinkSync(path.join(temp, filename));
    fs.rmdirSync(temp);
}
