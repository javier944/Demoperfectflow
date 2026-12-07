import test from "node:test";
import assert from "node:assert/strict";
import DocumentCapture, { documentPhotoSettings, containedVideoRect, documentQualityChecks } from "../public/shared/DocumentCapture.js";
import { selectDocumentPhoto } from "../public/shared/DocumentBurst.js";
import { fitOriginalWithinBudget, prepareDocumentStepPayload } from "../public/shared/SessionOriginalBudget.js";

test("el visor contain conserva todo el fotograma sin cortar las bandas de la imagen", () => {
    assert.deepEqual(containedVideoRect(1920, 1080, { left: 0, top: 0, width: 400, height: 300 }),
        { left: 0, top: 37.5, width: 400, height: 225 });
    assert.deepEqual(containedVideoRect(1080, 1920, { left: 20, top: 30, width: 400, height: 300 }),
        { left: 135.625, top: 30, width: 168.75, height: 300 });
    assert.equal(containedVideoRect(0, 1080, {}), null);
    assert.equal(containedVideoRect(1920, 1080, { width: 400, height: 300 }), null);
});

test("la revisión de calidad muestra sólo señales observadas y distingue las no comprobadas", () => {
    const good = documentQualityChecks({
        resolution: "good", imageWidth: 1440, imageHeight: 907,
        light: "good", glare: "good", focus: "good", fineLegibility: "good",
        frontLegibility: "good", localLegibility: "readable", vigenciaLabelYearCount: 1,
        rawText: "DATOS FICTICIOS PRIVADOS"
    }, "frontImage");
    assert.deepEqual(good.map(item => item.state), ["good", "good", "good", "good", "good"]);
    assert.equal(good[0].detail, "1440 × 907 px");
    assert.doesNotMatch(JSON.stringify(good), /DATOS FICTICIOS PRIVADOS/);
    const bad = documentQualityChecks({
        resolution: "check", light: "dark", focus: "check", localLegibility: "review"
    }, "backImage");
    assert.deepEqual(bad.map(item => item.state), ["warning", "warning", "warning", "warning"]);
    assert.equal(bad[1].detail, "Falta iluminación");
    assert.deepEqual(documentQualityChecks({}, "frontImage").map(item => item.state),
        ["unknown", "unknown", "unknown", "unknown", "unknown"]);
    assert.equal(documentQualityChecks({ focus: "good", backLegibility: "check" }, "backImage")[2].state, "warning");
    assert.equal(documentQualityChecks({ localLegibility: "unavailable" }, "frontImage")[3].state, "unknown");
});

function cameraFixture(options = {}) {
    let stopped = 0;
    const previews = [];
    const accepted = [];
    const originals = [];
    const bursts = [];
    const ocrChecks = [];
    const track = { stop() { stopped++; } };
    const stage = { left: 0, top: 0, width: 400, height: 300 };
    const makeCanvas = () => {
        const canvas = { width: 0, height: 0, getContext: () => ({
            drawImage(source, ...coordinates) {
                if (Number.isFinite(source.currentTime)) { canvas.frameTime = source.currentTime; canvas.drawCoordinates = coordinates; }
            },
            getImageData: (x,y,w,h) => {
                return {data:new Uint8ClampedArray(w*h*4),width:w,height:h};
            }
        }),
        toDataURL: () => "data:image/jpeg;base64,/9j/2Q==" };
        return canvas;
    };
    const flow = new DocumentCapture({
        sides: [{ key: "frontImage", label: "Frente del INE" }],
        createCanvas: makeCanvas,
        createImageCapture: () => null,
        preparePhoto: async () => ({ status: "ready", image: { mimeType: "image/jpeg", base64: "/9j/2Q==" }, corrected: true }),
        assessLegibility: async (image, { side }) => { ocrChecks.push({ image, side }); return { status: "readable" }; },
        selectPhoto: async (candidates, settings) => {
            bursts.push(candidates.map(candidate => ({ ...candidate, frameTime: candidate.source.frameTime,
                dimensions: [candidate.source.width, candidate.source.height], drawCoordinates: candidate.source.drawCoordinates })));
            return selectDocumentPhoto(candidates, settings);
        },
        onChange: (images, raw) => { accepted.push(images); originals.push(raw); },
        ...options
    });
    flow.root = { dataset: {} };
    flow.setPhase("camera");
    flow.video = { readyState: 4, videoWidth: 1920, videoHeight: 1080, currentTime: 0,
        getBoundingClientRect: () => stage, pause() {}, srcObject: {},
        requestVideoFrameCallback(callback) {
            return setTimeout(() => {
                this.currentTime += .167;
                callback(0, { mediaTime: this.currentTime });
            }, 5);
        },
        cancelVideoFrameCallback: clearTimeout
    };
    flow.captureButton = { disabled: false };
    flow.message = { dataset: {}, textContent: "" };
    flow.stream = { getTracks: () => [track], getVideoTracks: () => [track] };
    flow.showProcessing = () => { flow.setPhase("processing"); };
    flow.showPreparation = () => { flow.discardCapture(); flow.releaseCamera(); flow.clearPreview(); flow.setPhase("preparation"); };
    flow.showPreview = (image, meta) => {
        previews.push({image,meta});
        flow.setPhase("preview");
        flow.preview = image;
        flow.previewOriginal = meta.originalImage || null;
    };
    flow.showSummary = () => flow.setPhase("complete");
    const refresh = () => flow.refreshCameraStatus();
    return { flow, refresh, previews, accepted, originals, track, bursts, ocrChecks, stopped: () => stopped };
}

test("la cámara permite disparar sin encuadrar y nunca toma ni acepta una foto sola", async () => {
    const fixture = cameraFixture();
    fixture.refresh();
    fixture.refresh();
    assert.equal(fixture.previews.length, 0);
    assert.equal(fixture.flow.phase, "camera");
    assert.equal(fixture.flow.captureButton.disabled, false);
    assert.match(fixture.flow.message.textContent, /INE completo/);
    assert.equal(fixture.flow.frame, undefined);
    await fixture.flow.capture();
    assert.equal(fixture.previews.length, 1);
    assert.equal(fixture.flow.phase, "preview");
    assert.equal(fixture.stopped(), 1);
    assert.deepEqual(fixture.ocrChecks, [{ image: fixture.previews[0].image, side: "frontImage" }]);
    assert.equal(fixture.accepted.length, 0);
    fixture.refresh();
    assert.equal(fixture.previews.length, 1);
    fixture.flow.accept();
    assert.equal(fixture.accepted.length, 1);
    assert.equal(fixture.flow.phase, "complete");
    fixture.flow.accept();
    assert.equal(fixture.accepted.length, 1);
});

