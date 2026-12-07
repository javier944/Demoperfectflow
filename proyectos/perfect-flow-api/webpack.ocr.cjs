/** Recursos de OCR local fijados por package-lock, empaquetados sin CDN. */
const fs = require("node:fs");
const path = require("node:path");

const engineAssetDirectory = "shared/ocr";

function requirePackage(name, version) {
    const manifest = require.resolve(name + "/package.json");
    if (require(manifest).version !== version) throw new Error("OCR: verifica la versión de " + name);
    return path.dirname(manifest);
}

function writeDocumentOcrAssets(destination) {
    const tesseract = requirePackage("tesseract.js", "7.0.0");
    const core = requirePackage("tesseract.js-core", "7.0.0");
    const language = requirePackage("@tesseract.js-data/spa", "1.0.0");
    fs.mkdirSync(destination, { recursive: true });
    const assets = [
        [path.join(tesseract, "dist/worker.min.js"), "worker.min.js"],
        [path.join(tesseract, "dist/worker.min.js.LICENSE.txt"), "worker.min.js.LICENSE.txt"],
        [path.join(tesseract, "LICENSE.md"), "tesseract-LICENSE.txt"],
        [path.join(core, "LICENSE"), "tesseract-core-LICENSE.txt"],
        [path.join(language, "4.0.0_best_int/spa.traineddata.gz"), "spa.traineddata.gz"],
        [path.join(language, "README.md"), "spa-README.txt"],
    ];
    for (const base of ["tesseract-core-lstm", "tesseract-core-simd-lstm", "tesseract-core-relaxedsimd-lstm"]) {
        assets.push([path.join(core, base + ".wasm.js"), base + ".wasm.js"]);
    }
    for (const [origin, name] of assets) fs.copyFileSync(origin, path.join(destination, name));
    const dataManifest = require(path.join(language, "package.json"));
    fs.writeFileSync(path.join(destination, "spa-NOTICE.txt"),
        "Modelo español distribuido por @tesseract.js-data/spa@1.0.0 (4.0.0_best_int).\n" +
        "Licencia del paquete NPM: " + dataManifest.license + "\n" +
        "Repositorio: " + dataManifest.repository.url + "\n" +
        "Modelos originales de Tesseract: https://github.com/tesseract-ocr/tessdata_best (Apache-2.0).\n");
}

module.exports = { engineAssetDirectory, writeDocumentOcrAssets };
