/**
 * Configuración Webpack.
 * Mantiene las entradas, recursos, puertos y opciones de compilación del proyecto.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import HtmlWebpackPlugin from "html-webpack-plugin";
import MiniCssExtractPlugin from "mini-css-extract-plugin";
import { createBackofficeApiProxy } from "./src/server/apiProxy.js";

const root = fileURLToPath(new URL(".", import.meta.url));
try { process.loadEnvFile(new URL(".env", import.meta.url)); } catch (error) { if (error.code !== "ENOENT") throw error; }
const htmlPage = options => new HtmlWebpackPlugin({
    favicon: path.resolve(root, "src/assets/favicon.png"), ...options,
});

export default (_env, argv = {}) => {
    const production = argv.mode === "production";
    return {
        entry: {
            "account-controls": "./src/pages/account-controls.js",
            "accounts": "./src/pages/accounts.js",
            "activity_by_client": "./src/pages/activity_by_client.js",
            "audit": "./src/pages/audit.js",
            "billing-account": "./src/pages/billing-account.js",
            "billing": "./src/pages/billing.js",
            "clients": "./src/pages/clients.js",
            "daily": "./src/pages/daily.js",
            "dashboard": "./src/pages/dashboard.js",
            "deposits": "./src/pages/deposits.js",
            "index": "./src/pages/index.js",
            "manual_verifications": "./src/pages/manual_verifications.js",
            "merchant-actions": "./src/pages/merchant-actions.js",
            "processors": "./src/pages/processors.js",
            "risk-rules": "./src/pages/risk-rules.js",
            "pld": "./src/pages/pld.js",
            "shared-clabes": "./src/pages/shared-clabes.js",
            "users": "./src/pages/users.js",
            "validations": "./src/pages/validations.js",
            "withdrawals": "./src/pages/withdrawals.js",
        },
        mode: production ? "production" : "development",
        devtool: production ? false : "eval-cheap-module-source-map",
        output: {
            path: path.resolve(root, production ? "dist" : "dev-public"),
            filename: "[name].[contenthash:8].js",
            publicPath: "auto",
            clean: true,
        },
        devServer: {
            static: false,
            port: Number(process.env.PORT || 8081),
            hot: true,
            open: true,
            historyApiFallback: true,
            setupMiddlewares(middlewares) {
                const proxyBackofficeApi = createBackofficeApiProxy(process.env.BACKOFFICE_BACKEND_URL);
                middlewares.unshift({
                    name: "backoffice-api",
                    middleware(req, res, next) {
                        proxyBackofficeApi(req, res).then(handled => {
                            if (!handled) next();
                        }, next);
                    },
                });
                return middlewares;
            },
            client: {
                overlay: true,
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
                    test: /\.(png|svg|jpe?g|webp|woff2?)$/i,
                    type: "asset/resource",
                },
            ],
        },
        plugins: [
            htmlPage({
                template: "./src/pages/account-controls.html",
                filename: "account-controls.html",
                chunks: ["account-controls"],
            }),
            htmlPage({
                template: "./src/pages/accounts.html",
                filename: "accounts.html",
                chunks: ["accounts"],
            }),
            htmlPage({
                template: "./src/pages/activity_by_client.html",
                filename: "activity_by_client.html",
                chunks: ["activity_by_client"],
            }),
            htmlPage({
                template: "./src/pages/audit.html",
                filename: "audit.html",
                chunks: ["audit"],
            }),
            htmlPage({
                template: "./src/pages/billing-account.html",
                filename: "billing-account.html",
                chunks: ["billing-account"],
            }),
            htmlPage({
                template: "./src/pages/billing.html",
                filename: "billing.html",
                chunks: ["billing"],
            }),
            htmlPage({
                template: "./src/pages/clients.html",
                filename: "clients.html",
                chunks: ["clients"],
            }),
            htmlPage({
                template: "./src/pages/daily.html",
                filename: "daily.html",
                chunks: ["daily"],
            }),
            htmlPage({
                template: "./src/pages/dashboard.html",
                filename: "dashboard.html",
                chunks: ["dashboard"],
            }),
            htmlPage({
                template: "./src/pages/deposits.html",
                filename: "deposits.html",
                chunks: ["deposits"],
            }),
            htmlPage({
                template: "./src/pages/index.html",
                filename: "index.html",
                chunks: ["index"],
            }),
            htmlPage({
                template: "./src/pages/manual_verifications.html",
                filename: "manual_verifications.html",
                chunks: ["manual_verifications"],
            }),
            htmlPage({
                template: "./src/pages/merchant-actions.html",
                filename: "merchant-actions.html",
                chunks: ["merchant-actions"],
            }),
            htmlPage({
                template: "./src/pages/processors.html",
                filename: "processors.html",
                chunks: ["processors"],
            }),
            htmlPage({ template: "./src/pages/pld.html", filename: "pld.html", chunks: ["pld"] }),
            htmlPage({
                template: "./src/pages/risk-rules.html",
                filename: "risk-rules.html",
                chunks: ["risk-rules"],
            }),
            htmlPage({
                template: "./src/pages/shared-clabes.html",
                filename: "shared-clabes.html",
                chunks: ["shared-clabes"],
            }),
            htmlPage({
                template: "./src/pages/users.html",
                filename: "users.html",
                chunks: ["users"],
            }),
            htmlPage({
                template: "./src/pages/validations.html",
                filename: "validations.html",
                chunks: ["validations"],
            }),
            htmlPage({
                template: "./src/pages/withdrawals.html",
                filename: "withdrawals.html",
                chunks: ["withdrawals"],
            }),
            new MiniCssExtractPlugin({
                filename: "[name].[contenthash:8].css",
            }),
        ],
    };
};
