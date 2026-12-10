/**
 * Configuración Webpack.
 * Mantiene las entradas, recursos, puertos y opciones de compilación del proyecto.
 */

/** Build del frontend estático servido por perfect-flow-api. */
const path = require("node:path");
const MiniCssExtractPlugin = require("mini-css-extract-plugin");
const fs = require("node:fs");
const { writeOpenCVAsset } = require("./webpack.opencv.cjs");
const webpack = require("webpack");
const { engineAssetDirectory, writeDocumentOcrAssets } = require("./webpack.ocr.cjs");
const { livenessAssetDirectory, writeLivenessDetectorAssets } = require("./webpack.liveness.cjs");
class CopyPublicFilesPlugin {
    /**
     * Registra las acciones del complemento de compilación de los portales.
     */
    apply(compiler) {
        const shared = path.join(__dirname, "public", "shared");
        const livenessDetector = path.join(__dirname, "public", "liveness-detector");
        compiler.hooks.thisCompilation.tap("CopyPublicFilesPlugin", (compilation) => {
            compilation.contextDependencies.add(shared);
            compilation.contextDependencies.add(livenessDetector);
            for (const folder of ["withdrawal", "account-verification", "identity-liveness", "identity-session"]) {
                compilation.fileDependencies.add(
                    path.join(__dirname, "public", folder, "index.html"),
                );
            }
        });
        compiler.hooks.afterEmit.tap("CopyPublicFilesPlugin", () => {
            for (const folder of ["withdrawal", "account-verification", "identity-liveness", "identity-session"]) {
                const source = path.join(__dirname, "public", folder, "index.html");
                const output = path.join(__dirname, "public-build", folder, "index.html");
                fs.mkdirSync(path.dirname(output), {
                    recursive: true,
                });
                fs.copyFileSync(source, output);
            }
            fs.cpSync(shared, path.join(__dirname, "public-build", "shared"), {
                recursive: true,
            });
            writeOpenCVAsset(path.join(__dirname, "public-build", "shared"));
            writeDocumentOcrAssets(path.join(__dirname, "public-build", engineAssetDirectory));
            writeLivenessDetectorAssets(path.join(__dirname, "public-build", livenessAssetDirectory));
        });
    }
}
module.exports = (_env, options) => ({
    mode: options.mode || "production",
    devtool: options.mode === "production" ? false : "source-map",
    entry: {
        [engineAssetDirectory + "/engine"]: "./public/document-ocr/index.js",
        withdrawal: ["./public/withdrawal/styles.css", "./public/withdrawal/index.js"],
        "withdrawal-liveness": "./public/withdrawal-liveness/index.js",
        "identity-liveness": ["./public/identity-liveness/styles.css", "./public/identity-liveness/index.js"],
        "identity-session": ["./public/identity-session/styles.css", "./public/identity-session/index.js"],
        "account-verification": ["./public/account-verification/styles.css", "./public/account-verification/index.js"],
    },
    output: {
        path: path.resolve(__dirname, "public-build"),
        filename: "[name]/index.js",
        clean: true,
        publicPath: "auto",
    },
    module: {
        rules: [
            {
                test: /\.js$/,
                exclude: /node_modules/,
                use: "babel-loader",
            },
            {
                test: /\.css$/,
                use: [MiniCssExtractPlugin.loader, "css-loader", "postcss-loader"],
            },
            {
                test: /\.(png|jpe?g|svg|gif|webp|woff2?)$/i,
                type: "asset/resource",
            },
        ],
    },
    plugins: [
        // Adaptador local sólo para el constructor Worker del navegador de Tesseract.
        new webpack.NormalModuleReplacementPlugin(/^\.\/spawnWorker$/, resource => {
            if (path.resolve(resource.context) === path.dirname(require.resolve("tesseract.js/src/worker/browser/spawnWorker.js"))) {
                resource.request = path.resolve(__dirname, "public/document-ocr/spawnWorker.cjs");
            }
        }),
        new MiniCssExtractPlugin({
            filename: "[name]/styles.css",
        }),
        new CopyPublicFilesPlugin(),
    ],
    stats: "errors-warnings",
});
