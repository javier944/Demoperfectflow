import test from "node:test";
import assert from "node:assert/strict";
import { assessDocumentLegibility, evaluateDocumentLegibility, prepareZoomedOcrRegion, selectDirectedOcrRegions } from "../public/shared/DocumentLocalOcr.js";
import { documentOcrBudgetMs } from "../public/shared/DocumentLocalOcr.js";

const image = { mimeType: "image/jpeg", base64: "YQ==" };
const word = (text, confidence = 94) => ({ text, confidence });
const rows = (lines, confidence = 94) => ({
    text: lines.map(line => line.join(" ")).join("\n"),
    confidence,
    blocks: [{ paragraphs: [{ lines: lines.map(line => ({ words: line.map(text => word(text, confidence)) })) }] }]
});
const sample = () => rows([
    ["INSTITUTO", "NACIONAL", "ELECTORAL"],
    ["CREDENCIAL", "PARA", "VOTAR"],
    ["NOMBRE", "PERSONA", "FICTICIA"],
    ["DOMICILIO", "CALLE", "EJEMPLO"],
    ["VIGENCIA", "REGISTRO", "SECCIÓN"]
]);
const deferred = () => {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
};
const tick = () => new Promise(resolve => setImmediate(resolve));

test("la evaluación del frente utiliza legibilidad agregada y nunca publica texto ni valores", () => {
    const result = evaluateDocumentLegibility(sample(), "frontImage");
    assert.equal(result.status, "readable");
    assert.equal(result.reason, "legible");
    assert.ok(result.readableLineCount >= 3);
    assert.equal(result.confidence, 94);
    for (const [key, value] of Object.entries(result)) {
        if (!["status", "reason"].includes(key)) assert.equal(typeof value, "number");
    }
    assert.doesNotMatch(JSON.stringify(result), /PERSONA|FICTICIA|DOMICILIO|EJEMPLO/);
});

test("vigencia sólo devuelve una señal orientativa de año legible asociado a su etiqueta", () => {
    assert.equal(evaluateDocumentLegibility(rows([["VIGENCIA", "2031"]]), "frontImage").vigenciaLabelYearCount, 1);
    assert.equal(evaluateDocumentLegibility(rows([["VIGENCIA"], ["2021-2038"]]), "frontImage").vigenciaLabelYearCount, 1);
    assert.equal(evaluateDocumentLegibility(rows([["EMISION", "2089"], ["VIGENCIA"]]), "frontImage").vigenciaLabelYearCount, 0);
    assert.equal(evaluateDocumentLegibility(rows([["VIGENCIA", "2031"]], 30), "frontImage").vigenciaLabelYearCount, 0);
    assert.doesNotMatch(JSON.stringify(evaluateDocumentLegibility(rows([["VIGENCIA", "2089"]]), "frontImage")), /2089|VIGENCIA/);
    assert.equal(Object.hasOwn(evaluateDocumentLegibility(rows([["VIGENCIA", "2031"]]), "backImage"), "vigenciaLabelYearCount"), false);
});

test("no exige etiquetas ni una versión particular del documento para reconocer líneas legibles", () => {
    const result = evaluateDocumentLegibility(rows([
        ["TARJETA", "FICTICIA"],
        ...Array.from({ length: 12 }, (_, index) => ["DATOS", "SINTETICOS", "PARA", "PRUEBA", String(index)])
    ], 96), "frontImage");
    assert.equal(result.labelCount, 0);
    assert.equal(result.status, "readable");
    assert.equal(result.denseLines, 12);
});

test("el reverso exige señal específica completa; no utiliza palabras generales como suficiente", () => {
    const generic = evaluateDocumentLegibility(sample(), "backImage");
    assert.equal(generic.status, "review");
    assert.equal(generic.reason, "insufficient_back_text");
    const fictional = "IDMEX0000000000<<1111111111111"; // Patrón sintético de prueba, no verificación de contenido.
    const data = rows([[fictional], ["ZZZ987<<PRUEBA<<2222222"]], 94);
    const back = evaluateDocumentLegibility(data, "backImage");
    assert.equal(back.status, "readable");
    assert.equal(back.completeLineCount, 1);
    assert.doesNotMatch(JSON.stringify(back), /IDMEX|0000000000|1111111111111|PRUEBA/);
    // Un fragmento parcial, otro campo o texto no relacionado no bastan.
    assert.equal(evaluateDocumentLegibility(rows([["ABC123<<FICTICIO<<9999999"], ["ZZZ987<<PRUEBA<<2222222"]]), "backImage").status, "review");
    assert.equal(evaluateDocumentLegibility(rows([["IDMEX0000000000<<1111"], ["111111111"]]), "backImage").status, "review");
    assert.equal(evaluateDocumentLegibility(rows([[fictional], ["IDMEX1111111111<<2222222222222"]]), "backImage").status, "review");
    const labels = rows([["CIC:", "000000000"], ["ID", "CIUDADANO:", "111111111"]], 89);
    assert.equal(evaluateDocumentLegibility(labels, "backImage").status, "readable");
    assert.equal(evaluateDocumentLegibility(rows([["IDMEX0000000000", "<<1111111111111"]]), "backImage").status, "readable");
});

test("varios renglones de máquina a confianza baja indican repetir; ausencia de señal es incertidumbre", () => {
    const low = evaluateDocumentLegibility(rows([["IDMEX0000000000<<1111"], ["ABC123<<PRUEBA<<22222"]], 40), "backImage");
    assert.equal(low.status, "review");
    assert.equal(low.reason, "back_low_legibility");
    assert.equal(evaluateDocumentLegibility(rows([["IDMEX0000000000<<1111"]], 40), "backImage").reason, "insufficient_back_text");
    assert.equal(evaluateDocumentLegibility(rows([["OTRAS", "PALABRAS", "IMPRESAS"]]), "backImage").reason, "insufficient_back_text");
});

