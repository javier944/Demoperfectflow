/** Integración real de OpenCV/WASM con fotografías ficticias, sin servicios externos. */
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
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "pf-document-photo-"));
const { asset, writeOpenCVAsset } = require("../webpack.opencv.cjs");
let server, browser;
try {
    writeOpenCVAsset(temp);
    const paths = Object.fromEntries(["DocumentPhoto.js", "DocumentQuality.js", "DocumentOpenCV.js", "DocumentBurst.js", "DocumentLocalOcr.js", "DocumentLocalOcrLoader.js"].map(file =>
        ["/shared/" + file, path.join(root, "public", "shared", file)]));
    paths["/shared/" + asset] = path.join(temp, asset);
    server = http.createServer((req, res) => {
        res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data: blob:; connect-src 'self'");
        if (req.url === "/") {
            res.setHeader("Content-Type", "text/html");
            return res.end("<!doctype html><meta charset=utf-8><title>Foto sintética</title>");
        }
        const file = paths[req.url];
        if (!file) { res.statusCode = 404; return res.end(); }
        res.setHeader("Content-Type", "text/javascript");
        fs.createReadStream(file).pipe(res);
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = "http://127.0.0.1:" + server.address().port;
    const chromiumPath = process.env.PF_BROWSER_EXECUTABLE || "C:/Program Files/Google/Chrome/Application/chrome.exe";
    browser = await chromium.launch({ headless: true, executablePath: fs.existsSync(chromiumPath) ? chromiumPath : undefined });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
    const external = [];
    await context.route("**/*", route => {
        if (route.request().url().startsWith(origin + "/")) return route.continue();
        external.push(route.request().url());
        return route.abort();
    });
    const page = await context.newPage(), errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin);
    const result = await page.evaluate(async () => {
        const { prepareDocumentPhoto, rotateDocumentImage, rotateDocumentImage180 } = await import("/shared/DocumentPhoto.js");
        const { rankDocumentCandidate } = await import("/shared/DocumentBurst.js");
        const { loadDocumentOpenCV } = await import("/shared/DocumentOpenCV.js");
        const cv = await loadDocumentOpenCV();
        const fixture = ({ background = "#d9d9d9", outside = [67, 72, 82], cut = false, glare = false, blank = false, dark = false, blur = false,
            partialBlur = false, bottomBlur = false, frontDataBlur = false, centralQr = false, unevenLight = false,
            angle = .055, offCenter = false, vertical = false, ambiguous = false, highRes = false, tinyCard = false, narrowMargin = false, zeroMargin = false } = {}) => {
            const card = document.createElement("canvas"), canvas = document.createElement("canvas");
            card.width = highRes ? 1760 : 1200;
            card.height = highRes ? 1110 : 756;
            canvas.width = highRes ? 2200 : 1600;
            canvas.height = highRes ? 1500 : 1200;
            let ctx = card.getContext("2d");
            ctx.fillStyle = background;
            ctx.fillRect(0, 0, card.width, card.height);
            if (!blank) {
                ctx.fillStyle = "#333333";
                ctx.font = "bold 44px sans-serif";
                ctx.fillText("TARJETA FICTICIA", 105, 92);
                ctx.font = "25px sans-serif";
                for (let n = 0; n < 12; n++) {
                    ctx.fillText("DATOS SINTÉTICOS PARA PRUEBA " + n, 360, 160 + 44 * n);
                    ctx.fillText("X X X X", 95, 160 + 44 * n);
                }
                ctx.fillRect(75, 180, 210, 280);
                ctx.fillStyle = "#999";
                for (let i = 0; i < 18; i++) ctx.fillRect(85, 185 + i * 14, 180, 5);
            }
            if (glare) {
                ctx.fillStyle = "#fff";
                ctx.fillRect(360, 185, 415, 420);
            }
            if (centralQr) {
                // Simula un código QR nítido en el centro del reverso; no debe compensar una franja MRZ borrosa.
                ctx.fillStyle = "#111";
                for (let ry = 0; ry < 14; ry++) for (let rx = 0; rx < 14; rx++) {
                    if ((rx + ry) % 2 === 0 || (rx * 3 + ry) % 5 === 0) ctx.fillRect(460 + rx * 18, 220 + ry * 18, 12, 12);
                }
            }
            if (partialBlur || bottomBlur || frontDataBlur) {
                const original = document.createElement("canvas");
                original.width = card.width;
                original.height = card.height;
                original.getContext("2d").drawImage(card, 0, 0);
                ctx.save();
                ctx.beginPath();
                if (bottomBlur) ctx.rect(0, card.height * .74, card.width, card.height * .26);
                else if (frontDataBlur) ctx.rect(card.width * .28, card.height * .14, card.width * .70, card.height * .78);
                else ctx.rect(470, 0, 730, card.height);
                ctx.clip();
                ctx.filter = bottomBlur ? "blur(10px)" : frontDataBlur ? "blur(12px)" : "blur(11px)";
                ctx.drawImage(original, 0, 0);
                ctx.restore();
            }
            // Crea una fotografía sintética por coordenadas inversas; no recurre a
            // líneas de Canvas que introducirían falsas señales de nitidez.
            const data = ctx.getImageData(0, 0, card.width, card.height).data;
            ctx = canvas.getContext("2d");
            const image = ctx.createImageData(canvas.width, canvas.height);
            const cos = Math.cos(angle), sin = Math.sin(angle);
            const cx = canvas.width / 2, cy = canvas.height / 2;
            const halfW = card.width / 2, halfH = card.height / 2;
            const shrink = tinyCard ? 2.15 : 1;
            for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
                const rx = (x - (cut ? cx * 0.525 : offCenter ? cx - 100 : cx)) * shrink, ry = (y - cy) * shrink;
                const py = Math.round(-sin * rx + cos * ry + halfH);
                const scale = .94 + .10 * py / card.height;
                const px = Math.round((cos * rx + sin * ry - (py / card.height - .5) * (card.width * 0.0625)) / scale + halfW);
                const i = (y * canvas.width + x) * 4;
                if (px >= 0 && px < card.width && py >= 0 && py < card.height) {
                    const from = (py * card.width + px) * 4;
                    image.data[i] = data[from];
                    image.data[i + 1] = data[from + 1];
                    image.data[i + 2] = data[from + 2];
                } else {
                    image.data[i] = outside[0];
                    image.data[i + 1] = outside[1];
                    image.data[i + 2] = outside[2];
                }
                image.data[i + 3] = 255;
            }
            if (blur) {
                const raw = document.createElement("canvas");
                raw.width = canvas.width;
                raw.height = canvas.height;
                raw.getContext("2d").putImageData(image, 0, 0);
                ctx.filter = "blur(18px)";
                ctx.drawImage(raw, 0, 0);
                ctx.filter = "none";
            } else ctx.putImageData(image, 0, 0);
            if (unevenLight) {
                const grad = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
                grad.addColorStop(0, "rgba(0,0,0,0.32)");
                grad.addColorStop(0.5, "rgba(0,0,0,0)");
                grad.addColorStop(1, "rgba(255,255,255,0.18)");
                ctx.fillStyle = grad;
                ctx.fillRect(0, 0, canvas.width, canvas.height);
            }
            if (dark) {
                ctx.fillStyle = "rgba(0,0,0,.90)";
                ctx.fillRect(0, 0, canvas.width, canvas.height);
            }
            if (narrowMargin || zeroMargin) {
                // Reencuadre de foto ficticia: margen exterior real inferior a
                // 1.2%, o margen eliminado por completo (documento cortado).
                let right = 0;
                for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
                    const i = (y * canvas.width + x) * 4;
                    if (Math.abs(image.data[i] - outside[0]) + Math.abs(image.data[i + 1] - outside[1]) +
                        Math.abs(image.data[i + 2] - outside[2]) > 20) right = Math.max(right, x);
                }
                const cropped = document.createElement("canvas");
                cropped.width = zeroMargin ? right - 24 : right + 1 + Math.round(canvas.width * .008);
                cropped.height = canvas.height;
                cropped.getContext("2d").drawImage(canvas, 0, 0);
                return cropped;
            }
            if (vertical || ambiguous) {
                const modified = document.createElement("canvas");
                modified.width = vertical ? canvas.height : 2 * canvas.width;
                modified.height = vertical ? canvas.width : canvas.height;
                const target = modified.getContext("2d");
                if (vertical) {
                    target.translate(0, canvas.width);
                    target.rotate(-Math.PI / 2);
                }
                target.drawImage(canvas, 0, 0);
                if (ambiguous) target.drawImage(canvas, canvas.width, 0);
                return modified;
            }
            return canvas;
        };
        const summary = async (options, unavailable = false) => {
            const source = fixture(options);
            const blob = await new Promise(resolve => source.toBlob(resolve, options.mimeType || "image/jpeg", .92));
            const data = await prepareDocumentPhoto(source, { originalBlob: blob, side: options.side,
                ...(unavailable ? { loadOpenCV: async () => { throw Error("simulado"); } } : {}),
                ...(options.forceSecondary ? { detectQuad: () => null } : {}),
                ...(options.forceAmbiguity ? { detectQuad: (_cv, _pixels, _guide, _current, diagnostic) => {
                    diagnostic.ambiguous = true; return null;
                } } : {}) });
            const binarySize = image => image ? atob(image.base64).length : 0;
            let size = null, preserved = false, reviewOriginalPreserved = false;
            if (data.image) {
                const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data.image.base64), c => c.charCodeAt(0))], { type: data.image.mimeType }));
                size = { width: bitmap.width, height: bitmap.height };
                bitmap.close();
            }
            if (data.originalImage) {
                const bytes = new Uint8Array(await blob.arrayBuffer());
                const base64 = atob(data.originalImage.base64);
                preserved = data.originalImage.mimeType === blob.type && base64.length === bytes.length &&
                    bytes.every((byte, i) => byte === base64.charCodeAt(i));
            } else if (data.image) {
                const bytes = new Uint8Array(await blob.arrayBuffer()), base64 = atob(data.image.base64);
                reviewOriginalPreserved = base64.length === bytes.length && bytes.every((byte, i) => byte === base64.charCodeAt(i));
            }
            let rotated180Ok = false, rotated90Ok = false, rotated270Ok = false;
            if (options.testRotate180 && data.image) {
                const rot = await rotateDocumentImage180(data.image);
                rotated180Ok = Boolean(rot?.image?.base64 && rot.width === size?.width && rot.height === size?.height && rot.image.base64 !== data.image.base64);
                const rot90 = await rotateDocumentImage(data.image, 90);
                rotated90Ok = Boolean(rot90?.image?.base64 && rot90.width === size?.height && rot90.height === size?.width);
                const rot270 = await rotateDocumentImage(data.image, 270);
                rotated270Ok = Boolean(rot270?.image?.base64 && rot270.width === size?.height && rot270.height === size?.width);
            }
            return { status: data.status, quality: data.quality, corrected: data.corrected,
                ...(options.testRotate180 ? { rotated180Ok, rotated90Ok, rotated270Ok } : {}),
                imageBytes: binarySize(data.image), fullBytes: binarySize(data.fullImage), originalBytes: binarySize(data.originalImage), size,
                preserved, reviewOriginalPreserved, corners: data.corners };
        };
        let current = true;
        const cancelled = await prepareDocumentPhoto(fixture(), {
            loadOpenCV: async () => { current = false; return cv; }, isCurrent: () => current
        });
        const goodFrontResult = await summary({ side: "frontImage", testRotate180: true });
        // Ranking de ráfaga por lado: en el reverso, MRZ nítido vence a QR central nítido con MRZ borroso.
        const qrSharpMrzBlurRank = rankDocumentCandidate({ source: fixture({ centralQr: true, bottomBlur: true }), sourceType: "still" }, { cv, side: "backImage" });
        const mrzSharpRank = rankDocumentCandidate({ source: fixture({ centralQr: true }), sourceType: "still" }, { cv, side: "backImage" });
        const frontDataBlurRank = rankDocumentCandidate({ source: fixture({ frontDataBlur: true }), sourceType: "still" }, { cv, side: "frontImage" });
        const frontSharpRank = rankDocumentCandidate({ source: fixture({}), sourceType: "still" }, { cv, side: "frontImage" });
        return { cv: typeof cv.warpPerspective === "function",
            good: await summary({}), frontGood: goodFrontResult,
            frontDataBlur: await summary({ side: "frontImage", frontDataBlur: true }),
            unevenLight: await summary({ unevenLight: true, background: "#c8c8c8", outside: [152, 152, 152] }),
            woodDesk: await summary({ background: "#e2e6ec", outside: [194, 158, 114] }),
            rotated180Ok: goodFrontResult.rotated180Ok,
            rotated90Ok: goodFrontResult.rotated90Ok,
            rotated270Ok: goodFrontResult.rotated270Ok,
            burstBackMrzWins: mrzSharpRank.tier > qrSharpMrzBlurRank.tier || (mrzSharpRank.tier === qrSharpMrzBlurRank.tier && mrzSharpRank.score > qrSharpMrzBlurRank.score),
            burstFrontTextWins: frontSharpRank.tier > frontDataBlurRank.tier || (frontSharpRank.tier === frontDataBlurRank.tier && frontSharpRank.score > frontDataBlurRank.score),
            white: await summary({ background: "#ffffff" }), darkBg: await summary({ outside: [14, 18, 24] }),
            highRes: await summary({ highRes: true }), tinyCard: await summary({ tinyCard: true }),
            png: await summary({ mimeType: "image/png" }),
            colorContrast: await summary({ background: "#d69bb1", outside: [116, 207, 142] }),
            lowContrast: await summary({ background: "#c1c1c1", outside: [170, 170, 170] }),
            vertical: await summary({ vertical: true }), ambiguous: await summary({ ambiguous: true }),
            secondaryFront: await summary({ forceSecondary: true, angle: 0 }),
            secondaryVertical: await summary({ forceSecondary: true, vertical: true, angle: 0 }),
            secondaryCut: await summary({ forceSecondary: true, cut: true, angle: 0 }),
            secondaryAmbiguous: await summary({ forceAmbiguity: true, angle: 0 }),
            narrowMargin: await summary({ narrowMargin: true, angle: 0 }),
            zeroMargin: await summary({ zeroMargin: true, angle: 0 }),
            backGood: await summary({ side: "backImage" }), backBlur: await summary({ side: "backImage", bottomBlur: true }),
            moderateTilt: await summary({ angle: .25 }), offCenter: await summary({ offCenter: true }),
            partialBlur: await summary({ partialBlur: true }),
            cut: await summary({ cut: true }), glare: await summary({ glare: true }),
            blank: await summary({ blank: true }), dark: await summary({ dark: true }),
            blur: await summary({ blur: true }), unavailable: await summary({}, true),
            cancelled: { status: cancelled.status, image: cancelled.image, originalImage: cancelled.originalImage } };
    });
    console.log(JSON.stringify(result, null, 2));
    assert.equal(result.cv, true);
    for (const key of ["good", "frontGood", "unevenLight", "woodDesk", "white", "darkBg", "highRes", "moderateTilt", "offCenter", "png", "colorContrast", "lowContrast", "vertical", "backGood"]) {
        const row = result[key];
        assert.equal(row.status, "ready", JSON.stringify(row));
        assert.equal(row.corrected, true);
        assert.equal(row.preserved, true);
        assert.equal(row.corners.length, 4);
        assert.ok(row.size.width >= 720 && row.size.height >= 450);
        assert.ok(row.imageBytes <= 2 * 1024 * 1024 && row.originalBytes <= 2 * 1024 * 1024 && row.fullBytes > 0 && row.fullBytes <= 2 * 1024 * 1024);
        assert.equal(row.quality.imageWidth, row.size.width);
        assert.equal(row.quality.imageHeight, row.size.height);
        assert.equal(row.quality.originalImageKind, "exact_native");
    }
    // El detector alternativo solo puede rectificar si recupera cuatro bordes
    // realmente observados, tambien al girar una credencial vertical.
    for (const key of ["secondaryFront", "secondaryVertical"]) {
        assert.equal(result[key].corrected, true, JSON.stringify(result[key]));
        assert.match(result[key].quality.detector, /^line-evidence/);
        assert.equal(result[key].preserved, true);
        assert.ok(result[key].size.width >= 720);
    }
    for (const key of ["secondaryCut", "secondaryAmbiguous"]) {
        assert.equal(result[key].corrected, false, JSON.stringify(result[key]));
        assert.notEqual(result[key].status, "ready");
    }
    assert.equal(result.narrowMargin.corrected, true, JSON.stringify(result.narrowMargin));
    assert.equal(result.narrowMargin.preserved, true);
    assert.equal(result.zeroMargin.corrected, false, JSON.stringify(result.zeroMargin));
    assert.notEqual(result.zeroMargin.status, "ready");
    assert.ok(result.good.quality.upscaleFactor > 1 && result.good.quality.upscaleFactor <= 2, JSON.stringify(result.good.quality));
    assert.equal(result.good.quality.enhancementApplied, true);
    assert.equal(result.highRes.quality.upscaleFactor, 1, "Alta resolución nativa no se amplía innecesariamente");
    assert.equal(result.highRes.quality.enhancementApplied, false, "Foto limpia de alta resolución no aplica filtros LAB/CLAHE innecesarios");
    assert.equal(result.highRes.quality.selectedVersion, "full_rectified");
    assert.notEqual(result.tinyCard.status, "ready", JSON.stringify(result.tinyCard));
    assert.equal(result.tinyCard.quality.failure, "unreadable");
    assert.equal(result.vertical.quality.orientation, "portrait");
    assert.ok(result.vertical.size.width > result.vertical.size.height);
    assert.equal(result.ambiguous.corrected, false);
    assert.notEqual(result.ambiguous.status, "ready");
    assert.equal(result.frontGood.quality.frontLegibility, "good");
    assert.notEqual(result.frontDataBlur.status, "ready", JSON.stringify(result.frontDataBlur));
    assert.equal(result.rotated180Ok, true);
    assert.equal(result.rotated90Ok, true);
    assert.equal(result.rotated270Ok, true);
    assert.equal(result.burstBackMrzWins, true);
    assert.equal(result.burstFrontTextWins, true);
    assert.equal(result.backGood.quality.backLegibility, "good");
    assert.notEqual(result.backBlur.quality.backLegibility, "good");
    assert.notEqual(result.backBlur.status, "ready");
    assert.notEqual(result.partialBlur.status, "ready", JSON.stringify(result.partialBlur));
    assert.equal(result.partialBlur.quality.ready, false);
    assert.equal(result.cut.quality.failure, "unreadable", JSON.stringify(result.cut));
    for (const key of ["cut", "glare", "blank", "dark", "blur", "unavailable"]) {
        const row = result[key];
        assert.notEqual(row.status, "ready", JSON.stringify(row));
        assert.equal(row.originalBytes, 0);
        assert.equal(row.corrected, false);
    }
    assert.equal(result.unavailable.status, "unavailable");
    assert.equal(result.unavailable.quality.failure, "unknown");
    assert.equal(result.unavailable.reviewOriginalPreserved, true, JSON.stringify(result.unavailable));
    assert.deepEqual(result.cancelled, { status: "unavailable", image: null, originalImage: null });
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    console.log("Integración local OpenCV: calidad, rectificación, originales, descarte y ausencia de solicitudes externas comprobados.");
} finally {
    if (browser) await browser.close();
    if (server) await new Promise(resolve => server.close(resolve));
    fs.rmSync(temp, { recursive: true, force: true });
}
