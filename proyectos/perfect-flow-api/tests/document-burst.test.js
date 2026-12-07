import test from "node:test";
import assert from "node:assert/strict";
import { selectDocumentPhoto, rankDocumentCandidate } from "../public/shared/DocumentBurst.js";
import { documentOcrBudgetMs } from "../public/shared/DocumentLocalOcr.js";

const shot = (name, sourceType = "still", width = 1600, height = 1200) => ({
    source: { name, width, height }, sourceType, originalBlob: { name }
});
const picture = (name, status = "ready", failure = null) => ({
    status, image: { base64: `opt-${name}` }, originalImage: { base64: `original-${name}` }, quality: { failure }
});

test("la segunda foto más nítida se prepara primero y conserva su propio original", async () => {
    const candidates = [shot("movida"), shot("nitida"), shot("media")], calls = [];
    const result = await selectDocumentPhoto(candidates, {
        rankPhoto: candidate => ({ tier: 4, score: { movida: 14, nitida: 85, media: 40 }[candidate.source.name] }),
        preparePhoto: async (source, { originalBlob }) => {
            calls.push({ source: source.name, original: originalBlob.name });
            return picture(source.name);
        }
    });
    assert.deepEqual(calls, [{ source: "nitida", original: "nitida" }]);
    assert.equal(result.originalImage.base64, "original-nitida");
    assert.equal(result.image.base64, "opt-nitida");
});

test("el ranking no sustituye revisión final: intenta siguiente localmente sin repetir un resultado listo", async () => {
    const calls = [];
    const result = await selectDocumentPhoto([shot("primera"), shot("segunda"), shot("tercera")], {
        rankPhoto: candidate => ({ tier: 4, score: { primera: 90, segunda: 88, tercera: 87 }[candidate.source.name] }),
        preparePhoto: async source => {
            calls.push(source.name);
            return source.name === "primera" ? picture(source.name, "review", "unreadable") : picture(source.name);
        }
    });
    assert.deepEqual(calls, ["primera", "segunda"]);
    assert.equal(result.status, "ready");
    assert.equal(result.originalImage.base64, "original-segunda");
});

test("si ninguna está lista conserva una revisión incierta sin promoverla ni publicar otras fotos", async () => {
    const result = await selectDocumentPhoto([shot("corte"), shot("incierta"), shot("sin-detector")], {
        rankPhoto: candidate => ({ tier: 3, score: { corte: 80, incierta: 70, "sin-detector": 60 }[candidate.source.name] }),
        preparePhoto: async source => {
            if (source.name === "corte") return picture(source.name, "review", "unreadable");
            return picture(source.name, source.name === "incierta" ? "review" : "unavailable", "unknown");
        }
    });
    assert.equal(result.status, "review");
    assert.equal(result.quality.failure, "unknown");
    assert.equal(result.originalImage.base64, "original-incierta");
    assert.equal(Object.hasOwn(result, "candidates"), false);
});

test("si todas son ilegibles no se transforma el resultado en revisión aceptable", async () => {
    const result = await selectDocumentPhoto([shot("oscura"), shot("cortada")], {
        rankPhoto: () => ({ tier: 1, score: 12 }), preparePhoto: async source => picture(source.name, "review", "unreadable")
    });
    assert.equal(result.status, "review");
    assert.equal(result.quality.failure, "unreadable");
});

test("sin datos ópticos el desempate prefiere cámara nativa, no inventa calidad", async () => {
    const createCanvas = () => { throw Error("Canvas no disponible"); };
    const video = shot("video", "video", 2200, 1700), native = shot("nativa");
    assert.equal(rankDocumentCandidate(video, { createCanvas }).tier, 2);
    assert.equal(rankDocumentCandidate(native, { createCanvas }).tier, 2);
    const result = await selectDocumentPhoto([video, native], { createCanvas,
        preparePhoto: async source => picture(source.name, "review", "unknown") });
    assert.equal(result.originalImage.base64, "original-nativa");
    assert.equal(result.status, "review");
});

test("cancelar durante ranking o preparación no devuelve una captura ni inicia más intentos", async () => {
    let active = true, attempts = 0;
    const candidates = [shot("a"), shot("b")];
    assert.equal(await selectDocumentPhoto(candidates, {
        isCurrent: () => active,
        rankPhoto: () => { active = false; return { tier: 4, score: 80 }; },
        preparePhoto: async () => { attempts++; }
    }), null);
    assert.equal(attempts, 0);
    active = true;
    assert.equal(await selectDocumentPhoto(candidates, {
        isCurrent: () => active, rankPhoto: () => ({ tier: 4, score: 80 }),
        preparePhoto: async () => { attempts++; active = false; return picture("a"); }
    }), null);
    assert.equal(attempts, 1);
});

test("limita el número de candidatos y tolera fallo de un procesador sin otro resultado externo", async () => {
    const candidates = Array.from({ length: 10 }, (_, i) => shot(String(i))), calls = [];
    const result = await selectDocumentPhoto(candidates, {
        rankPhoto: () => ({ tier: 4, score: 80 }),
        preparePhoto: async source => { calls.push(source.name); throw Error("local"); }
    });
    assert.equal(result, null);
    assert.deepEqual(calls, ["0", "1", "2", "3"]);
});

