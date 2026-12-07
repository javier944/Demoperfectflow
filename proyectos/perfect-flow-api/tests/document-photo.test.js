import test from "node:test";
import assert from "node:assert/strict";
import {
    documentPhotoQuality, documentTextContrast, rotateDocumentImage180,
    orderDocumentCorners, validateDocumentQuad, prepareDocumentPhoto,
    computeSelectiveUpscale, measureDocumentIllumination, shouldEnhanceDocument, chooseRecoveredOutline,
    fuseAntiGlareFrames
} from "../public/shared/DocumentPhoto.js";

const corners = [{ x: 110, y: 110 }, { x: 820, y: 145 }, { x: 860, y: 590 }, { x: 140, y: 550 }];
test("ordena cuatro esquinas para corregir rotación y perspectiva de la fotografía real", () => {
    assert.deepEqual(orderDocumentCorners([corners[2], corners[0], corners[3], corners[1]]), corners);
    const result = validateDocumentQuad(corners, 1000, 700);
    assert.equal(result.framed, true);
    assert.ok(result.smallestWidth > 650 && result.smallestHeight > 400);
    assert.equal(result.normalized[0].x, 0.11);
});

test("no se acepta contorno cortado, pequeño, cóncavo o demasiado inclinado", () => {
    const cut = [{ x: 1, y: 130 }, { x: 790, y: 160 }, { x: 800, y: 590 }, { x: -10, y: 550 }];
    assert.equal(validateDocumentQuad(cut, 1000, 700).framed, false);
    const small = corners.map(point => ({ x: 0.5 * point.x + 240, y: 0.5 * point.y + 150 }));
    const tiny = validateDocumentQuad(small, 1000, 700);
    assert.ok(!tiny || !tiny.framed);
    const concave = corners.map(point => ({ ...point }));
    concave[2] = { x: 400, y: 300 };
    assert.equal(orderDocumentCorners(concave), null);
    assert.equal(orderDocumentCorners([corners[0], corners[1], corners[1], corners[3]]), null);
    const steep = [{ x: 250, y: 15 }, { x: 900, y: 400 }, { x: 650, y: 655 }, { x: 0, y: 270 }];
    assert.equal(validateDocumentQuad(steep, 1000, 700), null);
    const offGuide = validateDocumentQuad(corners, 1000, 700, { left: .2, top: .1, right: .95, bottom: .9 });
    assert.equal(offGuide.framed, true);
    assert.equal(offGuide.guideAligned, false);
});

test("tolera inclinación moderada sin exigir coincidencia exacta con la guía", () => {
    const angle = 29 * Math.PI / 180;
    const tilted = [{ x: -300, y: -189 }, { x: 300, y: -189 }, { x: 300, y: 189 }, { x: -300, y: 189 }]
        .map(point => ({ x: 500 + point.x * Math.cos(angle) - point.y * Math.sin(angle),
            y: 395 + point.x * Math.sin(angle) + point.y * Math.cos(angle) }));
    const result = validateDocumentQuad(tilted, 1000, 800);
    assert.equal(result.framed, true);
    assert.ok(result.smallestWidth >= 599 && result.smallestHeight >= 377);
});

test("una credencial vertical mantiene las esquinas en la foto y mide el lado largo real", () => {
    const vertical = [{ x: 125, y: 90 }, { x: 645, y: 125 }, { x: 675, y: 965 }, { x: 142, y: 930 }];
    const result = validateDocumentQuad([vertical[3], vertical[1], vertical[2], vertical[0]], 800, 1100);
    assert.equal(result.framed, true);
    assert.equal(result.orientation, "portrait");
    assert.ok(result.smallestWidth > 830 && result.smallestHeight > 515);
    assert.deepEqual(result.corners, vertical);
    const cut = [{ x: 125, y: 2 }, { x: 645, y: 25 }, ...vertical.slice(2)];
    assert.equal(validateDocumentQuad(cut, 800, 1100).framed, false);
});