test("el disparador sólo espera a que exista un fotograma; sin geometría de marco", async () => {
    const fixture = cameraFixture();
    fixture.flow.video.readyState = 1;
    fixture.refresh();
    assert.equal(fixture.flow.captureButton.disabled, true);
    await fixture.flow.capture();
    assert.equal(fixture.previews.length, 0);
    fixture.flow.video.readyState = 4;
    fixture.flow.video.videoWidth = 0;
    fixture.refresh();
    assert.equal(fixture.flow.captureButton.disabled, true);
    fixture.flow.video.videoWidth = 1920;
    fixture.refresh();
    assert.equal(fixture.flow.captureButton.disabled, false);
    await fixture.flow.capture();
    assert.equal(fixture.previews.length, 1);
    assert.equal(fixture.accepted.length, 0);
});

test("enfoque, exposición y balance adaptativos preservan resolución y luz; toque sólo con capacidad real", async () => {
    const { flow, track } = cameraFixture();
    flow.viewport = {};
    let constraints = { width: { ideal: 3840 }, height: { ideal: 2160 }, facingMode: { ideal: "environment" },
        advanced: [{ focusMode: "manual", torch: true }] };
    let calls = 0;
    track.getCapabilities = () => ({ focusMode: ["continuous", "single-shot"], exposureMode: ["continuous"],
        whiteBalanceMode: ["continuous"], zoom: { min: 1, max: 5 } });
    track.getSettings = () => ({ pointsOfInterest: [] });
    track.getConstraints = () => structuredClone(constraints);
    track.applyConstraints = async value => { calls++; constraints = value; };
    flow.configureFocus(flow.stream);
    await flow.cameraControlQueue;
    assert.equal(calls, 1);
    assert.deepEqual(constraints.width, { ideal: 3840 });
    assert.deepEqual(constraints.height, { ideal: 2160 });
    assert.deepEqual(constraints.advanced, [{ torch: true }, { focusMode: "continuous" },
        { exposureMode: "continuous" }, { whiteBalanceMode: "continuous" }]);
    assert.equal(flow.tapFocus, true);
    flow.viewport.onclick({ clientX: 100, clientY: 150 });
    await flow.cameraControlQueue;
    assert.equal(calls, 2);
    assert.deepEqual(constraints.advanced.at(-1), { pointsOfInterest: [{ x: .25, y: .5 }] });
    flow.viewport.onclick({ clientX: 100, clientY: 10 });
    await flow.cameraControlQueue;
    assert.equal(calls, 2); // toque en la banda, fuera del video real
    assert.equal(JSON.stringify(constraints).includes('"zoom"'), false);
    const unsupported = cameraFixture();
    unsupported.flow.viewport = {};
    unsupported.flow.configureFocus(unsupported.flow.stream);
    assert.equal(unsupported.flow.tapFocus, false);
    assert.equal(unsupported.flow.viewport.onclick, undefined);
    flow.releaseCamera();
    assert.equal(flow.viewport.onclick, null);
    assert.equal(flow.tapFocus, false);
});

test("OCR incierto o no disponible deja revisión explícita sin modificar foto, original ni datos", async () => {
    const image = { mimeType: "image/jpeg", base64: "/9j/2Q==" };
    const originalImage = { mimeType: "image/jpeg", base64: "b3JpZ2luYWw=" };
    for (const status of ["review", "unavailable"]) {
        const checks = [];
        const fixture = cameraFixture({
            preparePhoto: async () => ({ status: "ready", image, originalImage, quality: { failure: null } }),
            assessLegibility: async (value, settings) => {
                checks.push({ value, side: settings.side, active: settings.isCurrent(), stopped: fixture.stopped(),
                    alternatives: fixture.flow.captureResources.candidates.length });
                return { status, reason: "no_text", rawText: "No debe aparecer en ningún resultado" };
            }
        });
        await fixture.flow.capture();
        const { meta } = fixture.previews[0];
        assert.deepEqual(checks.map(check => check.alternatives), [2, 1, 0]);
        assert.ok(checks.every(check => check.value === image && check.side === "frontImage" && check.active && check.stopped === 1));
        assert.equal(meta.status, "review");
        assert.equal(meta.image, image);
        assert.equal(meta.originalImage, originalImage);
        assert.equal(meta.quality.failure, null);
        assert.equal("rawText" in meta, false);
        assert.match(meta.message, /datos|lectura/);
        assert.equal(fixture.accepted.length, 0);
    }
});

test("OCR nunca intenta rescatar una foto ilegible ni convierte una revisión óptica en lista", async () => {
    const image = { mimeType: "image/jpeg", base64: "/9j/2Q==" };
    const failed = { status: "review", image, quality: { failure: "unreadable" }, message: "Repite la fotografía." };
    let skipped = 0;
    const unreadable = cameraFixture({
        preparePhoto: async () => failed,
        assessLegibility: async () => { skipped++; return { status: "readable" }; }
    });
    await unreadable.flow.capture();
    assert.equal(skipped, 0);
    assert.equal(unreadable.previews[0].meta, failed);
    const opticalReview = { status: "review", image, quality: { failure: "unknown" }, message: "Revisa el encuadre." };
    const uncertain = cameraFixture({
        preparePhoto: async () => opticalReview,
        assessLegibility: async () => ({ status: "readable" })
    });
    await uncertain.flow.capture();
    assert.equal(uncertain.previews[0].meta.status, "review");
    assert.equal(uncertain.previews[0].meta.quality.failure, "unknown");
    assert.equal(uncertain.previews[0].meta.image, opticalReview.image);
    assert.equal(uncertain.previews[0].meta.message, opticalReview.message);
});