test("ruido repetido, palabras aisladas o ruido alfanumérico no se promueve a legible", () => {
    const repeats = Array.from({ length: 20 }, () => ["NOMBRE", "NOMBRE", "NOMBRE", "NOMBRE"]);
    assert.equal(evaluateDocumentLegibility(rows(repeats), "frontImage").status, "review");
    const noise = Array.from({ length: 15 }, (_, i) => ["....", "#####", "XXXXX", `XX${i}ZZ04`, "ZZZZZ", "I"]);
    assert.equal(evaluateDocumentLegibility(rows(noise, 99), "frontImage").status, "review");
    assert.equal(evaluateDocumentLegibility(rows([["ABC123456789"], ["XYZ987654321"]]), "backImage").status, "review");
});

test("baja confianza o ausencia de evidencia produce revisión orientativa, no rechazo definitivo", () => {
    const low = evaluateDocumentLegibility(rows([["INSTITUTO", "NOMBRE", "CREDENCIAL", "FICTICIA", "PRUEBA", "VOTAR"]], 35), "frontImage");
    assert.equal(low.status, "review");
    assert.equal(low.reason, "low_legibility");
    assert.equal(evaluateDocumentLegibility({ text: "", confidence: 0, blocks: [] }, "frontImage").reason, "no_text");
    assert.equal(evaluateDocumentLegibility({ text: "DATOS SIN CONFIRMACIÓN", confidence: 99 }, "frontImage").reason, "no_confidence");
    assert.equal(evaluateDocumentLegibility(null, "frontImage").status, "unavailable");
});

test("imagen no admitida no invoca el motor local", async () => {
    let calls = 0;
    const createWorker = async () => { calls++; };
    for (const candidate of [null, { mimeType: "text/html", base64: "YQ==" },
        { mimeType: "image/png", base64: "invalid!!!" }, { mimeType: "image/png", base64: "" },
        { mimeType: "image/png", base64: "Y".repeat(4 * Math.ceil(2 * 1024 * 1024 / 3)) }]) {
        assert.deepEqual(await assessDocumentLegibility(candidate, { createWorker }), { status: "unavailable", reason: "invalid_image" });
    }
    assert.equal(calls, 0);
});

test("el OCR recibe exclusivamente la foto seleccionada y termina tras entregar métricas", async () => {
    let terminated = 0;
    const recognized = sample();
    const result = await assessDocumentLegibility(image, { side: "frontImage", createWorker: async ({ signal }) => ({
        recognize: async (input, options, output) => {
            assert.equal(signal.aborted, false);
            assert.equal(input, "data:image/jpeg;base64,YQ==");
            assert.deepEqual(options, {});
            assert.deepEqual(output, { text: true, blocks: true });
            return { data: recognized };
        }, terminate: () => { terminated++; }
    }) });
    assert.equal(result.status, "readable");
    assert.equal(terminated, 1);
    assert.doesNotMatch(JSON.stringify(result), /YQ==|PERSONA|FICTICIA/);
});

test("un error del motor no filtra la excepción original ni bloquea la limpieza", async () => {
    let terminated = 0;
    const result = await assessDocumentLegibility(image, { createWorker: async () => ({
        recognize: async () => { throw Error("raw personal data not returned"); },
        terminate: async () => { terminated++; throw Error("do not leak terminate exception"); }
    }) });
    assert.deepEqual(result, { status: "unavailable", reason: "engine_unavailable" });
    assert.equal(terminated, 1);
});

test("tiempo máximo incluye inicialización lenta y destruye el worker si llega después", async () => {
    const opening = deferred();
    let terminated = 0, recognitions = 0, workerSignal;
    const result = await assessDocumentLegibility(image, { timeoutMs: 15, createWorker: ({ signal }) => {
        workerSignal = signal;
        return opening.promise;
    } });
    assert.deepEqual(result, { status: "unavailable", reason: "timeout" });
    assert.equal(workerSignal.aborted, true);
    opening.resolve({ recognize: () => { recognitions++; }, terminate: () => { terminated++; } });
    await tick();
    assert.equal(terminated, 1);
    assert.equal(recognitions, 0);
});

test("tiempo máximo de reconocimiento cierra el motor aun si su promesa no resuelve", async () => {
    let terminated = 0, calls = 0;
    const result = await assessDocumentLegibility(image, { timeoutMs: 15, createWorker: async () => ({
        recognize: () => { calls++; return new Promise(() => {}); },
        terminate: () => { terminated++; return new Promise(() => {}); }
    }) });
    assert.deepEqual(result, { status: "unavailable", reason: "timeout" });
    assert.equal(calls, 1);
    assert.equal(terminated, 1);
});

test("el motor tolera una inicialización móvil lenta hasta 60 s y conserva un límite estricto", async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    assert.equal(documentOcrBudgetMs, 60000);
    for (const timeoutMs of [undefined, 120000]) {
        const opening = deferred();
        let signal, terminated = 0, recognized = 0;
        const pending = assessDocumentLegibility(image, { timeoutMs, createWorker: ({ signal: inner }) => {
            signal = inner;
            return opening.promise;
        } });
        t.mock.timers.tick(15000);
        assert.equal(signal.aborted, false, "No interrumpe por el límite anterior de 15 segundos");
        t.mock.timers.tick(44999);
        assert.equal(signal.aborted, false);
        t.mock.timers.tick(1);
        assert.deepEqual(await pending, { status: "unavailable", reason: "timeout" });
        assert.equal(signal.aborted, true);
        opening.resolve({ recognize: () => { recognized++; }, terminate: () => { terminated++; } });
        await Promise.resolve();
        assert.equal(terminated, 1);
        assert.equal(recognized, 0);
    }
});

