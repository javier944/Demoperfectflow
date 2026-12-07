/** Chromium: cámara sintética de una tarjeta, sin datos personales ni llamadas a proveedores. */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PF_PLAYWRIGHT_MODULE || "playwright");
const root = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
const requests = [];
const html = `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/shared/loading.css"><link rel="stylesheet" href="/shared/documentCapture.css"><link rel="stylesheet" href="/shared/styles.css"><link rel="stylesheet" href="/fixture.css">
<script type="module" src="/fixture.js"></script></head><body><main class="portal"><div id="capture"></div></main></body></html>`;
const css = `:root{--portal-ink:#f6f7fb;--portal-ink-soft:#ced4e5;--portal-muted:#aab5cc;--portal-navy:#141d31;--portal-surface-line:#404956;--portal-accent:#ff92c7;--portal-success:#26cca0}
*{box-sizing:border-box}body{margin:0;background:#151b2b;color:#f7f8fb;font:16px sans-serif}main{padding:8px}`;
const fixture = `
import DocumentCapture from "/shared/DocumentCapture.js";
import { selectDocumentPhoto } from "/shared/DocumentBurst.js";
const tracks = [], intervals = [], changes = [];
let mode = "good", processingMode = "good", ocrMode = "readable", native = null, controller, frameSerial = 0, nativeCalls = 0;
const scans = [], raw = [], batches = [], nativeBlobs = [], ocrChecks = [];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const snapshot = () => ({
    changes: changes.map(item => ({ ...item })),
    tracks: tracks.map(track => track.readyState),
    scans: scans.map(scan => ({ ...scan })),
    batches: batches.map(batch => batch.map(item => ({ ...item }))),
    nativeCalls,
    ocrChecks: ocrChecks.map(item => ({ ...item })),
    raw: raw.map(keys => [...keys]),
    phase: controller.phase,
    phaseOnRoot: controller.root.dataset.phase
});

/** Dibuja una tarjeta completamente ficticia, adaptada al rectángulo visible real de la cámara. */
function paintSyntheticFrame(canvas, sample) {
    frameSerial++;
    const visible = { x: 0, y: 0, width: canvas.width, height: canvas.height };
    const width = 192, height = Math.max(36, Math.round(width * visible.height / visible.width));
    sample.width = width;
    sample.height = height;
    const ctx = sample.getContext("2d", { willReadFrequently: true });
    const image = ctx.createImageData(width, height);
    const cardWidth = width * (mode === "offcenter" ? .45 : .74), cardHeight = cardWidth / (85.6 / 54);
    const centerX = mode === "cropped" ? cardWidth * .33 : mode === "offcenter" ? width * .28 : width / 2;
    const centerY = height / 2;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const u = (x - centerX) / cardWidth + .5, v = (y - centerY) / cardHeight + .5;
        let color = 65 + (x + y) % 5;
        if (mode !== "blank" && u >= 0 && u <= 1 && v >= 0 && v <= 1) {
            color = 214 + Math.round(3 * Math.sin(u * 12 + v * 11));
            if (u > .07 && u < .28 && v > .22 && v < .72) color = 85 + Math.round(65 * Math.sin((u * 15 + v * 11) * 4) ** 2);
            const line = Math.floor(v * 13), letter = Math.floor(u * 39 + line % 3), textRow = v * 13 % 1;
            if (v > .08 && v < .92 && u > .33 && u < .91 - line % 3 * .07 && textRow > .2 && textRow < .44 && letter % 4 !== 0) color = 65;
            if (v > .8 && v < .9 && u > .05 && u < .28 && letter % 3 !== 0) color = 80;
            if (mode === "glare" && u >= .3 && u < .63 && v > .24 && v < .67) color = 255;
        }
        const i = (y * width + x) * 4;
        image.data[i] = image.data[i + 1] = image.data[i + 2] = color;
        image.data[i + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    const output = canvas.getContext("2d");
    output.imageSmoothingEnabled = false;
    output.fillStyle = "#434343";
    output.fillRect(0, 0, canvas.width, canvas.height);
    output.drawImage(sample, visible.x, visible.y, visible.width, visible.height);
    // Marca ficticia fuera de la credencial: permite verificar que la cámara
    // entregó fotogramas distintos en lugar de tres copias congeladas.
    output.fillStyle = "rgb(" + (30 + frameSerial % 20 * 10) + ",70,100)";
    output.fillRect(visible.x, visible.y, 42, 42);
}

async function camera() {
    const canvas = document.createElement("canvas");
    canvas.width = 2560;
    canvas.height = 1920;
    const sample = document.createElement("canvas");
    paintSyntheticFrame(canvas, sample);
    const stream = canvas.captureStream(6);
    const track = stream.getVideoTracks()[0];
    tracks.push(track);
    const timer = setInterval(() => {
        if (track.readyState === "ended") return clearInterval(timer);
        paintSyntheticFrame(canvas, sample);
        track.requestFrame?.();
    }, 180);
    intervals.push(timer);
    return stream;
}

// El escáner real tiene su propia prueba de OpenCV. Aquí aislamos la sesión
// y confirmamos los estados de captura, revisión y consentimiento local.
async function scanPhoto(source, options) {
    const requested = processingMode;
    scans.push({ sourceType: options.sourceType, width: source.width, height: source.height, guide: Boolean(options.guide),
        nativeIndex: nativeBlobs.indexOf(options.originalBlob) + 1 });
    await wait(requested === "slow" ? 1800 : 130);
    if (!options.isCurrent()) return { status: "unavailable" };
    const canvas = document.createElement("canvas");
    canvas.width = Math.min(source.width, 1000);
    canvas.height = Math.round(source.height * canvas.width / source.width);
    canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
    const asImage = q => ({ mimeType: "image/jpeg", base64: canvas.toDataURL("image/jpeg", q).split(",")[1] });
    const image = asImage(.86);
    const originalImage = asImage(.96);
    canvas.width = canvas.height = 0;
    if (requested === "unreadable" || requested === "unavailableBad" || mode === "cropped") {
        return { status: requested === "unavailableBad" ? "unavailable" : "review", image, quality: { failure: "unreadable" }, message: "Repite la captura." };
    }
    if (requested === "unknown") return { status: "unavailable", image, quality: { failure: "unknown" }, message: "Revisa visualmente la imagen." };
    if (requested === "unknownCorrected") return { status: "review", image, originalImage, corrected: true, quality: { failure: "unknown" }, message: "Revisa visualmente los datos." };
    return { status: "ready", image, originalImage, corrected: true, quality: { failure: null, detected: true, framed: true, light: "good", focus: "good", glare: "good", angle: "good", resolution: "good" }, message: "Calidad adecuada." };
}

controller = new DocumentCapture({
    cameraSupported: () => true,
    getCamera: camera,
    allowFile: true,
    preparePhoto: scanPhoto,
    assessLegibility: async (_photo, { side, signal, timeoutMs }) => {
        const requested = ocrMode;
        const check = { side, cameraReleased: tracks.every(track => track.readyState === "ended"), aborted: false, timeoutMs };
        ocrChecks.push(check);
        signal.addEventListener("abort", () => { check.aborted = true; }, { once: true });
        await wait(requested === "slow" ? 1700 : 90);
        if (requested === "alternative") return side === "backImage" && ocrChecks.filter(value => value.side === side).length === 1
            ? { status: "review", reason: "back_low_legibility" } : { status: "readable" };
        if (requested === "missingVigencia") return {
            status: "readable", reason: "legible", labelCount: 4,
            nombreSignalCount: 1, curpSignalCount: 1, nacimientoSignalCount: 1,
            vigenciaLabelYearCount: 0, criticalFrontFieldCount: 3, legibilityScore: 86
        };
        if (requested === "backLowMrz") return {
            status: "review", reason: "back_low_legibility", machineLineCount: 2, backConfidence: 38
        };
        if (requested === "frontLowLegibility") return {
            status: "review", reason: "low_legibility", confidence: 42, readableRatio: 25, wordCount: 9, criticalFrontFieldCount: 0
        };
        if (requested === "frontGenericZero") return {
            status: "readable", reason: "legible", labelCount: 0,
            nombreSignalCount: 0, curpSignalCount: 0, nacimientoSignalCount: 0, vigenciaLabelYearCount: 0,
            criticalFrontFieldCount: 0, legibilityScore: 93
        };
        if (requested === "slowTimeout") return { status: "unavailable", reason: "timeout" };
        if (requested === "backPartialMrz") return {
            status: "readable", reason: "partial_mrz",
            completeLineCount: 1, mrzSecondLineCount: 0, mrzLinesConfirmedCount: 1,
            cicLabels: 0, idLabels: 0, secondPassUsed: 1, secondPassScale: 1.5, legibilityScore: 84
        };
        return { status: requested === "slow" ? "readable" : requested };
    },
    selectPhoto: async (candidates, settings) => {
        batches.push(candidates.map(candidate => ({
            sourceType: candidate.sourceType,
            nativeIndex: nativeBlobs.indexOf(candidate.originalBlob) + 1,
            marker: candidate.sourceType === "video" ? candidate.source.getContext("2d").getImageData(8, 8, 1, 1).data[0] : null
        })));
        return selectDocumentPhoto(candidates, settings);
    },
    createImageCapture: () => native ? {
        getPhotoCapabilities: async () => ({ imageWidth: { min: 400, max: 3000 }, imageHeight: { min: 300, max: 2000 } }),
        takePhoto: async () => {
            const index = ++nativeCalls;
            if (native === "slow") await wait(3500);
            if (native === "failure") throw new Error("Capacidad nativa no disponible");
            const canvas = document.createElement("canvas");
            canvas.width = 3000; canvas.height = 2000;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = "#4b4b4b"; ctx.fillRect(0, 0, 3000, 2000);
            ctx.fillStyle = "#dedede"; ctx.fillRect(180, 180, 2640, 1640);
            if (native === "firstBlur" && index === 1) ctx.filter = "blur(40px)";
            ctx.fillStyle = "#202020";
            ctx.font = "bold 110px sans-serif"; ctx.fillText("DOCUMENTO DE PRUEBA", 290, 380);
            ctx.font = "85px sans-serif";
            for (let row = 0; row < 10; row++) ctx.fillText("DATOS SINTETICOS PARA PRUEBA " + row, 420, 520 + row * 115);
            ctx.fillStyle = "#999";
            for (let row = 0; row < 8; row++) ctx.fillRect(260, 520 + row * 145, 125, 45);
            ctx.filter = "none";
            const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", .95));
            canvas.width = canvas.height = 0;
            nativeBlobs.push(blob);
            return blob;
        }
    } : null,
    onChange: (images, originals) => {
        raw.push(Object.keys(originals));
        changes.push({ keys: Object.keys(images), valid: Object.values(images).every(image => image.mimeType === "image/jpeg" && image.base64.length > 0) });
    }
});
controller.render(document.getElementById("capture"));
window.fixture = {
    setMode: value => { mode = value; },
    setProcessing: value => { processingMode = value; },
    setOcr: value => { ocrMode = value; },
    enableNative: value => { native = value || "good"; },
    snapshot,
    destroy: () => { controller.destroy(); intervals.forEach(clearInterval); }
};
`;
const allowed = new Set(["DocumentCapture.js", "DocumentQuality.js", "DocumentPhoto.js", "DocumentOpenCV.js", "DocumentBurst.js",
    "DocumentLocalOcr.js", "DocumentLocalOcrLoader.js", "documentCapture.css", "styles.css", "loading.css"]);