test("cancelar OCR local aborta su señal y descarta el resultado que llega tarde", async () => {
    let entered, finish;
    const started = new Promise(resolve => { entered = resolve; });
    const fixture = cameraFixture({
        assessLegibility: (_image, { isCurrent, signal }) => new Promise(resolve => {
            entered({ signal, isCurrent });
            finish = resolve;
        })
    });
    const pending = fixture.flow.capture();
    const { signal, isCurrent } = await started;
    assert.equal(isCurrent(), true);
    assert.equal(fixture.stopped(), 1);
    const resources = fixture.flow.captureResources;
    assert.equal(resources.candidates.length, 2);
    fixture.flow.showPreparation();
    assert.equal(resources.candidates.length, 0);
    assert.equal(signal.aborted, true);
    assert.equal(isCurrent(), false);
    finish({ status: "readable" });
    await pending;
    assert.equal(fixture.previews.length, 0);
    assert.equal(fixture.accepted.length, 0);
    assert.equal(fixture.flow.phase, "preparation");
});

test("si no está disponible el escáner la revisión no aprueba ni envía una foto", async () => {
    const fixture = cameraFixture({ preparePhoto: async () => ({ status: "unavailable",
        image: { mimeType: "image/jpeg", base64: "/9j/2Q==" }, quality: { failure: "unknown" } }) });
    fixture.refresh();
    assert.equal(fixture.flow.captureButton.disabled, false);
    await fixture.flow.capture();
    assert.equal(fixture.previews.length, 1);
    assert.equal(fixture.previews[0].meta.status, "unavailable");
    assert.equal(fixture.accepted.length, 0);
});

test("selecciona alta resolución soportada, acotada y conserva las proporciones del sensor", () => {
    const settings = documentPhotoSettings({
        imageWidth: { min: 640, max: 8000, step: 2 },
        imageHeight: { min: 480, max: 6000, step: 2 },
        fillLightMode: ["auto", "off", "flash"]
    });
    assert.deepEqual(settings, { imageWidth: 4096, imageHeight: 3072, fillLightMode: "off" });
    assert.deepEqual(documentPhotoSettings({ fillLightMode: ["auto"] }), {});
    assert.deepEqual(documentPhotoSettings({ imageWidth: { min: 5000, max: 8000 }, imageHeight: { min: 5000, max: 6000 } }), {});
});

test("la ráfaga nativa elige la foto legible y conserva sólo su original, sin recortar por la guía", async () => {
    const original = { mimeType: "image/jpeg", base64: "b3JpZ2luYWw=" };
    const optimized = { mimeType: "image/jpeg", base64: "b3B0aW1pemFkYQ==" };
    const blobs = [{ type: "image/jpeg", size: 4000 }, { type: "image/jpeg", size: 6000 }];
    let closed = 0, took = 0, prepared = 0;
    const stills = blobs.map(() => ({ width: 3600, height: 2700, close(){ closed++; } }));
    const fixture = cameraFixture({
        createImageCapture: () => ({
            getPhotoCapabilities: async () => ({ imageWidth: { min: 400, max: 3600 }, imageHeight: { min: 300, max: 2700 } }),
            takePhoto: async settings => { assert.equal(settings.imageWidth, 3600); return blobs[took++]; }
        }),
        decodePhoto: async value => stills[blobs.indexOf(value)],
        preparePhoto: async (source, options) => {
            prepared++;
            const index = stills.indexOf(source);
            assert.ok(index >= 0);
            assert.equal(options.originalBlob, blobs[index]);
            assert.equal(options.sourceType, "still");
            assert.equal(options.guide, undefined);
            assert.equal(options.isCurrent(), true);
            if (index === 0) return { status: "review", image: optimized, quality: { failure: "unreadable" } };
            return { status: "ready", image: optimized, originalImage: original, corrected: true };
        }
    });
    await fixture.flow.capture();
    assert.equal(took, 2);
    assert.ok(prepared >= 1 && prepared <= 2);
    assert.equal(closed, 2);
    assert.equal(fixture.bursts[0].length, 3);
    assert.equal(fixture.stopped(), 1);
    assert.equal(fixture.accepted.length, 0);
    assert.equal(fixture.originals.length, 0);
    fixture.flow.accept();
    assert.deepEqual(fixture.accepted, [{ frontImage: optimized }]);
    assert.deepEqual(fixture.originals, [{ frontImage: original }]);
});

test("el fallo de ImageCapture utiliza tres fotogramas distintos sin enviar capturas", async () => {
    let took = 0, processed = 0;
    const fixture = cameraFixture({
        createImageCapture: () => ({ takePhoto: async () => { took++; throw new Error("not supported"); } }),
        preparePhoto: async (source, options) => {
            processed++;
            assert.ok(source.width >= 1000 && source.height >= 1000);
            assert.equal(options.sourceType, "video");
            assert.equal(options.originalBlob, null);
            assert.equal(options.guide, undefined);
            return { status: "ready", image: { mimeType: "image/jpeg", base64: "/9j/2Q==" } };
        }
    });
    await fixture.flow.capture();
    assert.equal(took, 1);
    assert.equal(processed, 1);
    assert.equal(fixture.previews.length, 1);
    assert.equal(fixture.stopped(), 1);
    const burst = fixture.bursts[0];
    assert.equal(burst.length, 3);
    assert.equal(new Set(burst.map(candidate => candidate.frameTime)).size, 3);
    assert.ok(burst.every(candidate => candidate.source.width === 0));
    assert.equal(fixture.accepted.length, 0);
});

test("cancelar el escáner ignora resultados tardíos, no acepta nada y libera la cámara", async () => {
    let finish, current;
    let started;
    const startedScan = new Promise(resolve => { started = resolve; });
    const fixture = cameraFixture({
        preparePhoto: (source, options) => {
            current = options.isCurrent;
            started();
            return new Promise(resolve => { finish = resolve; });
        }
    });
    const pending = fixture.flow.capture();
    assert.equal(fixture.flow.phase, "processing");
    await startedScan;
    assert.equal(fixture.stopped(), 1);
    fixture.flow.showPreparation();
    assert.equal(current(), false);
    finish({ status: "ready", image: { mimeType: "image/jpeg", base64: "/9j/2Q==" } });
    await pending;
    assert.equal(fixture.previews.length, 0);
    assert.equal(fixture.accepted.length, 0);
    assert.equal(fixture.flow.phase, "preparation");
});