test("cancelar después de iniciada la lectura no publica resultado tardío ni termina dos veces", async () => {
    const controller = new AbortController(), recognition = deferred(), entered = deferred();
    let terminated = 0;
    const result = assessDocumentLegibility(image, { signal: controller.signal, createWorker: async () => ({
        recognize: () => { entered.resolve(); return recognition.promise; }, terminate: () => { terminated++; }
    }) });
    await entered.promise;
    controller.abort();
    assert.deepEqual(await result, { status: "unavailable", reason: "cancelled" });
    recognition.resolve({ data: sample() });
    await tick();
    assert.equal(terminated, 1);
});

test("una generación de captura antigua se cancela incluso sin AbortSignal externo", async () => {
    let active = true, terminated = 0, recognized = 0;
    const opening = deferred(), entered = deferred();
    const result = assessDocumentLegibility(image, { isCurrent: () => active, timeoutMs: 1500, createWorker: () => {
        entered.resolve(); return opening.promise;
    } });
    await entered.promise;
    active = false;
    assert.deepEqual(await result, { status: "unavailable", reason: "cancelled" });
    opening.resolve({ recognize: () => { recognized++; }, terminate: () => { terminated++; } });
    await tick();
    assert.equal(terminated, 1);
    assert.equal(recognized, 0);
});

test("reverso: segunda lectura de zona de máquina usa el mismo archivo y worker, sólo devuelve métricas", async () => {
    const calls = []; let closed = 0;
    const result = await assessDocumentLegibility(image, { side: "backImage", width: 1200, height: 756,
        createWorker: async () => ({
            recognize: async (input, settings) => {
                calls.push({ input, settings });
                return { data: calls.length === 1 ? sample() : rows([["IDMEX0000000000<<1111111111111"]]) };
            }, terminate: () => { closed++; }
        })
    });
    assert.equal(result.status, "readable");
    assert.equal(result.completeLineCount, 1);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].input, calls[1].input);
    assert.deepEqual(calls[1].settings.rectangle, { left: 0, top: 318, width: 1200, height: 438 });
    assert.equal(closed, 1);
    assert.doesNotMatch(JSON.stringify(result), /IDMEX|1111111111111/);
});

test("reverso: la segunda lectura comparte límite y se cancela sin publicar resultados tardíos", async () => {
    const controller = new AbortController(), entered = deferred(), delayed = deferred();
    let calls = 0, closed = 0;
    const pending = assessDocumentLegibility(image, { side: "backImage", width: 1200, height: 756,
        signal: controller.signal, timeoutMs: 3000, createWorker: async () => ({
            recognize: async () => { if (++calls === 1) return { data: sample() }; entered.resolve(); return delayed.promise; },
            terminate: () => { closed++; }
        })
    });
    await entered.promise;
    controller.abort();
    assert.deepEqual(await pending, { status: "unavailable", reason: "cancelled" });
    delayed.resolve({ data: rows([["IDMEX0000000000<<1111111111111"]]) });
    await tick();
    assert.equal(calls, 2); assert.equal(closed, 1);
});

test("frente: segunda lectura dirigida a la zona de datos usa el mismo archivo y sólo devuelve métricas numéricas", async () => {
    const calls = [];
    let closed = 0;
    const result = await assessDocumentLegibility(image, {
        side: "frontImage", width: 1200, height: 756,
        createWorker: async () => ({
            recognize: async (input, settings) => {
                calls.push({ input, settings });
                return { data: calls.length === 1 ? rows([["RUIDO"]], 40) : sample() };
            },
            terminate: () => { closed++; }
        })
    });
    assert.equal(result.status, "readable");
    assert.equal(typeof result.legibilityScore, "number");
    assert.ok(result.legibilityScore > 60);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].input, calls[1].input);
    assert.ok(calls[1].settings.rectangle.left > 0 && calls[1].settings.rectangle.width > 700);
    assert.equal(closed, 1);
    assert.doesNotMatch(JSON.stringify(result), /PERSONA|FICTICIA|DOMICILIO/);
});

