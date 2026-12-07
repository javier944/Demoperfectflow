import test from "node:test";
import assert from "node:assert/strict";
import { analyzeDocumentFrame, updateDocumentStability } from "../public/shared/DocumentQuality.js";

const width = 192, height = 144;
const guide = { left: 0.07, top: 0.13, right: 0.93, bottom: 0.87 };

/** Tarjeta sintética con texto simulado; no son imágenes de personas ni credenciales reales. */
function sample({ card = true, centerX = width / 2, centerY = height / 2, cardWidth = 142,
    cardHeight = 90, angle = 0, lighting = 1, reflection = false, texture = true, blur = 0,
    backgroundNoise = false, perspective = 0 } = {}) {
    let data = new Uint8ClampedArray(width * height * 4);
    const cos = Math.cos(angle * Math.PI / 180), sin = Math.sin(angle * Math.PI / 180);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const rx = x - centerX, ry = y - centerY;
        const v = (-sin * rx + cos * ry) / cardHeight + 0.5;
        const u = (cos * rx + sin * ry) / (cardWidth * (1 + perspective * (v - 0.5))) + 0.5;
        let color = 65 + (backgroundNoise ? ((x * 23 + y * 43 + x * y * 11) % 197) : ((x + y) % 5));
        if (card && u >= 0 && u <= 1 && v >= 0 && v <= 1) {
            color = 214 + Math.round(3 * Math.sin(u * 12 + v * 11));
            if (texture) {
                if (u > 0.07 && u < 0.28 && v > 0.22 && v < 0.72)
                    color = 85 + Math.round(65 * Math.sin((u * 15 + v * 11) * 4) ** 2);
                // Segmentos de letras separados, distribuidos dentro de la tarjeta.
                const l = Math.floor(v * 13), letter = Math.floor(u * 39 + (l % 3));
                const textRow = v * 13 % 1;
                if (v > 0.08 && v < 0.92 && u > 0.33 && u < 0.91 - l % 3 * 0.07 &&
                    textRow > 0.2 && textRow < 0.44 && letter % 4 !== 0) color = 65;
                if (v > 0.8 && v < 0.9 && u > 0.05 && u < 0.28 && letter % 3 !== 0) color = 80;
            }
            if (reflection && u >= 0.3 && u < 0.63 && v > 0.24 && v < 0.67) color = 255;
        }
        const index = (y * width + x) * 4;
        color = Math.round(color * lighting);
        data[index] = data[index + 1] = data[index + 2] = color;
        data[index + 3] = 255;
    }
    for (let pass = 0; pass < blur; pass++) {
        const next = data.slice();
        for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
            let sum = 0;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sum += data[((y + dy) * width + x + dx) * 4];
            const index = (y * width + x) * 4;
            next[index] = next[index + 1] = next[index + 2] = sum / 9;
        }
        data = next;
    }
    return { data, width, height };
}

test("reconoce cuatro bordes de una tarjeta centrada con detalle legible y margen", () => {
    const result = analyzeDocumentFrame(sample(), guide);
    assert.equal(result.detected, true, JSON.stringify(result));
    assert.equal(result.framed, true, JSON.stringify(result));
    assert.equal(result.ready, true, JSON.stringify(result));
    assert.equal(result.corners.length, 4);
    assert.ok(result.corners[0].x < result.corners[1].x && result.corners[0].y < result.corners[3].y);
    assert.ok(Math.abs(result.bounds.left - (width - 142) / 2 / width) < 0.03);
});

test("no admite tarjeta con esquinas fuera de la imagen ni marco visual incumplido", () => {
    const cut = analyzeDocumentFrame(sample({ centerX: 50 }), guide);
    assert.equal(cut.ready, false, JSON.stringify(cut));
    const displaced = analyzeDocumentFrame(sample({ centerX: 120, cardWidth: 110, cardHeight: 70 }), guide);
    assert.equal(displaced.ready, false, JSON.stringify(displaced));
    const small = analyzeDocumentFrame(sample({ cardWidth: 64, cardHeight: 40 }), guide);
    assert.equal(small.ready, false, JSON.stringify(small));
});

