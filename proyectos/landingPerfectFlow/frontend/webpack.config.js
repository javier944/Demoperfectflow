/**
 * Configuración Webpack.
 * Mantiene las entradas, recursos, puertos y opciones de compilación del proyecto.
 */
const path = require("path");
const fs = require("fs");
const { DefinePlugin } = require("webpack");
const HtmlWebpackPlugin = require("html-webpack-plugin");
const htmlPage = options => new HtmlWebpackPlugin({
    favicon: path.resolve(__dirname, "src/images/favicon.png"), ...options,
});
const { CleanWebpackPlugin } = require("clean-webpack-plugin");
const MiniCssExtractPlugin = require("mini-css-extract-plugin");

const protectedPaths = new Set([
    "/documentation.html",
    "/documentation.js",
    "/documentation.css",
]);
const relayFile = path.join(__dirname, "src/hosting/cpanel-relay.php");
const publicPages = ["index.html", "portal.html", "signup.html", "leads.html", "withdrawal-preview.html"];
const publicBundles = /^(?:main|portal|signup|leads|withdrawalPreview)\.(?:js|css|js\.LICENSE\.txt)$/;
const publicImages = /^(?:favicon\.png|[0-9a-f]{20}\.(?:png|svg|jpe?g|gif|mp4|webm|woff2?|eot|ttf|otf))$/;

/** Genera los archivos públicos de GoDaddy y deja los documentos en Cloud Run. */
class CpanelAssets {
    constructor(gatewayOrigin) {
        if (!/^https:\/\/landing-public-[a-z0-9-]+(?:\.[a-z0-9-]+)?\.run\.app$/.test(gatewayOrigin)) {
            throw new Error("LANDING_GATEWAY_URL debe indicar el origen HTTPS del gateway landing-public de Cloud Run.");
        }
        this.gatewayOrigin = gatewayOrigin;
    }

    apply(compiler) {
        compiler.hooks.thisCompilation.tap("CpanelAssets", compilation => {
            compilation.hooks.processAssets.tap({
                name: "CpanelAssets",
                stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_REPORT,
            }, () => {
                for (const { name, source } of compilation.getAssets()) {
                    if (publicPages.includes(name) || publicBundles.test(name) || publicImages.test(name)) {
                        compilation.emitAsset("cpanel/" + name, source);
                    }
                }
                const routes = {
                    "/leads": ["GET", "POST"],
                    "/api/health": ["GET", "HEAD"],
                    "/portal-api/login": ["POST"],
                    "/portal-api/register": ["POST"],
                    "/portal-api/logout": ["POST"],
                    "/portal-api/me": ["GET", "HEAD"],
                    ...Object.fromEntries(Array.from(protectedPaths, file => [file, ["GET", "HEAD"]])),
                };
                compilation.fileDependencies.add(relayFile);
                const relay = fs.readFileSync(relayFile, "utf8")
                    .replace("__LANDING_GATEWAY__", this.gatewayOrigin)
                    .replace("__ALLOWED_ROUTES__", JSON.stringify(routes));
                const patterns = Object.keys(routes).map(route => route.slice(1).replaceAll(".", "\\."));
                const htaccess = [
                    "RewriteEngine On",
                    "RewriteCond %{HTTP:Authorization} ^(.+)$",
                    "RewriteRule ^leads$ - [E=HTTP_AUTHORIZATION:%1]",
                    `RewriteRule ^(?:${patterns.join("|")})$ pf-cloud-relay.php [END]`,
                    "RewriteRule ^documentation - [R=404,L,NC]",
                ].join("\n") + "\n";
                const { RawSource } = compiler.webpack.sources;
                compilation.emitAsset("cpanel/pf-cloud-relay.php", new RawSource(relay));
                compilation.emitAsset("cpanel/.htaccess", new RawSource(htaccess));
            });
        });
    }
}

/**
 * Durante npm run dev, Webpack Dev Server compila en memoria.
 * Únicamente npm run build escribe archivos en dist/.
 * Ambos modos mantienen los mismos HTML y nombres de assets.
 */