test("frente evalúa señales numéricas de campos críticos (nombre, CURP, nacimiento y vigencia) sin filtrar texto", () => {
    const fullFront = rows([
        ["INSTITUTO", "NACIONAL", "ELECTORAL"],
        ["CREDENCIAL", "PARA", "VOTAR"],
        ["NOMBRE"],
        ["LOPEZ", "PEREZ", "ANA", "MARIA"],
        ["FECHA", "DE", "NACIMIENTO", "15/01/1990"],
        ["CURP", "LOPA900115MDFRZN09"],
        ["VIGENCIA", "2022", "-", "2032"]
    ], 95);
    const full = evaluateDocumentLegibility(fullFront, "frontImage");
    assert.equal(full.status, "readable");
    assert.equal(full.nombreSignalCount, 1);
    assert.equal(full.curpSignalCount, 1);
    assert.equal(full.nacimientoSignalCount, 1);
    assert.equal(full.vigenciaLabelYearCount, 1);
    assert.equal(full.criticalFrontFieldCount, 4);
    for (const [key, value] of Object.entries(full)) {
        if (!["status", "reason"].includes(key)) assert.equal(typeof value, "number");
    }
    assert.doesNotMatch(JSON.stringify(full), /LOPEZ|PEREZ|ANA|LOPA900115|15\/01\/1990|2032/);

    // Falta vigencia y CURP -> conserva sólo contadores numéricos para revisión explícita.
    const missingVigencia = evaluateDocumentLegibility(rows([
        ["INSTITUTO", "NACIONAL", "ELECTORAL"],
        ["CREDENCIAL", "PARA", "VOTAR"],
        ["NOMBRE", "PERSONA", "FICTICIA"],
        ["FECHA", "DE", "NACIMIENTO", "15/01/1990"],
        ["DOMICILIO", "CALLE", "EJEMPLO", "CENTRO"]
    ], 94), "frontImage");
    assert.equal(missingVigencia.nombreSignalCount, 1);
    assert.equal(missingVigencia.nacimientoSignalCount, 1);
    assert.equal(missingVigencia.curpSignalCount, 0);
    assert.equal(missingVigencia.vigenciaLabelYearCount, 0);
    assert.equal(missingVigencia.criticalFrontFieldCount, 2);
});

test("reverso evalúa líneas MRZ 1 y 2 y caracteres legibles sin exponer el contenido MRZ", () => {
    const back = evaluateDocumentLegibility(rows([
        ["IDMEX1234567897<<1234987654321"],
        ["9001158M3012316MEX<01<<12345<5"],
        ["LOPEZ<PEREZ<<ANA<MARIA<<<<<<<<"]
    ], 93), "backImage");
    assert.equal(back.status, "readable");
    assert.equal(back.completeLineCount, 1);
    assert.equal(back.mrzSecondLineCount, 1);
    assert.ok(back.mrzReadableCharCount >= 55);
    assert.doesNotMatch(JSON.stringify(back), /IDMEX|1234567897|9001158|LOPEZ|MEX/);
});

test("segunda lectura local usa región ampliada hasta 2x en el mismo worker, recupera vigencia/CURP y no realiza llamadas externas", async () => {
    const calls = [];
    let workersCreated = 0, closed = 0, regionRequests = 0;
    const partialFront = rows([
        ["INSTITUTO", "NACIONAL", "ELECTORAL"],
        ["CREDENCIAL", "PARA", "VOTAR"],
        ["NOMBRE", "PERSONA", "FICTICIA"],
        ["DOMICILIO", "CALLE", "EJEMPLO", "UNO"],
        ["REGISTRO", "SECCION", "ESTADO"]
    ], 92);
    const zoomedFront = rows([
        ["NOMBRE", "PERSONA", "FICTICIA"],
        ["FECHA", "DE", "NACIMIENTO", "15/01/1990"],
        ["CURP", "LOPA900115MDFRZN09"],
        ["VIGENCIA", "2032"]
    ], 95);
    const result = await assessDocumentLegibility(image, {
        side: "frontImage",
        width: 1200,
        height: 756,
        prepareRegion: async (url, region) => {
            regionRequests++;
            assert.equal(url, "data:image/jpeg;base64,YQ==");
            assert.ok(region.width > 600 && region.height > 400);
            return { dataUrl: "data:image/jpeg;base64,em9vbQ==", scale: 1.85, width: 1640, height: 1118 };
        },
        createWorker: async () => {
            workersCreated++;
            return {
                recognize: async (input, settings) => {
                    calls.push({ input, settings });
                    return { data: calls.length === 1 ? partialFront : zoomedFront };
                },
                terminate: () => { closed++; }
            };
        }
    });
    assert.equal(workersCreated, 1, "La segunda lectura local reutiliza el mismo worker sin crear otro ni cobrar");
    assert.equal(regionRequests, 1);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].input, "data:image/jpeg;base64,em9vbQ==");
    assert.deepEqual(calls[1].settings, {});
    assert.equal(result.status, "readable");
    assert.equal(result.vigenciaLabelYearCount, 1);
    assert.equal(result.curpSignalCount, 1);
    assert.equal(result.nacimientoSignalCount, 1);
    assert.equal(result.criticalFrontFieldCount, 4);
    assert.equal(result.secondPassUsed, 1);
    assert.equal(result.secondPassScale, 1.85);
    assert.equal(closed, 1);
    assert.doesNotMatch(JSON.stringify(result), /LOPA900115|PERSONA|2032/);

    // prepareZoomedOcrRegion acota el factor a <= 2x y libera el canvas temporal en finally.
    let drawn = null, released = false;
    const prepared = await prepareZoomedOcrRegion("data:image/jpeg;base64,YQ==", { left: 100, top: 100, width: 500, height: 300 }, {
        maxScale: 3, // aunque pidan 3x, se acota a <= 2x
        decodeImage: async () => ({ width: 1200, height: 756, close: () => { released = true; } }),
        createCanvas: () => {
            const canvas = {
                width: 0, height: 0,
                getContext: () => ({
                    drawImage: (_img, ...coords) => { drawn = coords; },
                    getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
                    putImageData: () => {}
                }),
                toDataURL: () => "data:image/jpeg;base64,em9vbQ=="
            };
            return canvas;
        }
    });
    assert.equal(prepared.scale, 2);
    assert.equal(prepared.width, 1000);
    assert.equal(prepared.height, 600);
    assert.deepEqual(drawn, [100, 100, 500, 300, 0, 0, 1000, 600]);
    assert.equal(released, true);
});