const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    requests.push(url.pathname);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy", "default-src 'self'; img-src self data:; media-src 'self' blob:; script-src 'self'; style-src 'self'; connect-src 'self'");
    if (url.pathname === "/") {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        return res.end(html);
    }
    if (url.pathname === "/fixture.js" || url.pathname === "/fixture.css") {
        res.setHeader("Content-Type", (url.pathname.endsWith(".js") ? "text/javascript" : "text/css") + "; charset=utf-8");
        return res.end(url.pathname.endsWith(".js") ? fixture : css);
    }
    const file = url.pathname.split("/").at(-1);
    if (url.pathname.startsWith("/shared/") && allowed.has(file)) {
        const target = path.join(root, "public", "shared", file);
        res.setHeader("Content-Type", (file.endsWith(".js") ? "text/javascript" : "text/css") + "; charset=utf-8");
        return fs.createReadStream(target).pipe(res);
    }
    res.statusCode = 404;
    return res.end();
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--disable-background-networking"]
});
const results = [];
async function scenario(name, width, test) {
    const context = await browser.newContext({ viewport: { width, height: 844 }, isMobile: width <= 640, hasTouch: width <= 640 });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
        await page.goto(origin);
        await page.locator(".document-capture").waitFor();
        await test(page);
        assert.deepEqual(errors, []);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
        results.push({ name, width, ok: true });
    } catch (error) {
        const snapshot = await page.evaluate(() => window.fixture?.snapshot()).catch(() => null);
        console.error(name, JSON.stringify(snapshot));
        throw error;
    } finally {
        await page.evaluate(() => window.fixture?.destroy()).catch(() => {});
        await context.close();
    }
}
const openCamera = async (page, mode) => {
    await page.evaluate(mode => window.fixture.setMode(mode), mode);
    await page.getByRole("button", { name: "Abrir cámara" }).click();
    await page.locator('.document-capture[data-phase="camera"]').waitFor();
    const fullscreen = await page.locator(".document-capture").evaluate(element => {
        const rect = element.getBoundingClientRect();
        return Math.abs(rect.left) < 2 && Math.abs(rect.top) < 2 &&
            Math.abs(rect.width - innerWidth) < 2 && Math.abs(rect.height - innerHeight) < 2;
    });
    assert.equal(fullscreen, true, "El encuadre debe ocupar toda la sesión móvil incluso bajo .portal animado");
};
const snapshot = page => page.evaluate(() => window.fixture.snapshot());
const assertNothingAccepted = async page => assert.deepEqual((await snapshot(page)).changes, []);
const assertReleased = async page => assert.ok((await snapshot(page)).tracks.every(state => state === "ended"));