test("fondo vacío, ruido y rectángulo sin texto no disparan captura automática", () => {
    for (const options of [{ card: false }, { card: false, backgroundNoise: true }, { texture: false }]) {
        const result = analyzeDocumentFrame(sample(options), guide);
        assert.equal(result.ready, false, JSON.stringify({ options, result }));
    }
});

test("reflejo local amplio, desenfoque, oscuridad y demasiada luz frenan la captura", () => {
    const glare = analyzeDocumentFrame(sample({ reflection: true }), guide);
    assert.equal(glare.ready, false, JSON.stringify(glare));
    assert.equal(glare.glare, "check", JSON.stringify(glare));
    const blurry = analyzeDocumentFrame(sample({ blur: 5 }), guide);
    assert.equal(blurry.ready, false, JSON.stringify(blurry));
    const dark = analyzeDocumentFrame(sample({ lighting: 0.15 }), guide);
    assert.equal(dark.ready, false, JSON.stringify(dark));
    assert.equal(dark.light, "dark", JSON.stringify(dark));
    const bright = analyzeDocumentFrame(sample({ lighting: 2 }), guide);
    assert.equal(bright.ready, false, JSON.stringify(bright));
});

test("rotación leve permite encuadrar, inclinación importante exige reposicionar", () => {
    const slight = analyzeDocumentFrame(sample({ angle: 5, cardWidth: 132, cardHeight: 83 }), guide);
    assert.equal(slight.detected, true, JSON.stringify(slight));
    assert.equal(slight.ready, true, JSON.stringify(slight));
    const rotated = analyzeDocumentFrame(sample({ angle: 15, cardWidth: 124, cardHeight: 78 }), guide);
    assert.equal(rotated.ready, false, JSON.stringify(rotated));
    if (rotated.detected) assert.equal(rotated.angle, "check", JSON.stringify(rotated));
});

test("una sola lectura, desplazamiento, pérdida de calidad o pausa reinician la estabilidad", () => {
    const quality = analyzeDocumentFrame(sample(), guide);
    let state = updateDocumentStability(null, quality, 1000);
    assert.equal(state.ready, false);
    state = updateDocumentStability(state, quality, 1600);
    assert.equal(state.ready, false);
    state = updateDocumentStability(state, quality, 2200);
    assert.equal(state.ready, true);
    const moved = { ...quality, corners: quality.corners.map(point => ({ x: point.x + 0.04, y: point.y })) };
    state = updateDocumentStability(state, moved, 2800);
    assert.equal(state.ready, false);
    assert.equal(state.frames, 1);
    state = updateDocumentStability(state, { ...moved, ready: false }, 3400);
    assert.equal(state.frames, 0);
    state = updateDocumentStability(state, quality, 4000);
    state = updateDocumentStability(state, quality, 8000);
    assert.equal(state.frames, 1);
    assert.equal(state.ready, false);
});

test("entrada no disponible conserva revisión manual, nunca confirma calidad", () => {
    for (const data of [null, {}, { data: new Uint8Array(4), width: 1, height: 1 }]) {
        const result = analyzeDocumentFrame(data);
        assert.equal(result.ready, false);
        assert.equal(result.detected, false);
    }
});
test("perspectiva importante y guías desactualizadas no autorizan autocaptura", () => {
    const perspective = analyzeDocumentFrame(sample({ cardWidth: 122, cardHeight: 77, perspective: 0.4 }), guide);
    assert.equal(perspective.ready, false, JSON.stringify(perspective));
    if (perspective.detected && perspective.framed) assert.equal(perspective.angle, "check");
    const invalid = analyzeDocumentFrame(sample(), { left: 0.8, top: 0.6, right: 0.1, bottom: 0.9 });
    assert.equal(invalid.framed, false, JSON.stringify(invalid));
    assert.equal(invalid.ready, false);
});