test("reproducción QA P1-2: emisión/domicilio no generan falsos positivos de nacimiento ni nombre; CLAVE DE ELECTOR y ambigüedades rechazadas", () => {
    // Reproducción exacta reportada por QA: FECHA EMISIÓN + 01/01/2021 y NOMBRE + rótulos CALLE/COLONIA.
    const falsePositiveTrap = evaluateDocumentLegibility(rows([
        ["INSTITUTO", "NACIONAL", "ELECTORAL"],
        ["CREDENCIAL", "PARA", "VOTAR"],
        ["NOMBRE"],
        ["CALLE", "COLONIA", "CENTRO"],
        ["FECHA", "EMISION", "01/01/2021"],
        ["CURP", "LOPA900115MDFRZN09"],
        ["VIGENCIA", "2032"]
    ], 95), "frontImage");
    assert.equal(falsePositiveTrap.nombreSignalCount, 0, "CALLE/COLONIA no deben contar como nombre");
    assert.equal(falsePositiveTrap.nacimientoSignalCount, 0, "FECHA EMISION 01/01/2021 no debe contar como nacimiento");
    assert.equal(falsePositiveTrap.curpSignalCount, 1);
    assert.equal(falsePositiveTrap.vigenciaLabelYearCount, 1);
    assert.equal(falsePositiveTrap.criticalFrontFieldCount, 2);

    // CLAVE DE ELECTOR (18 caracteres) jamás cuenta como CURP; dos fechas de nacimiento contradictorias -> ambiguo (0).
    const electorAndAmbiguous = evaluateDocumentLegibility(rows([
        ["CLAVE", "DE", "ELECTOR", "LPPRAN90011509M100"],
        ["FECHA", "DE", "NACIMIENTO", "15/01/1990", "20/05/1991"],
        ["VIGENCIA", "2028", "2032"]
    ], 95), "frontImage");
    assert.equal(electorAndAmbiguous.curpSignalCount, 0);
    assert.equal(electorAndAmbiguous.nacimientoSignalCount, 0);
    assert.equal(electorAndAmbiguous.vigenciaLabelYearCount, 0);

    // Confusiones tipográficas justificadas en rótulos (NOMBFE, NACIMIENT0, V1GENCIA) con valores reales sí cuentan.
    const ocrConfusions = evaluateDocumentLegibility(rows([
        ["NOMBFE", "PEREZ", "GOMEZ", "LUIS"],
        ["FECHA", "DE", "NACIMIENT0", "15/01/1990"],
        ["CURP", "PEGL900115HDFRZN09"],
        ["V1GENCIA", "2032"]
    ], 93), "frontImage");
    assert.equal(ocrConfusions.nombreSignalCount, 1);
    assert.equal(ocrConfusions.nacimientoSignalCount, 1);
    assert.equal(ocrConfusions.curpSignalCount, 1);
    assert.equal(ocrConfusions.vigenciaLabelYearCount, 1);
    assert.equal(ocrConfusions.criticalFrontFieldCount, 4);
});

test("reverso MRZ distingue 1 línea confirmada frente a 2 líneas confirmadas", () => {
    const oneLineOnly = evaluateDocumentLegibility(rows([
        ["IDMEX1234567897<<1234987654321"]
    ], 94), "backImage");
    assert.equal(oneLineOnly.completeLineCount, 1);
    assert.equal(oneLineOnly.mrzSecondLineCount, 0);
    assert.equal(oneLineOnly.mrzLinesConfirmedCount, 1);

    const twoLines = evaluateDocumentLegibility(rows([
        ["IDMEX1234567897<<1234987654321"],
        ["9001158M3012316MEX<01<<12345<5"]
    ], 94), "backImage");
    assert.equal(twoLines.completeLineCount, 1);
    assert.equal(twoLines.mrzSecondLineCount, 1);
    assert.equal(twoLines.mrzLinesConfirmedCount, 2);
});

test("QA P2-3: prepareZoomedOcrRegion respeta estrictamente maxSide=2000 y maxPixels aunque la región los supere, y libera canvas", async () => {
    const canvases = [];
    let closed = 0;
    const makeCanvas = () => {
        const c = {
            width: 0, height: 0,
            getContext: () => ({
                drawImage: () => {},
                getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
                putImageData: () => {}
            }),
            toDataURL: () => "data:image/jpeg;base64,/9j/2Q=="
        };
        canvases.push(c);
        return c;
    };
    const wide = await prepareZoomedOcrRegion("data:image/jpeg;base64,YQ==", { left: 0, top: 0, width: 2400, height: 878 }, {
        maxSide: 2000, maxPixels: 2400000,
        decodeImage: async () => ({ width: 2400, height: 1513, close: () => { closed++; } }),
        createCanvas: makeCanvas
    });
    assert.ok(wide.width <= 2000, `width=${wide.width} debe ser <= 2000`);
    assert.ok(wide.height <= 878 && wide.width * wide.height <= 2400000);
    assert.ok(wide.scale < 1);
    assert.equal(closed, 1);
    assert.equal(canvases[0].width, 0);
    assert.equal(canvases[0].height, 0);

    const tallPixels = await prepareZoomedOcrRegion("data:image/jpeg;base64,YQ==", { left: 0, top: 0, width: 2400, height: 1800 }, {
        maxSide: 2000, maxPixels: 1800000,
        decodeImage: async () => ({ width: 2400, height: 1800, close: () => { closed++; } }),
        createCanvas: makeCanvas
    });
    assert.ok(tallPixels.width <= 2000 && tallPixels.height <= 2000);
    assert.ok(tallPixels.width * tallPixels.height <= 1800000, `pixels=${tallPixels.width * tallPixels.height}`);
    assert.equal(closed, 2);
    assert.equal(canvases[1].width, 0);
    assert.equal(canvases[1].height, 0);
});