test("la cámara nativa lenta termina con vídeo y nunca superpone solicitudes ni decodifica una foto tardía", async () => {
    let took = 0, decoded = 0, late;
    const fixture = cameraFixture({
        burstBudgetMs: 40,
        createImageCapture: () => ({ takePhoto: () => {
            took++;
            return new Promise(resolve => { late = resolve; });
        } }),
        decodePhoto: async () => { decoded++; }
    });
    await fixture.flow.capture();
    assert.equal(took, 1);
    assert.equal(decoded, 0);
    assert.equal(fixture.stopped(), 1);
    assert.equal(fixture.previews.length, 1);
    assert.ok(fixture.bursts[0].every(candidate => candidate.sourceType === "video"));
    late({ type: "image/jpeg", size: 1000 });
    await new Promise(setImmediate);
    assert.equal(decoded, 0);
    assert.equal(fixture.previews.length, 1);
    assert.equal(fixture.accepted.length, 0);
});

test("cancelar durante la decodificación nativa cierra incluso la imagen que llega tarde", async () => {
    let closeCount = 0, startDecode, finishDecode, took = 0;
    const decoding = new Promise(resolve => { startDecode = resolve; });
    const fixture = cameraFixture({
        createImageCapture: () => ({ takePhoto: async () => { took++; return { type: "image/jpeg", size: 1000 }; } }),
        decodePhoto: () => {
            startDecode();
            return new Promise(resolve => { finishDecode = resolve; });
        }
    });
    const pending = fixture.flow.capture();
    await decoding;
    fixture.flow.showPreparation();
    await pending;
    finishDecode({ width: 3000, height: 2000, close() { closeCount++; } });
    await new Promise(setImmediate);
    assert.equal(took, 1);
    assert.equal(closeCount, 1);
    assert.equal(fixture.stopped(), 1);
    assert.equal(fixture.previews.length, 0);
    assert.equal(fixture.accepted.length, 0);
});

test("no se acepta una imagen ilegible ni una revisión visual sin su confirmación explícita", () => {
    const fixture = cameraFixture();
    fixture.flow.setPhase("preview");
    fixture.flow.preview = { mimeType: "image/jpeg", base64: "/9j/2Q==" };
    fixture.flow.previewRestricted = true;
    fixture.flow.accept();
    assert.equal(fixture.accepted.length, 0);
    fixture.flow.previewRestricted = false;
    fixture.flow.manualConfirmation = { checked: false };
    fixture.flow.accept();
    assert.equal(fixture.accepted.length, 0);
    fixture.flow.manualConfirmation.checked = true;
    fixture.flow.accept();
    assert.equal(fixture.accepted.length, 1);
});

test("fotogramas alternativos conservan sensor completo sin guía ni recorte visual", async () => {
    const fixture = cameraFixture();
    await fixture.flow.capture();
    for (const candidate of fixture.bursts[0]) {
        assert.deepEqual(candidate.dimensions, [1920, 1080]);
        assert.deepEqual(candidate.drawCoordinates, [0, 0, 1920, 1080, 0, 0, 1920, 1080]);
        assert.equal(candidate.guide, undefined);
    }
});

test("reverso: elegir otra captura según OCR preserva su original, libera la anterior y pide repetir si ilegible", async () => {
    let prepared = 0, checked = 0;
    const choices = [], reviews = [];
    const fixture = cameraFixture({
        sides: [{ key: "backImage", label: "Reverso" }],
        preparePhoto: async (source, options) => {
            choices.push({ source, side: options.side });
            const n = ++prepared;
            return { status: "ready", image: { base64: "photo-" + n }, originalImage: { base64: "original-" + n }, quality: { failure: null } };
        },
        assessLegibility: async (image, settings) => {
            reviews.push({ image, side: settings.side, released: choices.at(-1).source.width === 0, camera: fixture.stopped() });
            return ++checked === 1 ? { status: "review", reason: "back_low_legibility" } : { status: "readable" };
        }
    });
    await fixture.flow.capture();
    assert.equal(prepared, 2); assert.equal(checked, 2);
    assert.ok(choices.every(choice => choice.side === "backImage"));
    assert.ok(reviews.every(review => review.side === "backImage" && review.released && review.camera === 1));
    assert.equal(fixture.previews[0].meta.status, "ready");
    assert.equal(fixture.previews[0].meta.originalImage.base64, "original-2");
    assert.equal(fixture.accepted.length, 0);
    const poor = cameraFixture({ sides: [{ key: "backImage", label: "Reverso" }],
        assessLegibility: async () => ({ status: "review", reason: "back_low_legibility" }) });
    await poor.flow.capture();
    assert.equal(poor.previews[0].meta.status, "review");
    assert.equal(poor.previews[0].meta.quality.failure, "unreadable");
    assert.match(poor.previews[0].meta.message, /Repite la fotograf/);
    assert.equal(poor.accepted.length, 0);
});

test("orientación invertida 180° se corrige automáticamente en segundo plano sin alterar los bytes del original", async () => {
    const upright = { mimeType: "image/jpeg", base64: "dXByaWdodA==" };
    const rotated180 = { mimeType: "image/jpeg", base64: "cm90YXRlZDE4MA==" };
    const untouchedOriginal = { mimeType: "image/jpeg", base64: "b3JpZ2luYWxfaW50YWN0bw==" };
    const seen = [];
    const fixture = cameraFixture({
        preparePhoto: async () => ({
            status: "ready",
            image: upright,
            originalImage: untouchedOriginal,
            corrected: true,
            quality: { failure: null, imageWidth: 1200, imageHeight: 756 }
        }),
        rotatePhoto180: async image => {
            assert.equal(image, upright);
            return { image: rotated180, width: 1200, height: 756 };
        },
        assessLegibility: async image => {
            seen.push(image.base64);
            return image.base64 === rotated180.base64
                ? { status: "readable", legibilityScore: 92 }
                : { status: "review", reason: "no_text", legibilityScore: 5 };
        }
    });
    await fixture.flow.capture();
    assert.deepEqual(seen, [upright.base64, rotated180.base64]);
    assert.equal(fixture.previews[0].meta.status, "ready");
    assert.equal(fixture.previews[0].image, rotated180);
    assert.equal(fixture.previews[0].meta.originalImage, untouchedOriginal);
    assert.equal(fixture.previews[0].meta.quality.rotated180, true);
});

