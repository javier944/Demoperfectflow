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
/** Redirección opcional sólo para ensayos HTTPS en la red local. */
function localHttpsOrigin() {
    const value = process.env.DEMO_LOCAL_HTTPS_ORIGIN;
    if (!value) return null;
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
        url.pathname !== "/" || !/^(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/.test(url.hostname)) {
        throw new Error("DEMO_LOCAL_HTTPS_ORIGIN debe ser una dirección HTTPS privada.");
    }
    return url.origin;
}

function redirectLocalNetwork(req, res, origin) {
    if (!origin || req.socket.encrypted || ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress)) return false;
    res.setHeader("Cache-Control", "no-store");
    if (["GET", "HEAD"].includes(req.method)) {
        res.writeHead(302, { Location: origin + "/" });
        res.end();
        return true;
    }
    // No procesar credenciales ni operaciones del comercio sobre HTTP de la red local.
    res.writeHead(426, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ success: false, code: "DEMO_HTTPS_REQUIRED", message: "Abre el Demo desde la dirección HTTPS." }));
    return true;
}

module.exports = async (environment, argv) => {
    const production = argv.mode === "production";
    const mobileHttps = production ? null : localHttpsOrigin();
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
                    if (redirectLocalNetwork(req, res, mobileHttps)) return;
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