test("la alternativa OCR selecciona su propio original y nunca devuelve lista una foto dudosa", async () => {
    const prepared = [], reviewed = [], released = [];
    const result = await selectDocumentPhoto([shot("a"), shot("b"), shot("c")], {
        side: "backImage", rankPhoto: (_candidate, { side }) => { assert.equal(side, "backImage"); return { tier: 4, score: 50 }; },
        preparePhoto: async (source, options) => { prepared.push(source.name); assert.equal(options.side, "backImage"); return picture(source.name); },
        onPrepared: candidate => released.push(candidate.source.name),
        reviewPhoto: async (result, { timeoutMs }) => {
            assert.ok(timeoutMs > 0 && timeoutMs <= documentOcrBudgetMs);
            assert.equal(released.length, prepared.length);
            reviewed.push(result.image.base64);
            return result.image.base64 === "opt-a" ? { ...result, status: "review", quality: { localLegibility: "review" } } :
                { ...result, quality: { localLegibility: "readable" } };
        }
    });
    assert.deepEqual(prepared, ["a", "b"]);
    assert.deepEqual(reviewed, ["opt-a", "opt-b"]);
    assert.equal(result.originalImage.base64, "original-b");
});

test("las alternativas comparten un solo presupuesto OCR y el agotamiento no promueve otras fotos sin leer", async () => {
    let time = 0; const calls = [];
    const result = await selectDocumentPhoto([shot("a"), shot("b"), shot("c")], {
        reviewBudgetMs: 12000, now: () => time, rankPhoto: () => ({ tier: 4, score: 50 }),
        preparePhoto: async source => picture(source.name),
        reviewPhoto: async (result, { timeoutMs }) => {
            calls.push(timeoutMs); time += timeoutMs;
            return { ...result, status: "review", quality: { localLegibility: "review" } };
        }
    });
    assert.deepEqual(calls, [8000, 4000]);
    assert.equal(result.status, "review");
    assert.equal(result.originalImage.base64, "original-a");
});

test("el plazo ampliado de 60 s deja 40 s a la mejor foto y conserva el límite global aun con más alternativas", async () => {
    for (const reviewBudgetMs of [undefined, 90000]) {
        let time = 0;
        const calls = [];
        const result = await selectDocumentPhoto([shot("a"), shot("b"), shot("c")], {
            reviewBudgetMs, now: () => time, rankPhoto: () => ({ tier: 4, score: 50 }),
            preparePhoto: async source => picture(source.name),
            reviewPhoto: async (result, { timeoutMs }) => {
                calls.push(timeoutMs); time += timeoutMs;
                return { ...result, status: "review", quality: { localLegibility: "review" } };
            }
        });
        assert.equal(documentOcrBudgetMs, 60000);
        assert.deepEqual(calls, [40000, 20000]);
        assert.equal(result.status, "review");
    }
});

test("desempate por legibilidad medida elige automáticamente la captura con mejor puntuación OCR local", async () => {
    const result = await selectDocumentPhoto([shot("media"), shot("mejor")], {
        rankPhoto: () => ({ tier: 3, score: 50 }),
        preparePhoto: async source => ({
            status: "review",
            image: { base64: `opt-${source.name}` },
            originalImage: { base64: `original-${source.name}` },
            quality: { failure: "unknown", sharpRegions: source.name === "mejor" ? 14 : 6 }
        }),
        reviewPhoto: async photo => ({
            ...photo,
            quality: {
                ...photo.quality,
                localLegibility: "review",
                localLegibilityScore: photo.image.base64 === "opt-mejor" ? 78 : 35
            }
        })
    });
    assert.equal(result.status, "review");
    assert.equal(result.originalImage.base64, "original-mejor");
});

test("un fotograma de video sin documento detectado no desplaza a tomas nativas ilegibles", async () => {
    const candidates = [shot("video-vacio", "video", 1920, 1080), shot("borrosa-1", "still"), shot("borrosa-2", "still")];
    const result = await selectDocumentPhoto(candidates, {
        rankPhoto: candidate => candidate.sourceType === "video" ? { tier: 2, score: 20 } : { tier: 1, score: -10 },
        preparePhoto: async (source, { sourceType }) => sourceType === "video"
            ? { status: "review", image: { base64: "opt-video" }, originalImage: { base64: "orig-video" },
                quality: { detected: false, failure: "unknown", focus: "unknown" } }
            : { status: "review", image: { base64: `opt-${source.name}` }, originalImage: { base64: `orig-${source.name}` },
                quality: { detected: true, failure: "unreadable", focus: "check" } },
        reviewPhoto: async photo => ({ ...photo, quality: { ...photo.quality, localLegibility: "review" } })
    });
    assert.equal(result.status, "review");
    assert.equal(result.quality.failure, "unreadable");
    assert.equal(result.quality.focus, "check");
    assert.equal(result.originalImage.base64, "orig-borrosa-1");
});

test("si solo hay fotogramas de video sin deteccion conserva revision incierta sin romper Safari", async () => {
    const result = await selectDocumentPhoto([shot("video-1", "video", 1280, 720)], {
        preparePhoto: async () => ({
            status: "review", image: { base64: "opt-v1" }, originalImage: { base64: "orig-v1" },
            quality: { detected: false, failure: "unknown", focus: "unknown" }
        }),
        reviewPhoto: async photo => ({ ...photo, quality: { ...photo.quality, localLegibility: "review" } })
    });
    assert.equal(result.status, "review");
    assert.equal(result.quality.failure, "unknown");
    assert.equal(result.originalImage.base64, "orig-v1");
});