test("fotografía sin rectificar en orientación vertical (90°/270°) reparte presupuesto de tiempo equitativamente y se recupera sin perder el original", async () => {
    const portraitRaw = { mimeType: "image/jpeg", base64: "cG9ydHJhaXRfcmF3" };
    const rotated270 = { mimeType: "image/jpeg", base64: "cm90YXRlZDI3MA==" };
    const anglesTried = [];
    const rotationTimeouts = [];
    const fixture = cameraFixture({
        preparePhoto: async () => ({
            status: "review",
            image: portraitRaw,
            originalImage: null,
            corrected: false,
            quality: { failure: "unknown", focus: "good" }
        }),
        rotatePhoto: async (image, degrees) => {
            assert.equal(image, portraitRaw);
            anglesTried.push(degrees);
            return degrees === 270
                ? { image: rotated270, width: 1200, height: 756 }
                : { image: { mimeType: "image/jpeg", base64: "rot_" + degrees }, width: 1200, height: 756 };
        },
        assessLegibility: async (image, opts) => {
            if (image.base64 !== portraitRaw.base64) rotationTimeouts.push(opts.timeoutMs);
            return image.base64 === rotated270.base64
                ? { status: "readable", legibilityScore: 91 }
                : { status: "review", reason: "no_text", wordCount: 0, legibilityScore: 0 };
        }
    });
    await fixture.flow.capture();
    assert.deepEqual([...new Set(anglesTried)], [90, 270]);
    assert.ok(rotationTimeouts.length >= 2);
    assert.ok(rotationTimeouts.every(ms => ms > 600 && ms <= 10000), "Cada ángulo debe tener presupuesto acotado (<=10000ms) para no dejar sin tiempo a 270°/180°");
    assert.equal(fixture.previews[0].image, rotated270);
    assert.equal(fixture.previews[0].meta.originalImage, portraitRaw);
    assert.equal(fixture.previews[0].meta.quality.rotatedDegrees, 270);
});

test("archivo de reverso compuesto usa calidad del reverso y conserva original", async () => {
    const original = { mimeType: "image/jpeg", base64: "/9j/2Q==" };
    const processed = { mimeType: "image/jpeg", base64: "/9j/2QAA" };
    let closed = 0;
    const fixture = cameraFixture({
        sides: [{ key: "image", qualitySide: "backImage", label: "Reverso del INE" }],
        allowFile: true,
        readImage: async () => original,
        decodePhoto: async () => ({ width: 1000, height: 700, close: () => { closed++; } }),
        preparePhoto: async (_source, options) => {
            assert.equal(options.side, "backImage");
            return { status: "ready", image: processed, quality: { failure: null } };
        }
    });
    fixture.flow.showPreparation();
    await fixture.flow.selectFile({});
    assert.deepEqual(fixture.previews[0].image, processed);
    assert.deepEqual(fixture.previews[0].meta.originalImage, original);
    assert.equal(fixture.ocrChecks[0].side, "backImage");
    assert.equal(closed, 1);
    assert.equal(fixture.accepted.length, 0);
});

test("comparación facial independiente acepta el archivo del rostro sin OCR documental", async () => {
    const original = { mimeType: "image/jpeg", base64: "/9j/2Q==" };
    const fixture = cameraFixture({
        sides: [{ key: "targetImage", document: false, label: "Foto actual de tu rostro" }],
        allowFile: true,
        readImage: async () => original,
        decodePhoto: () => assert.fail("El archivo facial válido no necesita el escáner de documento"),
        preparePhoto: () => assert.fail("No aplicar OCR de INE al rostro")
    });
    fixture.flow.showPreparation();
    await fixture.flow.selectFile({});
    assert.deepEqual(fixture.previews[0].image, original);
    assert.equal(fixture.ocrChecks.length, 0);
    assert.equal(fixture.accepted.length, 0);
});

test("frente con etiquetas INE pero sin vigencia ni CURP confirmados localmente queda en revisión explícita (no aprobada)", async () => {
    const fixture = cameraFixture({
        preparePhoto: async () => ({
            status: "ready",
            image: { mimeType: "image/jpeg", base64: "/9j/2Q==" },
            originalImage: { mimeType: "image/jpeg", base64: "b3JpZ2luYWw=" },
            corrected: true,
            quality: { failure: null, resolution: "good", light: "good", glare: "good", focus: "good", framed: true, imageWidth: 1600, imageHeight: 1008 }
        }),
        assessLegibility: async () => ({
            status: "readable",
            reason: "legible",
            labelCount: 4,
            nombreSignalCount: 1,
            curpSignalCount: 0,
            nacimientoSignalCount: 1,
            vigenciaLabelYearCount: 0,
            criticalFrontFieldCount: 2,
            legibilityScore: 86
        })
    });
    await fixture.flow.capture();
    const { meta } = fixture.previews[0];
    assert.equal(meta.status, "review");
    assert.equal(meta.quality.ready, false);
    assert.equal(meta.quality.failure, "unknown");
    assert.match(meta.message, /CURP/);
    assert.match(meta.message, /año de vigencia \(4 dígitos\)/);
    assert.equal(fixture.accepted.length, 0);

    const checks = documentQualityChecks(meta.quality, "frontImage");
    assert.equal(checks[4].state, "warning");
    assert.match(checks[4].detail, /No confirmado/);
});