test("QA2 P2 MRZ: con línea 1 completa y mrzSecondLineCount=0 ejecuta segunda pasada dirigida a línea 2 y rescata o conserva señal parcial", async () => {
    const line1Only = {
        blocks: [{
            paragraphs: [{
                lines: [{
                    words: [{ text: "IDMEX1234567897<<1234987654321", confidence: 95, bbox: { x0: 80, y0: 480, x1: 1120, y1: 520 } }]
                }]
            }]
        }]
    };
    const bothLines = rows([
        ["IDMEX1234567897<<1234987654321"],
        ["9001158M3012316MEX<01<<12345<5"]
    ], 94);

    // Subcaso A: la segunda pasada dirigida rescata la línea 2 sin proveedor externo.
    const rescuedCalls = [];
    const rescued = await assessDocumentLegibility(image, {
        side: "backImage", width: 1400, height: 882, timeoutMs: 6000,
        createWorker: async () => ({
            recognize: async (_input, settings) => {
                rescuedCalls.push(settings);
                return { data: rescuedCalls.length === 1 ? line1Only : bothLines };
            },
            terminate: () => {}
        })
    });
    assert.equal(rescuedCalls.length, 2, "No debe omitir la segunda pasada dirigida aunque pass 1 tenga línea 1 completa");
    assert.ok(rescuedCalls[1].rectangle.top >= 420 && rescuedCalls[1].rectangle.top <= 480, "Región dirigida enfocada en banda MRZ línea 1/2");
    assert.equal(rescued.status, "readable");
    assert.equal(rescued.reason, "legible");
    assert.equal(rescued.completeLineCount, 1);
    assert.equal(rescued.mrzSecondLineCount, 1);
    assert.equal(rescued.mrzLinesConfirmedCount, 2);
    assert.equal(rescued.secondPassUsed, 1);
    assert.doesNotMatch(JSON.stringify(rescued), /IDMEX|1234567897|9001158/);

    // Subcaso B: si línea 2 sigue ausente tras segunda pasada dirigida, conserva señal parcial (reason=partial_mrz).
    const partialCalls = [];
    const partial = await assessDocumentLegibility(image, {
        side: "backImage", width: 1400, height: 882, timeoutMs: 6000,
        createWorker: async () => ({
            recognize: async () => {
                partialCalls.push(1);
                return { data: line1Only };
            },
            terminate: () => {}
        })
    });
    assert.equal(partialCalls.length, 2);
    assert.equal(partial.completeLineCount, 1);
    assert.equal(partial.mrzSecondLineCount, 0);
    assert.equal(partial.mrzLinesConfirmedCount, 1);
    assert.equal(partial.reason, "partial_mrz");
    assert.equal(partial.secondPassUsed, 1);
    for (const [key, value] of Object.entries(partial)) {
        if (!["status", "reason"].includes(key)) assert.equal(typeof value, "number");
    }
    assert.doesNotMatch(JSON.stringify(partial), /IDMEX|1234567897/);
});

test("QA2 P2 Fusión sin OR/MAX: dos pases sintéticos contradictorios marcan revisión sin inventar caracteres ni exponer texto", async () => {
    // Frente contradictorio: pass 1 y pass 2 discrepan en CURP, vigencia y nombre.
    const pass1Front = rows([
        ["INSTITUTO", "NACIONAL", "ELECTORAL"],
        ["CREDENCIAL", "PARA", "VOTAR"],
        ["NOMBRE"],
        ["PRUEBA", "FICTICIA", "ALFA"],
        ["CURP", "LOPA900115MDFRZN09"],
        ["VIGENCIA", "2032"]
    ], 93);
    const pass2Front = rows([
        ["INSTITUTO", "NACIONAL", "ELECTORAL"],
        ["NOMBRE"],
        ["OTRO", "APELLIDO", "BETA"],
        ["CURP", "GARC850510HNLXYZ02"],
        ["FECHA", "DE", "NACIMIENTO", "15/01/1990"],
        ["VIGENCIA", "2028"]
    ], 94);
    let frontCalls = 0;
    const frontMerged = await assessDocumentLegibility(image, {
        side: "frontImage", width: 1400, height: 882, timeoutMs: 6000,
        createWorker: async () => ({
            recognize: async () => ({ data: ++frontCalls === 1 ? pass1Front : pass2Front }),
            terminate: () => {}
        })
    });
    assert.equal(frontCalls, 2);
    assert.equal(frontMerged.status, "review");
    assert.equal(frontMerged.reason, "conflicting_local_passes");
    assert.equal(frontMerged.curpSignalCount, 0, "CURP contradictoria no puede quedar como confirmada con OR/MAX");
    assert.equal(frontMerged.vigenciaLabelYearCount, 0, "Vigencia contradictoria no puede quedar como confirmada");
    assert.equal(frontMerged.nombreSignalCount, 0, "Nombre contradictorio no puede quedar como confirmado");
    assert.equal(frontMerged.nacimientoSignalCount, 1, "Campo no contradictorio rescatado en pass 2 sí conserva señal");
    assert.equal(frontMerged.conflictingFieldCount, 3);
    assert.equal(frontMerged.criticalFrontFieldCount, 1);
    for (const [key, value] of Object.entries(frontMerged)) {
        if (!["status", "reason"].includes(key)) assert.equal(typeof value, "number");
    }
    assert.doesNotMatch(JSON.stringify(frontMerged), /LOPA900115|GARC850510|PRUEBA|FICTICIA|OTRO|APELLIDO|2032|2028/);

    // Reverso contradictorio: pass 1 y pass 2 discrepan en línea 1 MRZ.
    const pass1Back = rows([["IDMEX1234567897<<1234987654321"]], 94);
    const pass2Back = rows([
        ["IDMEX9999999999<<0000000000000"],
        ["9001158M3012316MEX<01<<12345<5"]
    ], 94);
    let backCalls = 0;
    const backMerged = await assessDocumentLegibility(image, {
        side: "backImage", width: 1400, height: 882, timeoutMs: 6000,
        createWorker: async () => ({
            recognize: async () => ({ data: ++backCalls === 1 ? pass1Back : pass2Back }),
            terminate: () => {}
        })
    });
    assert.equal(backCalls, 2);
    assert.equal(backMerged.status, "review");
    assert.equal(backMerged.reason, "conflicting_local_passes");
    assert.equal(backMerged.completeLineCount, 0, "MRZ línea 1 contradictoria no debe confirmarse");
    assert.equal(backMerged.conflictingFieldCount, 1);
    assert.doesNotMatch(JSON.stringify(backMerged), /IDMEX|1234567897|9999999999|9001158/);
});