function card({ background = 215, reflection = false, blank = false, dark = false, blur = 0 } = {}) {
    const width = 240, height = 151, frame = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const u = x / width, v = y / height;
        let shade = background;
        if (!blank) {
            const l = Math.floor(v * 13);
            const row = v * 13 % 1;
            if (u > .09 && u < .92 - l % 3 * .07 && row > .2 && row < .44 &&
                Math.floor(u * 39 + l % 3) % 4 !== 0) shade = 65;
            if (u > .07 && u < .28 && v > .22 && v < .73)
                shade = 85 + Math.round(65 * Math.sin((u * 15 + v * 11) * 4) ** 2);
        }
        if (reflection && u >= .3 && u < .67 && v > .25 && v < .75) shade = 255;
        if (dark) shade *= .13;
        const i = (y * width + x) * 4;
        frame[i] = frame[i + 1] = frame[i + 2] = shade;
        frame[i + 3] = 255;
    }
    let data = frame;
    for (let pass = 0; pass < blur; pass++) {
        const next = data.slice();
        for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
            let sum = 0;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++)
                sum += data[((y + dy) * width + x + dx) * 4];
            const i = (y * width + x) * 4;
            next[i] = next[i + 1] = next[i + 2] = sum / 9;
        }
        data = next;
    }
    return { data, width, height };
}

test("comprueba detalle del JPEG y no rechaza fondo blanco legítimo con texto nítido", () => {
    for (const background of [215, 255]) {
        const result = documentPhotoQuality(card({ background }));
        assert.equal(result.ready, true, JSON.stringify(result));
        assert.equal(result.glare, "good");
    }
});

test("reflejo localizado, oscuridad, falta de información y desenfoque no pasan calidad final", () => {
    const reflection = documentPhotoQuality(card({ reflection: true }));
    assert.equal(reflection.glare, "check", JSON.stringify(reflection));
    assert.equal(reflection.ready, false);
    const dark = documentPhotoQuality(card({ dark: true }));
    assert.equal(dark.light, "dark");
    const blank = documentPhotoQuality(card({ blank: true }));
    assert.equal(blank.ready, false);
    const blurry = documentPhotoQuality(card({ blur: 12 }));
    assert.equal(blurry.focus, "check", JSON.stringify(blurry));
    assert.equal(blurry.ready, false);
});

test("una zona extensa y desenfocada no se compensa con la parte nítida", () => {
    const partial = card(), blurred = card({ blur: 6 });
    for (let y = 0; y < partial.height; y++) for (let x = partial.width / 2; x < partial.width; x++) {
        const i = (y * partial.width + x) * 4;
        partial.data.set(blurred.data.subarray(i, i + 4), i);
    }
    const result = documentPhotoQuality(partial);
    assert.ok(result.sharpRegions >= 5, JSON.stringify(result));
    assert.ok(result.suspectRegions >= 6, JSON.stringify(result));
    assert.equal(result.ready, false);
    assert.equal(result.legibility, "check");
});

test("foto pequeña y cancelación fallan cerradas, sin cargar detector ni evidencias", async () => {
    const loadOpenCV = () => { throw Error("No debe cargarse"); };
    const small = await prepareDocumentPhoto({ width: 640, height: 480 }, { loadOpenCV });
    assert.equal(small.status, "review");
    assert.equal(small.quality.failure, "unreadable");
    assert.equal(small.quality.ready, false);
    assert.equal(small.image, null);
    const cancelled = await prepareDocumentPhoto({ width: 1920, height: 1080 }, { loadOpenCV, isCurrent: () => false });
    assert.equal(cancelled.status, "unavailable");
    assert.equal(cancelled.image, null);
    assert.equal(cancelled.originalImage, null);
});