test("frente con las cuatro señales críticas locales (nombre, CURP, nacimiento y vigencia) sí queda listo para revisar", async () => {
    const fixture = cameraFixture({
        preparePhoto: async () => ({
            status: "ready",
            image: { mimeType: "image/jpeg", base64: "/9j/2Q==" },
            originalImage: { mimeType: "image/jpeg", base64: "b3JpZ2luYWw=" },
            corrected: true,
            quality: { failure: null, resolution: "good", light: "good", glare: "good", focus: "good", framed: true, imageWidth: 1800, imageHeight: 1134 }
        }),
        assessLegibility: async () => ({
            status: "readable",
            reason: "legible",
            labelCount: 5,
            nombreSignalCount: 1,
            curpSignalCount: 1,
            nacimientoSignalCount: 1,
            vigenciaLabelYearCount: 1,
            criticalFrontFieldCount: 4,
            secondPassUsed: 1,
            secondPassScale: 1.8,
            legibilityScore: 94
        })
    });
    await fixture.flow.capture();
    const { meta } = fixture.previews[0];
    assert.equal(meta.status, "ready");
    assert.equal(meta.quality.criticalFrontFieldCount, 4);
    assert.equal(meta.quality.secondPassUsed, 1);
    assert.equal(fixture.accepted.length, 0);
});

test("bordes cortados y zona MRZ del reverso se reflejan claramente en el checklist del cliente", () => {
    const cutChecks = documentQualityChecks({ resolution: "good", clipped: true, framed: false, light: "good", glare: "good", focus: "good" }, "frontImage");
    assert.equal(cutChecks[0].state, "warning");
    assert.match(cutChecks[0].detail, /cuatro esquinas/);

    const mrzGood = documentQualityChecks({ resolution: "good", imageWidth: 1600, imageHeight: 1008, light: "good", glare: "good", focus: "good", localLegibility: "readable", completeLineCount: 1 }, "backImage");
    assert.equal(mrzGood[3].state, "good");
    assert.match(mrzGood[3].detail, /MRZ/);

    const mrzBad = documentQualityChecks({ resolution: "good", light: "good", glare: "good", focus: "good", localLegibility: "review", localLegibilityReason: "back_low_legibility" }, "backImage");
    assert.equal(mrzBad[3].state, "warning");
    assert.match(mrzBad[3].detail, /MRZ borrosa/);

    // Una sola línea MRZ leída no debe mostrarse como ambas líneas comprobadas ni como estado good.
    const mrzOneLine = documentQualityChecks({ resolution: "good", light: "good", glare: "good", focus: "good", localLegibility: "readable", completeLineCount: 1, mrzSecondLineCount: 0 }, "backImage");
    assert.equal(mrzOneLine[3].state, "warning");
    assert.match(mrzOneLine[3].detail, /1 línea/);
    assert.match(mrzOneLine[3].detail, /línea 1.*2ª|línea 2/i);
    const mrzTwoLines = documentQualityChecks({ resolution: "good", light: "good", glare: "good", focus: "good", localLegibility: "readable", completeLineCount: 1, mrzSecondLineCount: 1 }, "backImage");
    assert.equal(mrzTwoLines[3].state, "good");
    assert.match(mrzTwoLines[3].detail, /2 líneas/);
});

test("QA P1-1: frente con baja legibilidad objetiva (low_legibility) bloquea con failure=unreadable sin checkbox", async () => {
    const fixture = cameraFixture({
        preparePhoto: async () => ({
            status: "ready",
            image: { mimeType: "image/jpeg", base64: "/9j/2Q==" },
            originalImage: { mimeType: "image/jpeg", base64: "b3JpZ2luYWw=" },
            corrected: true,
            quality: { failure: null, resolution: "good", light: "good", glare: "good", focus: "good", framed: true }
        }),
        assessLegibility: async () => ({
            status: "review",
            reason: "low_legibility",
            confidence: 42,
            readableRatio: 25,
            wordCount: 9,
            criticalFrontFieldCount: 0
        })
    });
    await fixture.flow.capture();
    const { meta } = fixture.previews[0];
    assert.equal(meta.status, "review");
    assert.equal(meta.quality.failure, "unreadable");
    assert.equal(meta.quality.ready, false);
    assert.match(meta.message, /Repite la fotograf/);
    assert.equal(fixture.accepted.length, 0);
});

test("QA P1-1: frente de texto genérico con 0 señales críticas y <2 rótulos INE no puede quedar como ready", async () => {
    const fixture = cameraFixture({
        preparePhoto: async () => ({
            status: "ready",
            image: { mimeType: "image/jpeg", base64: "/9j/2Q==" },
            originalImage: { mimeType: "image/jpeg", base64: "b3JpZ2luYWw=" },
            corrected: true,
            quality: { failure: null, resolution: "good", light: "good", glare: "good", focus: "good", framed: true }
        }),
        assessLegibility: async () => ({
            status: "readable",
            reason: "legible",
            labelCount: 0,
            nombreSignalCount: 0,
            curpSignalCount: 0,
            nacimientoSignalCount: 0,
            vigenciaLabelYearCount: 0,
            criticalFrontFieldCount: 0,
            legibilityScore: 95
        })
    });
    await fixture.flow.capture();
    const { meta } = fixture.previews[0];
    assert.equal(meta.status, "review");
    assert.equal(meta.quality.ready, false);
    assert.equal(meta.quality.failure, "unknown");
    assert.match(meta.message, /señales esperadas del frente del INE/i);
    assert.equal(fixture.accepted.length, 0);
});

