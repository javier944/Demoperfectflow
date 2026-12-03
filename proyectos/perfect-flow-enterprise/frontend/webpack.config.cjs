/**
 * Configuración Webpack.
 * Mantiene las entradas, recursos, puertos y opciones de compilación del proyecto.
 */

/**
 * Desarrollo: Webpack Dev Server sirve todo desde memoria (sin escribir dist).
 * Producción: `npm run build` crea frontend/dist para despliegue.
 */
const path = require("node:path");
try { process.loadEnvFile(path.resolve(__dirname, ".env")); } catch (error) { if (error.code !== "ENOENT") throw error; }
const HtmlWebpackPlugin = require("html-webpack-plugin");
const htmlPage = options => new HtmlWebpackPlugin({
    favicon: path.resolve(__dirname, "src/assets/favicon.png"), ...options,
});
const MiniCssExtractPlugin = require("mini-css-extract-plugin");
module.exports = async (_env, argv = {}) => {
    const { createEnterpriseApiProxy, isEnterpriseApi } = await import("./src/server/api-proxy.js");
    const proxyApi = createEnterpriseApiProxy(process.env.ENTERPRISE_BACKEND_URL || "http://127.0.0.1:4010");
    const production = argv.mode === "production";
    return {
        mode: production ? "production" : "development",
        entry: {
            "account-controls": "./src/pages/account-controls.js",
            "accounts": "./src/pages/accounts.js",
            "activity_by_client": "./src/pages/activity_by_client.js",
            "api-errors": "./src/pages/api-errors.js",
            "audit": "./src/pages/audit.js",
            "billing-summary": "./src/pages/billing-summary.js",
            "billing": "./src/pages/billing.js",
            "clients-summary": "./src/pages/clients-summary.js",
            "clients": "./src/pages/clients.js",
            "companies": "./src/pages/companies.js",
            "daily": "./src/pages/daily.js",
            "dashboard": "./src/pages/dashboard.js",
            "deposits": "./src/pages/deposits.js",
            "index": "./src/pages/index.js",
            "leads": "./src/pages/leads.js",
            "manual_verifications": "./src/pages/manual_verifications.js",
            "merchant-actions": "./src/pages/merchant-actions.js",
            "portal-access": "./src/pages/portal-access.js",
            "processors": "./src/pages/processors.js",
            "provisioning": "./src/pages/provisioning.js",
            "demo-installation": "./src/pages/demo-installation.js",
            "risk-rules": "./src/pages/risk-rules.js",
            "shared-clabes": "./src/pages/shared-clabes.js",
            "users": "./src/pages/users.js",
            "validation-providers": "./src/pages/validation-providers.js",
            "validations": "./src/pages/validations.js",
            "withdrawals": "./src/pages/withdrawals.js",
        },
        devtool: production ? false : "eval-cheap-module-source-map",
        output: {
            path: path.resolve(__dirname, "dist"),
            filename: production ? "[name].[contenthash:8].js" : "[name].js",
            publicPath: "auto",
            clean: true,
        },
        devServer: {
            // En desarrollo nunca exponemos un dist antiguo ni escribimos archivos.
            static: false,
            devMiddleware: {
                writeToDisk: false,
            },
            port: Number(process.env.PORT || 8090),
            open: false,
            historyApiFallback: true,
            setupMiddlewares(middlewares) {
                middlewares.unshift({
                    name: "enterprise-api",
                    middleware(req, res, next) {
                        const url = new URL(req.url, "http://localhost");
                        return isEnterpriseApi(url.pathname) ? proxyApi(req, res, url) : next();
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
                template: "./src/pages/api-errors.html",
                filename: "api-errors.html",
                chunks: ["api-errors"],
            }),
            htmlPage({
                template: "./src/pages/audit.html",
                filename: "audit.html",
                chunks: ["audit"],
            }),
            htmlPage({
                template: "./src/pages/billing-summary.html",
                filename: "billing-summary.html",
                chunks: ["billing-summary"],
            }),
            htmlPage({
                template: "./src/pages/billing.html",
                filename: "billing.html",
                chunks: ["billing"],
            }),
            htmlPage({
                template: "./src/pages/clients-summary.html",
                filename: "clients-summary.html",
                chunks: ["clients-summary"],
            }),
            htmlPage({
                template: "./src/pages/clients.html",
                filename: "clients.html",
                chunks: ["clients"],
            }),
            htmlPage({
                template: "./src/pages/companies.html",
                filename: "companies.html",
                chunks: ["companies"],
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
                template: "./src/pages/leads.html",
                filename: "leads.html",
                chunks: ["leads"],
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
                template: "./src/pages/portal-access.html",
                filename: "portal-access.html",
                chunks: ["portal-access"],
            }),
            htmlPage({
                template: "./src/pages/processors.html",
                filename: "processors.html",
                chunks: ["processors"],
            }),
            htmlPage({
                template: "./src/pages/demo-installation.html",
                filename: "demo-installation.html",
                chunks: ["demo-installation"],
            }),
            htmlPage({
                template: "./src/pages/provisioning.html",
                filename: "provisioning.html",
                chunks: ["provisioning"],
            }),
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
                template: "./src/pages/validation-providers.html",
                filename: "validation-providers.html",
                chunks: ["validation-providers"],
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
                filename: production ? "[name].[contenthash:8].css" : "[name].css",
            }),
        ],
    };
};