const capture = async page => {
    await page.getByRole("button", { name: "Tomar foto" }).click();
    await page.locator('.document-capture[data-phase="preview"]').waitFor({ timeout: 12000 });
};
const repeat = async page => {
    await page.getByRole("button", { name: "Repetir foto" }).click();
    await page.locator('.document-capture[data-phase="camera"]').waitFor();
};
const assertSimpleCamera = async page => {
    assert.equal(await page.locator(".document-capture__quality-item, .document-capture__auto, .document-capture__frame, .document-capture__corner, .document-capture__placeholder").count(), 0);
    assert.equal(await page.locator(".document-capture__viewport > *").count(), 1);
    assert.equal(await page.locator(".document-capture__video").evaluate(video => getComputedStyle(video).objectFit), "contain");
    const frame = await page.locator(".document-capture__viewport").boundingBox();
    assert.ok(frame && frame.height > frame.width && Math.abs(frame.width / frame.height - .75) < .03,
        "El visor documental debe conservar orientación vertical 3:4.");
    assert.equal(await page.locator(".document-capture__shutter").count(), 1);
    assert.equal(await page.locator(".document-capture__stage .document-capture__message[role=status]").count(), 1);
    assert.equal(await page.getByRole("button", { name: "Tomar foto" }).isEnabled(), true);
};