test("QA P2-4: si la imagen filtrada degrada el OCR local, rescata automáticamente fullImage limpia preservando originalImage", async () => {
    const filteredImg = { mimeType: "image/jpeg", base64: "ZmlsdGVyZWQ=" };
    const cleanFullImg = { mimeType: "image/jpeg", base64: "Y2xlYW5fZnVsbA==" };
    const rawOriginal = { mimeType: "image/jpeg", base64: "cmF3X29yaWdpbmFs" };
    const evaluated = [];
    const fixture = cameraFixture({
        preparePhoto: async () => ({
            status: "ready",
            image: filteredImg,
            fullImage: cleanFullImg,
            originalImage: rawOriginal,
            corrected: true,
            quality: {
                failure: null, resolution: "good", light: "good", glare: "good", focus: "good", framed: true,
                imageWidth: 2000, imageHeight: 1260, fullImageWidth: 1200, fullImageHeight: 756,
                upscaleFactor: 1.67, enhancementApplied: true, enhancementProfile: "classical_ocr"
            }
        }),
        assessLegibility: async image => {
            evaluated.push(image.base64);
            if (image.base64 === filteredImg.base64) {
                return { status: "review", reason: "insufficient_text", labelCount: 2, criticalFrontFieldCount: 1, legibilityScore: 48 };
            }
            return {
                status: "readable", reason: "legible", labelCount: 5,
                nombreSignalCount: 1, curpSignalCount: 1, nacimientoSignalCount: 1, vigenciaLabelYearCount: 1,
                criticalFrontFieldCount: 4, legibilityScore: 95
            };
        }
    });
    await fixture.flow.capture();
    assert.deepEqual(evaluated, [filteredImg.base64, cleanFullImg.base64]);
    assert.equal(fixture.previews[0].image, cleanFullImg);
    assert.equal(fixture.previews[0].meta.originalImage, rawOriginal);
    assert.equal(fixture.previews[0].meta.status, "ready");
    assert.equal(fixture.previews[0].meta.quality.selectedVersion, "full_rectified");
    assert.equal(fixture.previews[0].meta.quality.fallbackToFullRectified, true);
    assert.equal(fixture.previews[0].meta.quality.enhancementApplied, false);
    assert.equal(fixture.previews[0].meta.quality.imageWidth, 1200);
});

test("QA2 P2 MRZ: reverso con sólo línea 1 (mrzSecondLineCount=0) deja revisión explícita sin aprobar y con 0 envíos", async () => {
    const fixture = cameraFixture({
        sides: [{ key: "backImage", label: "Reverso del INE" }],
        preparePhoto: async () => ({
            status: "ready",
            image: { mimeType: "image/jpeg", base64: "/9j/2Q==" },
            originalImage: { mimeType: "image/jpeg", base64: "b3JpZ2luYWw=" },
            corrected: true,
            quality: { failure: null, resolution: "good", light: "good", glare: "good", focus: "good", framed: true, backLegibility: "good" }
        }),
        assessLegibility: async () => ({
            status: "readable", reason: "partial_mrz",
            completeLineCount: 1, mrzSecondLineCount: 0, mrzLinesConfirmedCount: 1,
            cicLabels: 0, idLabels: 0, secondPassUsed: 1, secondPassScale: 1.5, legibilityScore: 84
        })
    });
    await fixture.flow.capture();
    const meta = fixture.previews[0].meta;
    assert.equal(meta.status, "review");
    assert.equal(meta.quality.ready, false);
    assert.equal(meta.quality.failure, "unknown");
    assert.equal(meta.quality.completeLineCount, 1);
    assert.equal(meta.quality.mrzSecondLineCount, 0);
    assert.equal(meta.quality.secondPassUsed, 1);
    assert.match(meta.message, /línea 1.*línea 2/i);
    assert.equal(fixture.accepted.length, 0);
});

test("QA2 P2 Fusión contradictoria y timeout en dispositivo lento dejan revisión inconclusa con reintento gratis y 0 envíos", async () => {
    const conflicting = cameraFixture({
        preparePhoto: async () => ({
            status: "ready",
            image: { mimeType: "image/jpeg", base64: "/9j/2Q==" },
            originalImage: { mimeType: "image/jpeg", base64: "b3JpZ2luYWw=" },
            corrected: true,
            quality: { failure: null, resolution: "good", light: "good", glare: "good", focus: "good", framed: true }
        }),
        assessLegibility: async () => ({
            status: "review", reason: "conflicting_local_passes", conflictingFieldCount: 2,
            nombreSignalCount: 0, curpSignalCount: 0, nacimientoSignalCount: 1, vigenciaLabelYearCount: 1,
            criticalFrontFieldCount: 2, labelCount: 4, secondPassUsed: 1
        })
    });
    await conflicting.flow.capture();
    assert.equal(conflicting.previews[0].meta.status, "review");
    assert.equal(conflicting.previews[0].meta.quality.ready, false);
    assert.notEqual(conflicting.previews[0].meta.quality.failure, "unreadable");
    assert.equal(conflicting.previews[0].meta.quality.conflictingFieldCount, 2);
    assert.match(conflicting.previews[0].meta.message, /inconsistentes/i);
    assert.equal(documentQualityChecks(conflicting.previews[0].meta.quality, "frontImage")[3].state, "warning");
    assert.equal(conflicting.accepted.length, 0);

    // Timeout en dispositivo lento: salida honesta, sin bloqueo definitivo ni POST automático.
    const slow = cameraFixture({
        preparePhoto: async () => ({
            status: "ready",
            image: { mimeType: "image/jpeg", base64: "/9j/2Q==" },
            originalImage: { mimeType: "image/jpeg", base64: "b3JpZ2luYWw=" },
            corrected: true,
            quality: { failure: null, resolution: "good", light: "good", glare: "good", focus: "good", framed: true }
        }),
        assessLegibility: async () => ({ status: "unavailable", reason: "timeout" })
    });
    await slow.flow.capture();
    assert.equal(slow.previews[0].meta.status, "review");
    assert.equal(slow.previews[0].meta.quality.localLegibility, "unavailable");
    assert.equal(slow.previews[0].meta.quality.localLegibilityReason, "timeout");
    assert.notEqual(slow.previews[0].meta.quality.failure, "unreadable");
    assert.match(slow.previews[0].meta.message, /agotó el tiempo.*sin costo/i);
    assert.match(documentQualityChecks(slow.previews[0].meta.quality, "frontImage")[3].detail, /Tiempo local agotado/i);
    assert.equal(slow.accepted.length, 0);
});