function boxedRows(lines) {
    return {
        blocks: [{ paragraphs: [{ lines: lines.map(line => ({
            words: line.words.map(([text, x0, x1, confidence = 90]) => ({
                text, confidence, bbox: { x0, y0: line.y, x1, y1: line.y + (line.height || 32) }
            }))
        })) }] }]
    };
}

test("foto vertical grande: regiones de lectura se sitúan en las anclas reales, no en el cuadrante fijo", () => {
    const data = boxedRows([
        { y: 1400, words: [["NOMBRE", 260, 430], ["PERSONA", 465, 640], ["FICTICIA", 670, 825]] },
        { y: 1510, words: [["FECHA", 260, 360], ["DE", 380, 410], ["NACIMIENTO", 440, 690]] },
        { y: 1580, words: [["DATOS", 260, 405]] },
        { y: 1710, words: [["CURP", 260, 390]] },
        { y: 1780, words: [["LEIBLE", 430, 610, 40]] },
        { y: 1900, words: [["VIGENCIA", 750, 950]] }
    ]);
    const regions = selectDirectedOcrRegions(data, 2804, 3739, "frontImage");
    assert.ok(regions.length >= 1 && regions.length <= 2);
    assert.ok(regions[0].left < 260, "Conserva datos aunque la credencial esté a la izquierda");
    assert.ok(regions[0].top < 1400 && regions[0].top + regions[0].height > 1900);
    assert.ok(regions[0].width < 1500 && regions[0].height < 1600);
    assert.ok(regions.every(region => region.width * region.height <= 2400000));
    assert.doesNotMatch(JSON.stringify(regions), /PERSONA|FICTICIA|NACIMIENTO/);
});

test("reverso grande sin caracteres MRZ reconocidos conserva píxeles de la banda nativa", () => {
    const data = boxedRows([
        { y: 1065, words: [["TEXTO", 415, 770, 29], ["SINTETICO", 785, 1700, 28], ["LEIBLE", 1740, 2580, 31]] },
        { y: 1150, words: [["LECTURA", 430, 980, 25], ["INCOMPLETA", 1010, 2540, 32]] }
    ]);
    const regions = selectDirectedOcrRegions(data, 3060, 2160, "backImage");
    assert.ok(regions.length >= 1 && regions.length <= 2);
    assert.ok(regions[0].left <= 415 && regions[0].left + regions[0].width >= 2580);
    assert.ok(regions[0].top <= 1065 && regions[0].top + regions[0].height >= 1182);
    assert.ok(regions[0].width > 2000, "No recorta una línea de ancho nativo");
    assert.ok(regions.every(region => region.width * region.height <= 2400000));
});

test("lectura de foto grande sin dimensiones suministradas recupera región nativa y respeta dos rescates", async () => {
    const first = boxedRows([
        { y: 1065, words: [["TEXTO", 415, 770, 29], ["SINTETICO", 785, 1700, 28], ["LEIBLE", 1740, 2580, 31]] },
        { y: 1150, words: [["LECTURA", 430, 980, 25], ["INCOMPLETA", 1010, 2540, 32]] }
    ]);
    const line1 = rows([["IDMEX1234567897<<1234987654321"]], 94);
    const line2 = rows([["9001158M3012316MEX<01<<12345<5"]], 94);
    const calls = [];
    let decoded = 0, closed = 0, zoomed = 0, workerClosed = 0;
    const result = await assessDocumentLegibility(image, {
        side: "backImage", timeoutMs: 6000,
        decodeImage: async () => { decoded++; return { width: 3060, height: 2160, close: () => { closed++; } }; },
        prepareRegion: async () => { zoomed++; return null; },
        createWorker: async () => ({
            recognize: async (_input, settings) => {
                calls.push(settings);
                return { data: [first, line1, line2][calls.length - 1] };
            },
            terminate: () => { workerClosed++; }
        })
    });
    assert.equal(calls.length, 3);
    assert.equal(decoded, 1);
    assert.equal(closed, 1);
    assert.equal(workerClosed, 1);
    assert.equal(calls[1].rectangle.width > 2000, true);
    assert.ok(calls[1].rectangle.width * calls[1].rectangle.height <= 2400000);
    assert.equal(zoomed, 0, "Banda ancha nativa evita interpolar o reducir");
    assert.equal(result.mrzLinesConfirmedCount, 2);
    assert.equal(result.directedPassCount, 2);
    assert.equal(result.secondPassScale, 1);
    assert.doesNotMatch(JSON.stringify(result), /IDMEX|1234567897|9001158|SINTETICO/);
});