try {
    await scenario("frente y reverso: ráfaga de fotogramas distintos, una confirmación y dos acciones principales", 390, async page => {
        await openCamera(page, "good");
        await page.waitForTimeout(1500);
        assert.equal((await snapshot(page)).phase, "camera");
        await assertSimpleCamera(page);
        if (process.env.PF_CAPTURE_QA_SCREENSHOT) await page.screenshot({ path: process.env.PF_CAPTURE_QA_SCREENSHOT, animations: "disabled" });
        await capture(page);
        await assertNothingAccepted(page);
        await assertReleased(page);
        assert.deepEqual((await snapshot(page)).ocrChecks.map(check => check.side), ["frontImage"]);
        assert.ok((await snapshot(page)).ocrChecks[0].timeoutMs >= 35000, "La mejor captura conserva tiempo suficiente para iniciar y completar OCR");
        assert.equal(await page.locator(".document-capture__quality-check").count(), 5);
        assert.match(await page.locator(".document-capture__quality-hint").innerText(), /año de vigencia \(4 dígitos\)/);
        assert.match(await page.locator(".document-capture__quality-note").innerText(), /todavía no ha validado la identidad/);
        assert.equal(await page.locator(".document-capture__processing").count(), 0);
        const frames = (await snapshot(page)).batches[0];
        assert.equal(frames.length, 3);
        assert.equal(new Set(frames.map(item => item.marker)).size, 3);
        assert.equal(await page.locator(".document-capture__actions button").count(), 2);
        assert.equal(await page.getByRole("button", { name: "Ajustar encuadre" }).count(), 0);
        // Vista previa documental inicia ampliada automáticamente para inspección, alternable en un toque/Enter.
        const initialExpanded = page.getByRole("button", { name: "Ver foto completa", exact: true });
        assert.equal(await initialExpanded.getAttribute("aria-pressed"), "true");
        await initialExpanded.click();
        const collapsed = page.getByRole("button", { name: "Ampliar foto", exact: true });
        assert.equal(await collapsed.getAttribute("aria-pressed"), "false");
        await collapsed.press("Enter");
        assert.equal(await page.getByRole("button", { name: "Ver foto completa", exact: true }).getAttribute("aria-pressed"), "true");
        await repeat(page);
        await assertNothingAccepted(page);
        await capture(page);
        await page.getByRole("button", { name: "Continuar con esta foto" }).click();
        assert.deepEqual((await snapshot(page)).changes, [{ keys: ["frontImage"], valid: true }]);
        await openCamera(page, "good");
        await capture(page);
        assert.equal((await snapshot(page)).changes.length, 1);
        assert.equal(await page.locator(".document-capture__quality-check").count(), 4);
        assert.match(await page.locator(".document-capture__quality-hint").innerText(), /reverso:.*números pequeños/);
        await page.getByRole("button", { name: "Continuar con esta foto" }).click();
        await page.locator('.document-capture[data-phase="complete"]').waitFor();
        assert.deepEqual((await snapshot(page)).changes, [
            { keys: ["frontImage"], valid: true }, { keys: ["frontImage", "backImage"], valid: true }
        ]);
        const checks = (await snapshot(page)).ocrChecks;
        assert.deepEqual(checks.map(check => check.side), ["frontImage", "frontImage", "backImage"]);
        assert.ok(checks.every(check => check.cameraReleased));
        await assertReleased(page);
    });
    await scenario("INE cortado: se permite tomar foto, pero la revisión no deja continuar", 320, async page => {
        await openCamera(page, "cropped");
        await page.waitForTimeout(1700);
        assert.equal((await snapshot(page)).phase, "camera");
        await assertSimpleCamera(page);
        await assertNothingAccepted(page);
        await capture(page);
        await assertNothingAccepted(page);
        assert.equal(await page.getByRole("button", { name: "Continuar con esta foto" }).isDisabled(), true);
        assert.equal(await page.getByRole("checkbox").count(), 0);
        assert.equal(await page.getByRole("button", { name: "Ajustar encuadre" }).count(), 0);
        assert.deepEqual((await snapshot(page)).ocrChecks, []);
        await assertReleased(page);
        await page.evaluate(() => window.fixture.setMode("blank"));
        await repeat(page);
        await page.getByRole("button", { name: "Cerrar cámara" }).click();
        await assertReleased(page);
        await page.waitForTimeout(1400);
        assert.equal((await snapshot(page)).phase, "preparation");
        await assertNothingAccepted(page);
    });
    await scenario("los reflejos advierten sin frenar el visor ni enviar fotos", 390, async page => {
        await openCamera(page, "glare");
        await page.waitForTimeout(1700);
        const value = await snapshot(page);
        assert.equal(value.phase, "camera");
        await assertSimpleCamera(page);
        await assertNothingAccepted(page);
        await page.evaluate(() => window.fixture.setProcessing("unreadable"));
        await capture(page);
        assert.equal(await page.getByRole("button", { name: "Continuar con esta foto" }).isDisabled(), true);
        await assertReleased(page);
    });
    await scenario("la cámara permanece sin disparar hasta que el usuario pulse el botón", 390, async page => {
        await openCamera(page, "blank");
        await assertSimpleCamera(page);
        await page.evaluate(() => window.fixture.setMode("good"));
        await page.waitForTimeout(1500);
        assert.equal((await snapshot(page)).phase, "camera");
        await assertNothingAccepted(page);
        await capture(page);
        await assertNothingAccepted(page);
        await assertReleased(page);
    });
    await scenario("ráfaga nativa de alta resolución conserva el original de la foto más nítida", 390, async page => {
        await page.evaluate(() => window.fixture.enableNative("firstBlur"));
        await openCamera(page, "good");
        await capture(page);
        await page.getByText("Foto lista para revisar", { exact: true }).waitFor();
        const result = await snapshot(page);
        assert.equal(result.nativeCalls, 2);
        assert.equal(result.batches[0].length, 3);
        assert.deepEqual(result.scans, [{ sourceType: "still", width: 3000, height: 2000, guide: false, nativeIndex: 2 }]);
        await assertNothingAccepted(page);
        await page.getByRole("button", { name: "Continuar con esta foto" }).click();
        assert.deepEqual((await snapshot(page)).raw, [["frontImage"]]);
        await assertReleased(page);
    });
    await scenario("calidad incierta: revisar original y confirmar explícitamente; ilegible requiere repetir", 390, async page => {
        await page.evaluate(() => window.fixture.setProcessing("unknownCorrected"));
        await openCamera(page, "good");
        await capture(page);
        const use = page.getByRole("button", { name: "Continuar con esta foto" });
        assert.equal(await use.isDisabled(), true);
        await page.getByText("Ver fotografía original", { exact: true }).click();
        await page.getByRole("button", { name: "Ampliar foto original" }).click();
        assert.equal(await page.getByRole("button", { name: "Ver foto completa original" }).getAttribute("aria-pressed"), "true");
        await page.getByRole("checkbox").check();
        assert.equal(await use.isEnabled(), true);
        await assertNothingAccepted(page);
        await page.evaluate(() => window.fixture.setProcessing("unavailableBad"));
        await repeat(page);
        await capture(page);
        assert.equal(await use.isDisabled(), true);
        assert.equal(await page.getByRole("checkbox").count(), 0);
        await assertNothingAccepted(page);
    });
    await scenario("OCR incierto o no disponible: confirmar visualmente o repetir, nunca enviar en automático", 390, async page => {
        await page.evaluate(() => window.fixture.setOcr("review"));
        await openCamera(page, "good");
        await capture(page);
        await page.getByText("Algunos datos podrían no leerse bien.", { exact: false }).waitFor();
        const use = page.getByRole("button", { name: "Continuar con esta foto" });
        assert.equal(await use.isDisabled(), true);
        assert.equal(await page.getByRole("button", { name: "Repetir foto" }).isEnabled(), true);
        await page.getByRole("checkbox").check();
        assert.equal(await use.isEnabled(), true);
        await assertNothingAccepted(page);
        await page.evaluate(() => window.fixture.setOcr("unavailable"));
        await repeat(page);
        await capture(page);
        await page.getByText("No pudimos comprobar la lectura automáticamente.", { exact: false }).waitFor();
        assert.equal(await use.isDisabled(), true);
        await page.getByRole("checkbox").check();
        await assertNothingAccepted(page);
        await use.click();
        assert.deepEqual((await snapshot(page)).changes, [{ keys: ["frontImage"], valid: true }]);
    });
    await scenario("captura de documento fuera del centro y sin marco ni ajuste manual", 390, async page => {
        await openCamera(page, "offcenter");
        await assertSimpleCamera(page);
        await capture(page);
        await assertNothingAccepted(page);
        await assertReleased(page);
        assert.equal(await page.getByRole("button", { name: "Ajustar encuadre" }).count(), 0);
        assert.equal(await page.locator(".document-frame-editor").count(), 0);
        assert.equal(await page.getByRole("button", { name: "Continuar con esta foto" }).isEnabled(), true);
        const result = await snapshot(page);
        assert.equal(result.scans[0].width, 2560);
        assert.equal(result.scans[0].height, 1920);
        assert.equal(result.scans[0].guide, false);
        await page.getByRole("button", { name: "Continuar con esta foto" }).click();
        assert.deepEqual((await snapshot(page)).raw, [["frontImage"]]);
    });
    await scenario("cancelar OCR local mantiene un loading y nunca muestra la vista previa tardía", 320, async page => {
        await page.evaluate(() => window.fixture.setOcr("slow"));
        await openCamera(page, "good");
        await page.getByRole("button", { name: "Tomar foto" }).click();
        await page.getByText("Revisando legibilidad de los datos... Puede tardar hasta un minuto en este dispositivo.", { exact: true }).waitFor();
        assert.equal(await page.locator(".document-capture .pf-loading-card").count(), 1);
        assert.equal(await page.locator(".document-capture [aria-busy=true]").count(), 1);
        await assertReleased(page);
        await page.getByRole("button", { name: "Cancelar fotografía" }).click();
        await page.waitForTimeout(1900);
        const state = await snapshot(page);
        assert.equal(state.phase, "preparation");
        assert.equal(state.ocrChecks.length, 1);
        assert.equal(state.ocrChecks[0].side, "frontImage");
        assert.equal(state.ocrChecks[0].cameraReleased, true);
        assert.equal(state.ocrChecks[0].aborted, true);
        await assertNothingAccepted(page);
        assert.equal(await page.getByRole("button", { name: "Continuar con esta foto" }).count(), 0);
    });
    await scenario("cancelar el procesamiento local ignora el resultado tardío y mantiene una sola carga", 390, async page => {
        await page.evaluate(() => window.fixture.setProcessing("slow"));
        await openCamera(page, "good");
        await page.getByRole("button", { name: "Tomar foto" }).click();
        await page.locator('.document-capture[data-phase="processing"]').waitFor({ timeout: 12000 });
        assert.equal(await page.locator(".document-capture .pf-loading-card").count(), 1);
        assert.equal(await page.locator(".document-capture [aria-busy=true]").count(), 1);
        await page.getByRole("button", { name: "Cancelar fotografía" }).click();
        await page.waitForTimeout(2100);
        assert.equal((await snapshot(page)).phase, "preparation");
        await assertNothingAccepted(page);
        await assertReleased(page);
    });
    await scenario("ImageCapture no disponible: ráfaga de vídeo distinta y selección única", 390, async page => {
        await page.evaluate(() => window.fixture.enableNative("failure"));
        await openCamera(page, "good");
        await capture(page);
        const result = await snapshot(page);
        assert.equal(result.nativeCalls, 1);
        assert.equal(result.batches[0].length, 3);
        assert.ok(result.batches[0].every(item => item.sourceType === "video"));
        assert.equal(new Set(result.batches[0].map(item => item.marker)).size, 3);
        assert.equal(result.scans.length, 1);
        await assertReleased(page);
        await assertNothingAccepted(page);
    });
    await scenario("reverso: una alternativa legible de la misma ráfaga se presenta sin aceptar ni enviar", 390, async page => {
        await openCamera(page, "good");
        await capture(page);
        await page.getByRole("button", { name: "Continuar con esta foto" }).click();
        await page.evaluate(() => window.fixture.setOcr("alternative"));
        await openCamera(page, "good");
        await capture(page);
        await page.getByText("Foto lista para revisar", { exact: true }).waitFor();
        const state = await snapshot(page);
        assert.deepEqual(state.changes, [{ keys: ["frontImage"], valid: true }]);
        assert.deepEqual(state.ocrChecks.map(check => check.side), ["frontImage", "backImage", "backImage"]);
        assert.equal(state.scans.length, 3);
        assert.ok(state.scans.every(scan => scan.width === 2560 && scan.height === 1920));
        assert.ok(state.ocrChecks.every(check => check.cameraReleased));
        await page.getByRole("button", { name: "Continuar con esta foto" }).click();
        await page.locator('.document-capture[data-phase="complete"]').waitFor();
        assert.deepEqual((await snapshot(page)).changes.at(-1), { keys: ["frontImage", "backImage"], valid: true });
        await assertReleased(page);
    });
    await scenario("PC: carga de JPG/PNG de ambos lados con preparación y original; formato inválido rechazado", 1280, async page => {
        const file = await page.evaluate(() => {
            const canvas = document.createElement("canvas");
            canvas.width = 1000; canvas.height = 700;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = "#e1e1dc"; ctx.fillRect(0, 0, 1000, 700);
            ctx.fillStyle = "#242424"; ctx.font = "30px sans-serif";
            ctx.fillText("DOCUMENTO SINTETICO DE PRUEBA", 40, 100);
            for (let row = 0; row < 12; row++) ctx.fillText("DATOS DE PRUEBA " + row, 45, 145 + row * 40);
            return { png: canvas.toDataURL("image/png").split(",")[1],
                jpg: canvas.toDataURL("image/jpeg").split(",")[1] };
        });
        await page.locator("input[type=file]").setInputFiles({ name: "invalida.jpg", mimeType: "image/jpeg", buffer: Buffer.from("bad") });
        await page.getByText("El archivo no corresponde a una imagen JPG o PNG.").waitFor();
        assert.deepEqual((await snapshot(page)).scans, []);
        for (const [side, ext, mime] of [["frontImage", "jpg", "image/jpeg"], ["backImage", "png", "image/png"]]) {
            await page.locator("input[type=file]").setInputFiles({ name: "prueba." + ext, mimeType: mime, buffer: Buffer.from(file[ext], "base64") });
            await page.locator('.document-capture[data-phase="preview"]').waitFor({ timeout: 15000 });
            assert.equal((await snapshot(page)).ocrChecks.at(-1).side, side);
            assert.equal(await page.getByRole("button", { name: "Cambiar imagen" }).isVisible(), true);
            await page.getByRole("button", { name: "Continuar con esta foto" }).click();
        }
        const state = await snapshot(page);
        assert.deepEqual(state.changes.at(-1), { keys: ["frontImage", "backImage"], valid: true });
        assert.equal(state.tracks.length, 0, "No abre camara al subir archivos.");
        assert.equal(state.scans.length, 2);
    });
    await scenario("móvil: frente y reverso verticales se amplían realmente sin deformar ni ocultar partes", 390, async page => {
        const encoded = await page.evaluate(() => {
            const canvas = document.createElement("canvas");
            canvas.width = 1200; canvas.height = 1800;
            const context = canvas.getContext("2d");
            context.fillStyle = "#ece8df";
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.fillStyle = "#262626";
            context.font = "42px sans-serif";
            context.fillText("FOTOGRAFÍA SINTÉTICA", 100, 240);
            for (let line = 0; line < 9; line++) context.fillText("DATOS FICTICIOS " + line, 100, 360 + line * 120);
            return canvas.toDataURL("image/jpeg").split(",")[1];
        });
        for (const side of ["frontImage", "backImage"]) {
            await page.locator("input[type=file]").setInputFiles({
                name: "vertical.jpg", mimeType: "image/jpeg", buffer: Buffer.from(encoded, "base64")
            });
            await page.locator('.document-capture[data-phase="preview"]').waitFor({ timeout: 15000 });
            const photo = page.locator('.document-capture__preview-scroll[data-document-side="' + side + '"]');
            await photo.locator("img").evaluate(image => image.decode());
            const geometry = await photo.evaluate(wrapper => {
                const image = wrapper.querySelector("img");
                return {
                    zoom: wrapper.dataset.zoom, width: wrapper.clientWidth, height: wrapper.clientHeight,
                    imgWidth: image.clientWidth, imgHeight: image.clientHeight,
                    naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight,
                    scrollWidth: wrapper.scrollWidth, scrollHeight: wrapper.scrollHeight
                };
            });
            assert.equal(geometry.zoom, "true");
            assert.ok(geometry.imgWidth >= geometry.width * 1.9, "La foto se muestra a 2x del ancho del visor");
            assert.ok(Math.abs(geometry.imgHeight / geometry.imgWidth - geometry.naturalHeight / geometry.naturalWidth) < .02,
                "La fotografía vertical conserva su relación de aspecto");
            assert.ok(geometry.scrollHeight > geometry.height && geometry.scrollWidth > geometry.width, "Se puede recorrer toda la foto ampliada");
            await photo.press("Enter");
            assert.equal(await photo.getAttribute("aria-pressed"), "false");
            await photo.press("Enter");
            assert.equal(await photo.getAttribute("aria-pressed"), "true");
            await page.getByRole("button", { name: "Continuar con esta foto" }).click();
        }
        assert.deepEqual((await snapshot(page)).changes.at(-1), { keys: ["frontImage", "backImage"], valid: true });
    });
    await scenario("cancelar con fotografía nativa pendiente detiene la cámara inmediatamente", 390, async page => {
        await page.evaluate(() => window.fixture.enableNative("slow"));
        await openCamera(page, "good");
        await page.getByRole("button", { name: "Tomar foto" }).click();
        await page.locator('.document-capture[data-phase="processing"]').waitFor();
        await page.waitForFunction(() => window.fixture.snapshot().nativeCalls === 1);
        assert.equal(await page.locator(".document-capture .pf-loading-card").count(), 1);
        await page.getByRole("button", { name: "Cancelar fotografía" }).click();
        await assertReleased(page);
        await page.waitForTimeout(3700);
        const result = await snapshot(page);
        assert.equal(result.phase, "preparation");
        assert.equal(result.nativeCalls, 1);
        assert.deepEqual(result.scans, []);
        await assertNothingAccepted(page);
    });
    await scenario("430px: falta de vigencia en frente y MRZ ilegible en reverso guían sin aprobar ni enviar", 430, async page => {
        await page.evaluate(() => window.fixture.setOcr("missingVigencia"));
        await openCamera(page, "good");
        await capture(page);
        await page.getByText(/No pudimos confirmar localmente:.*año de vigencia \(4 dígitos\)/).waitFor();
        assert.equal(await page.locator(".document-capture__quality-fields").count(), 1);
        const use = page.getByRole("button", { name: "Continuar con esta foto" });
        assert.equal(await use.isDisabled(), true);
        await page.getByRole("checkbox").check();
        assert.equal(await use.isEnabled(), true);
        await assertNothingAccepted(page);
        await use.click();
        // Ahora reverso con MRZ borroso: bloquea continuar sin checkbox y exige repetir únicamente este lado.
        await page.evaluate(() => window.fixture.setOcr("backLowMrz"));
        await openCamera(page, "good");
        await capture(page);
        await page.getByText(/zona MRZ del reverso no se leen bien/i).waitFor();
        assert.equal(await use.isDisabled(), true);
        assert.equal(await page.getByRole("checkbox").count(), 0);
        assert.deepEqual((await snapshot(page)).changes, [{ keys: ["frontImage"], valid: true }]);
        await assertReleased(page);
    });
    await scenario("430px QA P1-1: frente con low_legibility bloquea sin checkbox; texto genérico con 0 campos no es ready", 430, async page => {
        await page.evaluate(() => window.fixture.setOcr("frontLowLegibility"));
        await openCamera(page, "good");
        await capture(page);
        const use = page.getByRole("button", { name: "Continuar con esta foto" });
        assert.equal(await use.isDisabled(), true);
        assert.equal(await page.getByRole("checkbox").count(), 0, "low_legibility objetiva no debe ofrecer checkbox");
        await page.getByText(/no se leen con suficiente claridad/i).waitFor();
        await assertNothingAccepted(page);
        // Texto genérico sin rótulos INE ni campos críticos: inconcluso, nunca ready.
        await page.evaluate(() => window.fixture.setOcr("frontGenericZero"));
        await repeat(page);
        await capture(page);
        assert.equal(await use.isDisabled(), true, "Texto genérico con 0 señales no puede quedar listo automáticamente");
        await page.getByText(/Revisión preliminar inconclusa/i).waitFor();
        await page.getByText(/señales esperadas del frente del INE/i).waitFor();
        await assertNothingAccepted(page);
        await assertReleased(page);
    });
    await scenario("430px QA2: dispositivo lento (timeout honesto + reintento gratis) y MRZ parcial diferencia línea 1 vs línea 2", 430, async page => {
        // 1. Timeout local en dispositivo lento: estado inconcluso honesto, 0 aceptaciones y reintento gratis.
        await page.evaluate(() => window.fixture.setOcr("slowTimeout"));
        await openCamera(page, "good");
        await capture(page);
        const use = page.getByRole("button", { name: "Continuar con esta foto" });
        assert.equal(await use.isDisabled(), true, "Timeout local no debe habilitar aceptación sin revisión explícita");
        await page.getByText(/Revisión local inconclusa/i).waitFor();
        await page.getByText(/agotó el tiempo.*sin costo/i).waitFor();
        await page.getByText(/Tiempo local agotado/i).waitFor();
        await assertNothingAccepted(page);
        // Reintento gratuito sin POST recupera lectura normal y permite aceptar frente.
        await page.evaluate(() => window.fixture.setOcr("readable"));
        await repeat(page);
        await capture(page);
        assert.equal(await use.isEnabled(), true);
        await use.click();
        // 2. Reverso con MRZ parcial (línea 1 completa, línea 2 ausente): NO es ready y diferencia chips línea 1 vs línea 2.
        await page.evaluate(() => window.fixture.setOcr("backPartialMrz"));
        await openCamera(page, "good");
        await capture(page);
        assert.equal(await use.isDisabled(), true, "MRZ parcial (sólo línea 1) no debe declararse listo automáticamente");
        await page.getByText(/Se detectó la línea 1 del MRZ.*línea 2/i).waitFor();
        await page.getByText(/MRZ parcial \(1 línea\)/i).waitFor();
        await page.getByText(/Calidad fotográfica comprobada/).waitFor();
        const line1Chip = page.locator(".document-capture__quality-fields .document-capture__quality-pill", { hasText: "MRZ línea 1 (IDMEX)" });
        const line2Chip = page.locator(".document-capture__quality-fields .document-capture__quality-pill", { hasText: "MRZ línea 2 (datos)" });
        assert.equal(await line1Chip.getAttribute("data-state"), "good");
        assert.equal(await line2Chip.getAttribute("data-state"), "warning");
        assert.deepEqual((await snapshot(page)).changes, [{ keys: ["frontImage"], valid: true }]);
        await assertReleased(page);
    });
    assert.ok(requests.every(request => request === "/" || request === "/favicon.ico" || request.startsWith("/fixture.") || request.startsWith("/shared/")));
    console.log(JSON.stringify({ scenarios: results.length, results }));

} finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
}