module.exports = (env = {}, argv = {}) => {
    const isProduction = argv.mode === "production";
    const gatewayOrigin = String(process.env.LANDING_GATEWAY_URL || "").trim();
    const backend = new URL(process.env.LANDING_BACKEND_URL || "http://127.0.0.1:3001");
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(backend.hostname);
    if (backend.username || backend.password || backend.pathname !== "/" || backend.search || backend.hash ||
        (backend.protocol !== "https:" && (backend.protocol !== "http:" || !loopback))) {
        throw new Error("LANDING_BACKEND_URL debe indicar un origen HTTPS o HTTP de loopback.");
    }
    const publicApi = String(process.env.LEADS_API_URL || "").trim().replace(/\/+$/, "");
    if (publicApi) {
        const origin = new URL(publicApi);
        const localOrigin = ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
        if (origin.origin !== publicApi ||
            (origin.protocol !== "https:" && (origin.protocol !== "http:" || !localOrigin))) {
            throw new Error("LEADS_API_URL debe indicar un origen HTTPS o HTTP de loopback.");
        }
    }
    return {
        mode: isProduction ? "production" : "development",
        devtool: false,
        // No exponer fuentes en los bundles publicados.

        target: ["web", "es5"],
        entry: {
            main: "./src/index.js",
            leads: "./src/leads.js",
            portal: "./src/portal.js",
            signup: "./src/signup.js",
            documentation: "./src/documentation.js",
            withdrawalPreview: "./src/withdrawal-preview.js",
        },
        output: {
            path: path.resolve(__dirname, "dist"),
            filename: "[name].js",
            publicPath: "",
            clean: false,
        },
        // El backend conserva la autenticación. Webpack solamente sirve el frontend.
        devServer: {
            port: 8080,
            open: true,
            hot: true,
            static: false,
            historyApiFallback: false,
            devMiddleware: {
                writeToDisk: false,
            },
            proxy: [
                {
                    context: ["/portal-api", "/leads", "/api"],
                    target: backend.origin,
                    changeOrigin: true,
                },
            ],
            /**
             * Registra los middlewares de desarrollo manteniendo su orden y condiciones.
             */
            setupMiddlewares(middlewares, devServer) {
                // Proteger tanto el HTML como los bundles de documentación.
                // El control ocurre antes del middleware que entrega los assets.
                middlewares.unshift({
                    name: "enterprise-documentation-access",
                    /**
                     * Procesa la solicitud según las condiciones del middleware de desarrollo.
                     */
                    middleware: async (req, res, next) => {
                        const { pathname } = new URL(req.url, "http://localhost");
                        if (!protectedPaths.has(pathname)) {
                            return next();
                        }
                        try {
                            const response = await fetch(new URL("/portal-api/me", backend), {
                                redirect: "error",
                                headers: {
                                    Cookie: req.headers.cookie || "",
                                },
                                signal: AbortSignal.timeout(5000),
                            });
                            if (response.ok) {
                                return next();
                            }
                        } catch (error) {
                            console.error(
                                "No se pudo verificar el acceso de Enterprise:",
                                error.message,
                            );
                        }
                        res.setHeader("Cache-Control", "no-store");
                        if (pathname.endsWith(".html")) {
                            res.writeHead(302, {
                                Location: "/portal.html",
                            });
                            return res.end();
                        }
                        res.statusCode = 403;
                        return res.end("Acceso restringido.");
                    },
                });
                return middlewares;
            },
        },
        module: {
            rules: [
                {
                    test: /\.js$/,
                    exclude: /node_modules/,
                    // El paquete declara CommonJS para la configuración de Node,
                    // pero los archivos del navegador utilizan import/export.
                    type: "javascript/auto",
                    use: "babel-loader",
                },
                {
                    test: /\.css$/,
                    use: [
                        MiniCssExtractPlugin.loader,
                        {
                            loader: "css-loader",
                            options: {
                                importLoaders: 1,
                            },
                        },
                        "postcss-loader",
                    ],
                },
                {
                    test: /\.(png|svg|jpg|jpeg|gif|mp4|webm|woff2?|eot|ttf|otf)$/,
                    type: "asset/resource",
                },
            ],
        },
        plugins: Array.from(isProduction ? [new CleanWebpackPlugin()] : []).concat([
            new DefinePlugin({ __LANDING_PUBLIC_API_ORIGIN__: JSON.stringify(publicApi) }),
            ...(isProduction && gatewayOrigin ? [new CpanelAssets(gatewayOrigin)] : []),
            new MiniCssExtractPlugin({
                filename: "[name].css",
            }),
            htmlPage({
                template: "./src/withdrawal-preview.html",
                filename: "withdrawal-preview.html",
                chunks: ["withdrawalPreview"],
            }),
            htmlPage({
                template: "./src/index.html",
                filename: "index.html",
                chunks: ["main"],
            }),
            htmlPage({
                template: "./src/leads.html",
                filename: "leads.html",
                chunks: ["leads"],
            }),
            htmlPage({
                template: "./src/portal.html",
                filename: "portal.html",
                chunks: ["portal"],
            }),
            htmlPage({
                template: "./src/signup.html",
                filename: "signup.html",
                chunks: ["signup"],
            }),
            htmlPage({
                template: "./src/documentation.html",
                filename: "documentation.html",
                chunks: ["documentation"],
            }),
        ]),
    };
};