test("dos lecturas de nombre con tokens contradictorios permanecen en revisión", async () => {
    const prefix = [["INSTITUTO", "NACIONAL", "ELECTORAL"], ["CREDENCIAL", "PARA", "VOTAR"], ["NOMBRE"]];
    const first = rows([...prefix, ["PERSONA", "FICTICIA", "ALFA"], ["VIGENCIA", "2032"]], 96);
    const second = rows([...prefix, ["PERSONA", "FICTICIA", "BETA"], ["VIGENCIA", "2032"]], 96);
    let calls = 0;
    const result = await assessDocumentLegibility(image, {
        side: "frontImage", width: 1200, height: 756, timeoutMs: 5000,
        createWorker: async () => ({
            recognize: async () => ({ data: ++calls === 1 ? first : second }), terminate: () => {}
        })
    });
    assert.equal(calls, 2);
    assert.equal(result.nombreSignalCount, 0);
    assert.equal(result.reason, "conflicting_local_passes");
    assert.equal(result.conflictingFieldCount, 1);
    assert.doesNotMatch(JSON.stringify(result), /PERSONA|FICTICIA|ALFA|BETA/);
});

test("un rótulo fiable dirige la inspección de un valor de confianza cero sin declararlo leído ni cortarlo", () => {
    const data = boxedRows([
        { y: 1700, height: 26, words: [["CURP", 520, 600, 96], ["LOPA900115MDFRZNO9", 620, 935, 0]] }
    ]);
    const before = evaluateDocumentLegibility(data, "frontImage");
    assert.equal(before.curpSignalCount, 0);
    const regions = selectDirectedOcrRegions(data, 2804, 3739, "frontImage", { missingFields: ["curp"] });
    assert.ok(regions[0].left <= 520);
    assert.ok(regions[0].left + regions[0].width >= 935, "No pierde el identificador incierto que necesita inspección");
    assert.ok(regions[0].width < 1100);
    assert.doesNotMatch(JSON.stringify(regions), /LOPA900115|CURP/);
});
test("reverso rectificado: lectura MRZ nativa prueba orientación invertida según señales reales", async () => {
    const weak = rows([["LECTURA", "INCOMPLETA"]], 32);
    const both = rows([
        ["IDMEX1234567897<<1234987654321"],
        ["9001158M3012316MEX<01<<12345<5"]
    ], 94);
    const calls = [];
    const result = await assessDocumentLegibility(image, {
        side: "backImage", width: 2400, height: 1514, timeoutMs: 6000,
        createWorker: async () => ({
            recognize: async (input, settings) => {
                calls.push({ input, settings });
                return { data: calls.length === 3 ? both : weak };
            }, terminate: () => {}
        })
    });
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[1].settings.rectangle, { left: 0, top: 636, width: 2400, height: 878 });
    assert.equal(calls[1].settings.tessedit_pageseg_mode, "6");
    assert.equal(calls[1].settings.tessedit_char_whitelist, "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<");
    assert.equal(calls[2].settings.rotateRadians, Math.PI);
    assert.equal(calls[2].input, calls[0].input);
    assert.equal(result.mrzLinesConfirmedCount, 2);
    assert.equal(result.directedPassCount, 2);
    assert.doesNotMatch(JSON.stringify(result), /IDMEX|1234567897|9001158/);
});

test("reverso rectificado: el alfabeto MRZ no convierte etiquetas ni renglones incompletos en prueba", async () => {
    const weak = rows([["LECTURA", "INCOMPLETA"]], 32);
    const falseSignals = rows([
        ["CIC", "123456789"],
        ["ID", "CIUDADANO", "999999999"],
        ["IDMEX1234567897<<123498765432"],
        ["9001158M3012316MEX<01<<12345<5"]
    ], 94);
    const calls = [];
    const result = await assessDocumentLegibility(image, {
        side: "backImage", width: 2400, height: 1514, timeoutMs: 6000,
        createWorker: async () => ({
            recognize: async (_input, settings) => {
                calls.push(settings);
                return { data: calls.length === 1 ? weak : falseSignals };
            }, terminate: () => {}
        })
    });
    assert.equal(result.status, "review");
    assert.equal(result.completeLineCount, 0);
    assert.equal(result.cicLabels, 0);
    assert.equal(result.idLabels, 0);
    assert.equal(calls.length, 3);
    assert.doesNotMatch(JSON.stringify(result), /IDMEX|123456789|999999999/);
});

test("reverso rectificado: al encontrar primera línea se conserva orientación para la segunda", async () => {
    const weak = rows([["LECTURA", "INCOMPLETA"]], 32);
    const line1 = rows([["IDMEX1234567897<<1234987654321"]], 94);
    const line2 = rows([["9001158M3012316MEX<01<<12345<5"]], 94);
    const calls = [];
    const result = await assessDocumentLegibility(image, {
        side: "backImage", width: 2400, height: 1514, timeoutMs: 6000,
        createWorker: async () => ({
            recognize: async (_input, settings) => {
                calls.push(settings);
                return { data: [weak, line1, line2][calls.length - 1] };
            }, terminate: () => {}
        })
    });
    assert.equal(calls.length, 3);
    assert.equal(calls[2].rotateRadians, undefined);
    assert.equal(calls[2].tessedit_pageseg_mode, "4");
    assert.equal(result.mrzLinesConfirmedCount, 2);
});