test("QA2 P2 Original en sesión compuesta: conserva exacto, comprime acotado cuando es viable y nunca omite silenciosamente", async () => {
    const sides = [
        { key: "sourceImage", label: "INE" },
        { key: "targetImage", label: "Selfie", document: false }
    ];
    // 1. Cabe exacto dentro del presupuesto -> conserva bytes exactos sin recomprimir.
    const exactRes = await prepareDocumentStepPayload({
        sides,
        capturedImages: {
            sourceImage: { mimeType: "image/jpeg", base64: "A".repeat(1000) },
            targetImage: { mimeType: "image/jpeg", base64: "B".repeat(1000) }
        },
        capturedOriginals: {
            sourceImage: { mimeType: "image/jpeg", base64: "C".repeat(2000) }
        },
        maxBase64Chars: 50000
    });
    assert.equal(exactRes.error, null);
    assert.equal(exactRes.originalCompressed, false);
    assert.equal(exactRes.payload.sourceOriginalImage.base64, "C".repeat(2000));

    // 2. Supera presupuesto en crudo pero cabe con compresión JPEG acotada -> conserva original comprimido y libera canvas.
    const canvases = [];
    let closed = 0;
    const compressedRes = await prepareDocumentStepPayload({
        sides,
        capturedImages: {
            sourceImage: { mimeType: "image/jpeg", base64: "A".repeat(10000) },
            targetImage: { mimeType: "image/jpeg", base64: "B".repeat(10000) }
        },
        capturedOriginals: {
            sourceImage: { mimeType: "image/jpeg", base64: "C".repeat(40000) }
        },
        maxBase64Chars: 50000,
        decodeImage: async () => ({ width: 1600, height: 1008, close: () => { closed++; } }),
        createCanvas: () => {
            const c = {
                width: 0, height: 0,
                getContext: () => ({ drawImage: () => {} }),
                toDataURL: (_mime, q) => "data:image/jpeg;base64," + (q > 0.8 ? "D".repeat(35000) : "E".repeat(22000))
            };
            canvases.push(c);
            return c;
        }
    });
    assert.equal(compressedRes.error, null);
    assert.equal(compressedRes.exceeded, false);
    assert.equal(compressedRes.originalCompressed, true);
    assert.equal(compressedRes.payload.sourceOriginalImage.base64, "E".repeat(22000));
    assert.equal(closed, 1);
    assert.equal(canvases[0].width, 0);
    assert.equal(canvases[0].height, 0);

    // 3. Supera presupuesto incluso tras compresión acotada -> NUNCA omite silenciosamente; bloquea con aviso claro.
    const blockedRes = await prepareDocumentStepPayload({
        sides,
        capturedImages: {
            sourceImage: { mimeType: "image/jpeg", base64: "A".repeat(2500000) },
            targetImage: { mimeType: "image/jpeg", base64: "B".repeat(2500000) }
        },
        capturedOriginals: {
            sourceImage: { mimeType: "image/jpeg", base64: "C".repeat(900000) }
        },
        maxBase64Chars: 5500000,
        decodeImage: async () => ({ width: 2400, height: 1513, close: () => {} }),
        createCanvas: () => ({
            width: 0, height: 0,
            getContext: () => ({ drawImage: () => {} }),
            toDataURL: () => "data:image/jpeg;base64," + "F".repeat(600000)
        })
    });
    assert.equal(blockedRes.payload, null);
    assert.equal(blockedRes.exceeded, true);
    assert.match(blockedRes.error, /límite seguro.*evidencia original/i);

    // 4. Compatibilidad: sin original capturado construye payload normal sin error.
    const compat = await prepareDocumentStepPayload({
        sides,
        capturedImages: {
            sourceImage: { mimeType: "image/jpeg", base64: "A".repeat(1000) },
            targetImage: { mimeType: "image/jpeg", base64: "B".repeat(1000) }
        },
        capturedOriginals: {}
    });
    assert.equal(compat.error, null);
    assert.equal(compat.payload.sourceOriginalImage, undefined);

    // 5. fitOriginalWithinBudget rechaza cuando el presupuesto restante es demasiado bajo (<24KB).
    const tinyBudget = await fitOriginalWithinBudget({ mimeType: "image/jpeg", base64: "C".repeat(50000) }, 10000);
    assert.equal(tinyBudget.status, "exceeded");
});

test("la lectura local recibe dimensiones reales de una toma nativa incluso sin recorte confirmado", async () => {
    const image = { mimeType: "image/jpeg", base64: "/9j/2Q==" };
    const calls = [];
    const fixture = cameraFixture({
        preparePhoto: async () => ({ status: "review", corrected: false, image,
            quality: { failure: "unknown", imageWidth: 2804, imageHeight: 3739 } }),
        assessLegibility: async (_image, { width, height }) => {
            calls.push({ width, height });
            return { status: "review", reason: "insufficient_text", wordCount: 25 };
        }
    });
    await fixture.flow.capture();
    assert.ok(calls.length && calls.every(call => call.width === 2804 && call.height === 3739));
    assert.equal(fixture.previews[0].meta.status, "review");
    assert.equal(fixture.accepted.length, 0);
});

test("por defecto DocumentCapture no ejecuta OCR local del navegador ni muestra Calidad de la fotografía en vista previa", () => {
    const flow = new DocumentCapture({ sides: [{ key: "frontImage", label: "Frente del INE" }] });
    assert.equal(flow.assessLegibility, null);
    const makeNode = (tag) => {
        const el = {
            tagName: tag, className: "", textContent: "", dataset: {}, children: [], disabled: false,
            setAttribute(k, v) { this[k] = v; },
            append(...items) { this.children.push(...items); },
            replaceChildren(...items) { this.children = items; },
            querySelectorAll() { return []; }
        };
        return el;
    };
    const prevDocument = globalThis.document;
    globalThis.document = { createElement: makeNode };
    try {
        flow.root = makeNode("section");
        flow.stage = makeNode("div");
        flow.showPreview({ mimeType: "image/jpeg", base64: "/9j/2Q==" }, {
            status: "review",
            quality: { failure: "unreadable", localLegibility: "review" },
            source: "camera"
        });
        const dumped = JSON.stringify(flow.stage);
        assert.equal(dumped.includes("Calidad de la fotografía"), false);
        assert.equal(dumped.includes("Revisión preliminar inconclusa"), false);
        assert.equal(dumped.includes("document-capture__quality"), false);
        assert.equal(dumped.includes("document-capture__manual-check"), false);
        assert.equal(flow.previewRestricted, false);
        assert.equal(flow.canAcceptPreview(), true);
        assert.equal(flow.acceptButton.disabled, false);
    } finally {
        globalThis.document = prevDocument;
    }
});
