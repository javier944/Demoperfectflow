/** Lectura preliminar real de texto ficticio, sin proveedores ni datos personales. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PF_PLAYWRIGHT_MODULE || "playwright");
const { default: app } = await import(process.argv.includes("--build") ? "../build/app.js" : "../src/app.js");
const server = app.listen(0, "127.0.0.1");
let browser;
try {
    await new Promise((resolve, reject) => server.once("listening", resolve).once("error", reject));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const portal = await fetch(origin + "/withdrawal/fixture");
    const csp = portal.headers.get("content-security-policy");
    assert.equal(portal.status, 200);
    assert.ok(csp);
    browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH ||
        "C:/Program Files/Google/Chrome/Application/chrome.exe" });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const external = [], errors = [], sent = [];
    await context.route("**/*", route => {
        if (route.request().url().startsWith(origin + "/")) return route.continue();
        external.push(route.request().url());
        return route.abort();
    });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.name));
    page.on("request", request => { if (request.method() !== "GET") sent.push(request.method()); });
    await page.route(origin + "/ocr-evaluation-fixture", route => route.fulfill({
        status: 200,
        headers: { "Content-Security-Policy": csp, "Content-Type": "text/html" },
        body: "<!DOCTYPE html><html><head><link rel='icon' href='data:,'></head><body></body></html>"
    }));
    await page.goto(origin + "/ocr-evaluation-fixture");
    const result = await page.evaluate(async () => {
        const violations = [];
        document.addEventListener("securitypolicyviolation", event => violations.push(event.violatedDirective));
        const { assessDocumentLegibility } = await import("/shared/DocumentLocalOcr.js");
        const fixture = ({ blur = 0, blank = false, back = false } = {}) => {
            const card = document.createElement("canvas"), canvas = document.createElement("canvas");
            card.width = canvas.width = 1200;
            card.height = canvas.height = 756;
            const ctx = card.getContext("2d");
            ctx.fillStyle = "#eee";
            ctx.fillRect(0, 0, card.width, card.height);
            if (!blank) {
                ctx.fillStyle = "#222";
                ctx.font = "bold 45px sans-serif";
                ctx.fillText("TARJETA FICTICIA", 100, 95);
                ctx.font = "32px sans-serif";
                for (let n = 0; n < (back ? 4 : 12); n++) ctx.fillText("DATOS SINTÉTICOS PARA PRUEBA " + n, 100, 151 + 46 * n);
                if (back) {
                    // Campos ficticios; sólo comprobar lectura de etiquetas completas.
                    ctx.font = "42px monospace";
                    ctx.fillText("CIC: 123456789", 80, 545);
                    ctx.fillText("ID CIUDADANO: 999999999", 80, 620);
                }
            }
            const camera = canvas.getContext("2d");
            camera.fillStyle = "#eee";
            camera.fillRect(0, 0, canvas.width, canvas.height);
            camera.filter = blur ? `blur(${blur}px)` : "none";
            camera.drawImage(card, 0, 0);
            const base64 = canvas.toDataURL("image/jpeg", .94).split(",")[1];
            card.width = card.height = canvas.width = canvas.height = 0;
            return { mimeType: "image/jpeg", base64 };
        };
        const ineFrontFixture = ({ includeVigencia = true, syntheticCurp = "LOPA900115MDFRZN09" } = {}) => {
            const canvas = document.createElement("canvas");
            canvas.width = 1400;
            canvas.height = 882;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = "#eeeeee";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = "#1c1c1c";
            ctx.font = "bold 40px sans-serif";
            ctx.fillText("INSTITUTO NACIONAL ELECTORAL", 120, 90);
            ctx.font = "bold 32px sans-serif";
            ctx.fillText("CREDENCIAL PARA VOTAR", 120, 145);
            ctx.font = "30px sans-serif";
            ctx.fillText("NOMBRE", 380, 225);
            ctx.fillText("LOPEZ PEREZ ANA MARIA", 380, 275);
            ctx.fillText("DOMICILIO CALLE EJEMPLO 120", 380, 350);
            ctx.fillText("FECHA DE NACIMIENTO 15/01/1990", 380, 440);
            ctx.font = "32px monospace";
            ctx.fillText("CURP " + syntheticCurp, 380, 525);
            ctx.font = "32px sans-serif";
            if (includeVigencia) ctx.fillText("VIGENCIA 2032", 380, 620);
            else ctx.fillText("SECCION 0123", 380, 620);
            const base64 = canvas.toDataURL("image/jpeg", .94).split(",")[1];
            canvas.width = canvas.height = 0;
            return { mimeType: "image/jpeg", base64 };
        };
        const mrzBackFixture = () => {
            const canvas = document.createElement("canvas");
            canvas.width = 1400;
            canvas.height = 882;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = "#eeeeee";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = "#1a1a1a";
            ctx.font = "bold 40px monospace";
            ctx.fillText("IDMEX1234567897<<1234987654321", 80, 560);
            ctx.fillText("9001158M3012316MEX<01<<12345<5", 80, 640);
            ctx.fillText("LOPEZ<PEREZ<<ANA<MARIA<<<<<<<<", 80, 720);
            const base64 = canvas.toDataURL("image/jpeg", .94).split(",")[1];
            canvas.width = canvas.height = 0;
            return { mimeType: "image/jpeg", base64 };
        };
        const sharp = await assessDocumentLegibility(fixture(), { side: "frontImage" });
        const poor = await assessDocumentLegibility(fixture({ blur: 18 }), { side: "frontImage" });
        const blank = await assessDocumentLegibility(fixture({ blank: true }), { side: "backImage" });
        const genericBack = await assessDocumentLegibility(fixture(), { side: "backImage", width: 1200, height: 756 });
        const labeledBack = await assessDocumentLegibility(fixture({ back: true }), { side: "backImage", width: 1200, height: 756 });
        const fullIneFront = await assessDocumentLegibility(ineFrontFixture({ includeVigencia: true }), { side: "frontImage", width: 1400, height: 882 });
        const missingVigenciaFront = await assessDocumentLegibility(ineFrontFixture({ includeVigencia: false }), { side: "frontImage", width: 1400, height: 882 });
        const mrzBack = await assessDocumentLegibility(mrzBackFixture(), { side: "backImage", width: 1400, height: 882 });
        // Reverso sintético grande e invertido. La orientación se recupera
        // únicamente de sus píxeles, sin reconstruir la línea impresa.
        const reversedCanvas = document.createElement("canvas");
        reversedCanvas.width = 2400;
        reversedCanvas.height = 1514;
        const reversedCtx = reversedCanvas.getContext("2d");
        const backCard = new Image();
        backCard.src = "data:image/jpeg;base64," + mrzBackFixture().base64;
        await backCard.decode();
        reversedCtx.translate(2400, 1514);
        reversedCtx.rotate(Math.PI);
        reversedCtx.drawImage(backCard, 0, 0, 2400, 1514);
        const reversedBack = await assessDocumentLegibility({
            mimeType: "image/jpeg", base64: reversedCanvas.toDataURL("image/jpeg", .94).split(",")[1]
        }, { side: "backImage", width: 2400, height: 1514, timeoutMs: 15000 });
        reversedCanvas.width = reversedCanvas.height = 0;
        // Fotografía sintética vertical de alta resolución, credencial
        // descentrada y sin contorno rectificado. No simula una validación.
        const nativeImage = ineFrontFixture({ includeVigencia: false, syntheticCurp: "LOPA900115MDFRZNC8" });
        const nativeCard = new Image();
        nativeCard.src = "data:image/jpeg;base64," + nativeImage.base64;
        await nativeCard.decode();
        const largePhoto = document.createElement("canvas");
        largePhoto.width = 2804;
        largePhoto.height = 3739;
        const nativeCtx = largePhoto.getContext("2d");
        nativeCtx.fillStyle = "#777";
        nativeCtx.fillRect(0, 0, largePhoto.width, largePhoto.height);
        nativeCtx.drawImage(nativeCard, 150, 1300);
        const nativePhoto = { mimeType: "image/jpeg", base64: largePhoto.toDataURL("image/jpeg", .95).split(",")[1] };
        largePhoto.width = largePhoto.height = 0;
        const largeFront = await assessDocumentLegibility(nativePhoto, { side: "frontImage", timeoutMs: 15000 });
        return { sharp, poor, blank, genericBack, labeledBack, fullIneFront, missingVigenciaFront, mrzBack, reversedBack, largeFront, violations };
    });
    assert.equal(result.sharp.status, "readable", JSON.stringify(result.sharp));
    assert.equal(result.sharp.labelCount, 0);
    assert.equal(result.poor.status, "review", JSON.stringify(result.poor));
    assert.equal(result.blank.status, "review", JSON.stringify(result.blank));
    assert.equal(result.genericBack.status, "review", JSON.stringify(result.genericBack));
    assert.equal(result.labeledBack.status, "readable", JSON.stringify(result.labeledBack));
    assert.equal(result.labeledBack.cicLabels, 1);
    assert.equal(result.labeledBack.idLabels, 1);
    assert.equal(result.fullIneFront.status, "readable", JSON.stringify(result.fullIneFront));
    assert.equal(result.fullIneFront.nombreSignalCount, 1, JSON.stringify(result.fullIneFront));
    assert.equal(result.fullIneFront.curpSignalCount, 1, JSON.stringify(result.fullIneFront));
    assert.equal(result.fullIneFront.nacimientoSignalCount, 1, JSON.stringify(result.fullIneFront));
    assert.equal(result.fullIneFront.vigenciaLabelYearCount, 1, JSON.stringify(result.fullIneFront));
    assert.equal(result.fullIneFront.criticalFrontFieldCount, 4, JSON.stringify(result.fullIneFront));
    assert.equal(result.missingVigenciaFront.vigenciaLabelYearCount, 0, JSON.stringify(result.missingVigenciaFront));
    assert.equal(result.missingVigenciaFront.secondPassUsed, 1, JSON.stringify(result.missingVigenciaFront));
    assert.ok(result.missingVigenciaFront.secondPassScale >= 1 && result.missingVigenciaFront.secondPassScale <= 2);
    assert.equal(result.mrzBack.status, "readable", JSON.stringify(result.mrzBack));
    assert.equal(result.mrzBack.completeLineCount, 1, JSON.stringify(result.mrzBack));
    assert.equal(result.reversedBack.completeLineCount, 1, JSON.stringify(result.reversedBack));
    assert.doesNotMatch(JSON.stringify(result), /TARJETA|FICTICIA|SINTÉTICOS|PRUEBA|123456789|999999999|LOPEZ|LOPA900115|IDMEX|2032/i);
    assert.equal(result.largeFront.vigenciaLabelYearCount, 0, JSON.stringify(result.largeFront));
    assert.equal(result.largeFront.secondPassUsed, 1, JSON.stringify(result.largeFront));
    assert.ok(result.largeFront.secondPassScale >= 1 && result.largeFront.secondPassScale <= 2, JSON.stringify(result.largeFront));
    // El OCR local puede no distinguir un identificador alfanumérico largo.
    // La prueba exige recuperar píxeles nativos y señales reales (nombre,
    // nacimiento), nunca que la incertidumbre se convierta en lectura plena.
    assert.equal(result.largeFront.nombreSignalCount, 1, JSON.stringify(result.largeFront));
    assert.equal(result.largeFront.nacimientoSignalCount, 1, JSON.stringify(result.largeFront));
    assert.ok(result.largeFront.criticalFrontFieldCount >= 2 && result.largeFront.criticalFrontFieldCount < 4,
        JSON.stringify(result.largeFront));
    assert.deepEqual(result.violations, []);
    assert.deepEqual(external, []);
    assert.deepEqual(sent, []);
    assert.deepEqual(errors, []);
    console.log("OCR preliminar local: lectura frontal nítida, borrosa y sin texto; reverso genérico en revisión, campos ficticios rotulados legibles, sin solicitudes externas.");
} finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
}