test("contraste de trazos delgados distingue texto nítido frente a bajo contraste o reflejo; rotación 180° valida entradas", async () => {
    const crisp = documentTextContrast(card({ background: 220 }));
    const blank = documentTextContrast(card({ background: 220, blank: true }));
    const glare = documentTextContrast(card({ background: 255, blank: true }));
    assert.ok(crisp.contrast >= 100, JSON.stringify(crisp));
    assert.ok(blank.contrast <= 5, JSON.stringify(blank));
    assert.ok(glare.glareFraction > 0.9, JSON.stringify(glare));
    assert.equal(await rotateDocumentImage180(null), null);
    assert.equal(await rotateDocumentImage180({ mimeType: "text/plain", base64: "YQ==" }), null);
});

test("ampliación selectiva clásica escala hasta 2x sólo en resolución moderada y respeta tope de memoria", () => {
    const low = computeSelectiveUpscale(640, 400);
    assert.equal(low.applied, false);
    assert.equal(low.factor, 1);

    const moderate = computeSelectiveUpscale(800, 504);
    assert.equal(moderate.applied, true);
    assert.equal(moderate.factor, 2);
    assert.equal(moderate.width, 1600);
    assert.equal(moderate.height, 1008);

    const medium = computeSelectiveUpscale(1200, 756);
    assert.equal(medium.applied, true);
    assert.ok(medium.factor > 1 && medium.factor <= 2);
    assert.ok(medium.width <= 2000 && medium.width * medium.height <= 2600000);

    // Alta resolución nativa no se amplía innecesariamente.
    const high = computeSelectiveUpscale(1920, 1210);
    assert.equal(high.applied, false);
    assert.equal(high.factor, 1);
    assert.equal(high.width, 1920);
});

test("medición de iluminación detecta gradiente irregular y contraste bajo sin modificar la imagen", () => {
    const uniform = card({ background: 215 });
    const uniformProfile = measureDocumentIllumination(uniform);
    assert.equal(uniformProfile.unevenLight, false);
    assert.ok(uniformProfile.contrast >= 100);

    // Gradiente de sombra sobre un lado de la credencial.
    const shaded = card({ background: 215 });
    for (let y = 0; y < shaded.height; y++) for (let x = 0; x < shaded.width; x++) {
        const shadeFactor = 0.52 + 0.48 * (x / shaded.width);
        const i = (y * shaded.width + x) * 4;
        shaded.data[i] = Math.round(shaded.data[i] * shadeFactor);
        shaded.data[i + 1] = Math.round(shaded.data[i + 1] * shadeFactor);
        shaded.data[i + 2] = Math.round(shaded.data[i + 2] * shadeFactor);
    }
    const shadedProfile = measureDocumentIllumination(shaded);
    assert.equal(shadedProfile.unevenLight, true);
    assert.ok(shadedProfile.luminanceSpread >= 32);
});

test("shouldEnhanceDocument evita filtros y Mats LAB innecesarios en fotos limpias de alta resolución o muy grandes", () => {
    // Alta resolución limpia y uniforme -> no procesa innecesariamente.
    const cleanHigh = shouldEnhanceDocument({ width: 1800, height: 1134, illumination: { unevenLight: false, lowContrast: false } });
    assert.equal(cleanHigh.needed, false);
    assert.equal(cleanHigh.scalePlan.applied, false);

    // Resolución moderada -> sí aplica ampliación selectiva <= 2x.
    const moderate = shouldEnhanceDocument({ width: 1100, height: 693, illumination: { unevenLight: false, lowContrast: false } });
    assert.equal(moderate.needed, true);
    assert.equal(moderate.scalePlan.applied, true);

    // Alta resolución con sombra dentro del presupuesto de píxeles -> sí corrige iluminación.
    const shadedWithinBudget = shouldEnhanceDocument({ width: 1600, height: 1008, illumination: { unevenLight: true, lowContrast: false } });
    assert.equal(shadedWithinBudget.needed, true);

    // Imagen gigante (> 2.6 MP) -> evita reservar múltiples Mats LAB en móvil.
    const huge = shouldEnhanceDocument({ width: 2400, height: 1513, illumination: { unevenLight: true, lowContrast: true } });
    assert.equal(huge.pixelBudgetOk, false);
    assert.equal(huge.needed, false);
});

