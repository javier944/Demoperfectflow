/**
 * Configuración Webpack.
 * Mantiene las entradas, recursos, puertos y opciones de compilación del proyecto.
 */

/** Build del frontend estático servido por perfect-flow-api. */
const path = require("node:path");
const MiniCssExtractPlugin = require("mini-css-extract-plugin");
const fs = require("node:fs");
class CopyPublicFilesPlugin {
    /**
     * Registra las acciones del complemento de compilación de los portales.
     */
    apply(compiler) {
        const shared = path.join(__dirname, "public", "shared");
        compiler.hooks.thisCompilation.tap("CopyPublicFilesPlugin", (compilation) => {
            compilation.contextDependencies.add(shared);
            for (const folder of ["withdrawal", "account-verification"]) {
                compilation.fileDependencies.add(
                    path.join(__dirname, "public", folder, "index.html"),
                );
            }
        });
        compiler.hooks.afterEmit.tap("CopyPublicFilesPlugin", () => {
            for (const folder of ["withdrawal", "account-verification"]) {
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
        });
    }
}
module.exports = (_env, options) => ({
    mode: options.mode || "production",
    devtool: options.mode === "production" ? false : "source-map",
    entry: {
        withdrawal: ["./public/withdrawal/styles.css", "./public/withdrawal/index.js"],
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
        new MiniCssExtractPlugin({
            filename: "[name]/styles.css",
        }),
        new CopyPublicFilesPlugin(),
    ],
    stats: "errors-warnings",
});
