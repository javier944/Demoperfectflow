/**
 * Configuración Webpack.
 * Mantiene las entradas, recursos, puertos y opciones de compilación del proyecto.
 */
const path = require("node:path");
try { process.loadEnvFile(path.resolve(__dirname, ".env")); } catch (error) { if (error.code !== "ENOENT") throw error; }

const HtmlWebpackPlugin = require("html-webpack-plugin");
const htmlPage = options => new HtmlWebpackPlugin({
    favicon: path.resolve(__dirname, "src/assets/favicon.png"), ...options,
});
const MiniCssExtractPlugin = require("mini-css-extract-plugin");
module.exports = async (environment, argv) => {
    const production = argv.mode === "production";
    const { createDemoRequestProxy } = await import("./src/server/apiProxy.js");

    return {
        entry: "./src/index.js",
        output: {
            path: path.resolve(__dirname, "dist"),
            filename: production ? "js/[name].[contenthash:8].js" : "js/[name].js",
            publicPath: "",
            clean: true,
        },
        devtool: production ? "source-map" : "eval-source-map",
        mode: production ? "production" : "development",
        devServer: {
            host: "localhost",
            port: Number(process.env.PORT || 5501),
            hot: true,
            open: true,
            static: false,
            setupMiddlewares(middlewares) {
                const proxyRequest = createDemoRequestProxy();
                middlewares.unshift((req, res, next) => {
                    const url = new URL(req.url, "http://localhost");
                    const proxied = proxyRequest(req, res, url);
                    if (!proxied) return next();
                    return Promise.resolve(proxied).catch(next);
                });
                return middlewares;
            },
            client: {
                overlay: {
                    errors: true,
                    warnings: false,
                },
            },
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
                    use: [MiniCssExtractPlugin.loader, "css-loader"],
                },
                {
                    test: /\.(png|svg|jpe?g|gif|webp|woff2?|eot|ttf|otf)$/i,
                    type: "asset/resource",
                    generator: {
                        filename: "assets/[name][hash:8][ext]",
                    },
                },
            ],
        },
        plugins: [

            htmlPage({
                template: "./src/index.html",
                filename: "index.html",
                inject: "head",
                scriptLoading: "defer",
            }),
            new MiniCssExtractPlugin({
                filename: production ? "css/[name].[contenthash:8].css" : "css/[name].css",
            }),
        ],
        stats: "errors-warnings",
    };
};