test("escalas con contornos medidos anidados conservan el exterior, nunca tarjetas distintas", () => {
    const make = points => ({ ...validateDocumentQuad(points.map(([x, y]) => ({ x: x * 1200, y: y * 900 })), 1200, 900),
        outlineMinimum: .8, outlineMean: .9 });
    const outer = make([[.04,.07],[.96,.07],[.96,.88],[.04,.88]]);
    const inner = make([[.086,.112],[.914,.112],[.914,.838],[.086,.838]]);
    const diagnostic = {};
    assert.equal(chooseRecoveredOutline([inner, outer], diagnostic), outer);
    assert.equal(diagnostic.agreements[0].compatible, true);
    assert.ok(diagnostic.agreements[0].smallerCoverage >= .975);
    // Dos tarjetas diferentes solapadas parcialmente: ni el area ni el centro
    // bastan para decidir, se requieren esquinas exteriores contenidas.
    const first = make([[.04,.14],[.67,.14],[.67,.64],[.04,.64]]);
    const second = make([[.27,.24],[.91,.24],[.91,.75],[.27,.75]]);
    assert.equal(chooseRecoveredOutline([first, second]), null);
    assert.equal(chooseRecoveredOutline([outer, { ...inner, outlineMinimum: .40 }]), null);
});

test("contorno externo claramente medido conserva un rectangulo interior completo, no dos objetos", () => {
    const make = points => ({ ...validateDocumentQuad(points.map(([x, y]) => ({ x: x * 3060, y: y * 2160 })), 3060, 2160),
        outlineMinimum: .90, outlineMean: .975, detector: "line-evidence" });
    const outer = make([[.033,.079],[.942,.020],[.970,.858],[.033,.919]]);
    const inner = make([[.070,.10],[.667,.038],[.667,.633],[.070,.633]]);
    // El ejemplo requiere contencion casi total, no mera superposicion.
    const recovered = chooseRecoveredOutline([inner, outer]);
    assert.ok(recovered, "contorno medido externo debe conservar datos interiores");
    assert.equal(recovered.area, outer.area);
    assert.match(recovered.detector, /outer-contained$/);
    assert.equal(chooseRecoveredOutline([inner, { ...outer, outlineMinimum: .84 }]), null);
    const other = make([[.615,.09],[.94,.09],[.94,.84],[.615,.84]]);
    assert.equal(chooseRecoveredOutline([outer,inner,other]), null);
});

test("fusión multi-foto anti-holograma sustituye únicamente el reflejo sin alterar zonas limpias ni inventar trazos", () => {
    const clean = card({ background: 205 });
    const withGlare = { width: clean.width, height: clean.height, data: new Uint8ClampedArray(clean.data) };
    // Inyectar parche de reflejo especular (holograma brillante) en el cuadrante central de la toma principal.
    for (let y = 30; y < 70; y++) for (let x = 60; x < 120; x++) {
        const i = (y * withGlare.width + x) * 4;
        withGlare.data[i] = 252;
        withGlare.data[i + 1] = 252;
        withGlare.data[i + 2] = 252;
    }
    const fused = fuseAntiGlareFrames(withGlare, clean);
    assert.equal(fused.applied, true);
    assert.ok(fused.pixelsReplaced >= 2000);
    assert.ok(fused.glareFractionAfter < fused.glareFractionBefore);
    // Verificar que los píxeles de la zona con reflejo recuperan los valores reales de la segunda toma.
    const sampleIdx = (50 * clean.width + 90) * 4;
    assert.equal(fused.image.data[sampleIdx], clean.data[sampleIdx]);
    // Dos tomas limpias sin reflejo no activan fusión innecesaria.
    const noOp = fuseAntiGlareFrames(clean, clean);
    assert.equal(noOp.applied, false);
    assert.equal(noOp.pixelsReplaced, 0);
});
