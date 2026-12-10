import { request as requestHttp } from "node:http";
import { request as requestHttps } from "node:https";
import { cloudRunHeaders } from "./cloudRunIdentity.js";

const allowedRequestHeaders = [
    "accept", "authorization", "content-type", "content-length", "idempotency-key",
    "x-demo-context", "x-demo-scenario", "x-demo-portal"
];
const allowedResponseHeaders = [
    "content-type", "cache-control", "x-request-id", "retry-after", "x-demo-session", "set-cookie",
    "content-security-policy", "x-frame-options", "referrer-policy", "cross-origin-resource-policy", "permissions-policy"
];
const bankPortalPaths = /^\/(?:withdrawal|account-verification|withdrawal-api|account-verification-api|identity-liveness|identity-liveness-api|identity-session|kyc-session|identity-session-api|identity-session-assets|shared|portal-assets|withdrawal-assets|withdrawal-liveness-assets|identity-liveness-assets|account-verification-assets)\//;

function sendBackendUnavailable(res) {
    if (res.headersSent) {
        res.destroy();
        return;
    }
    res.writeHead(502, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ success: false, message: "El backend del Demo no está disponible." }));
}

export function createDemoApiProxy(backendUrl, configuredAudience) {
    if (!backendUrl) return null;
    const backend = new URL(backendUrl);
    if (backend.username || backend.password || (backend.protocol !== "https:" &&
        !(backend.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(backend.hostname)))) {
        throw new Error("DEMO_BACKEND_URL debe usar HTTPS o una dirección HTTP local.");
    }
    const request = backend.protocol === "https:" ? requestHttps : requestHttp;

    return async (req, res, url) => {
        const target = new URL(backend.origin);
        target.pathname = url.pathname;
        target.search = url.search;
        const headers = { Forwarded: "by=demo-frontend" };
        for (const name of allowedRequestHeaders) {
            if (req.headers[name] !== undefined) headers[name] = req.headers[name];
        }
        // Sólo el recurso OpenCV público admite compresión negociada, sin cambiar las API JSON.
        const openCVAsset = url.pathname === "/shared/opencv-5.0.0.js";
        if (openCVAsset && req.headers["accept-encoding"]) headers["accept-encoding"] = req.headers["accept-encoding"];
        const portalRoute = url.pathname.startsWith("/client-api/demo-lab/public/");
        if (url.pathname.startsWith("/client-api/")) {
            const session = /(?:^|;\s*)(pf_demo_session=[\w.-]+)(?=;|$)/.exec(req.headers.cookie || "")?.[1];
            if (session) headers.Cookie = session;
        }
        try {
            Object.assign(headers, await cloudRunHeaders(target, configuredAudience));
        } catch (error) {
            console.error("DEMO_BACKEND_IDENTITY_ERROR", { origin: target.origin, name: error.name });
            if (!res.destroyed) sendBackendUnavailable(res);
            return;
        }
        if (req.aborted || res.destroyed) return;

        const upstream = request(target, { method: req.method, headers, timeout: 130_000 }, response => {
            const responseHeaders = { "X-Content-Type-Options": "nosniff" };
            for (const name of allowedResponseHeaders) {
                if (name === "set-cookie" && !portalRoute) continue;
                if (response.headers[name] !== undefined) responseHeaders[name] = response.headers[name];
            }
            if (openCVAsset) {
                for (const name of ["content-encoding", "vary"]) {
                    if (response.headers[name] !== undefined) responseHeaders[name] = response.headers[name];
                }
            }
            res.writeHead(response.statusCode || 502, responseHeaders);
            response.on("error", () => res.destroy());
            response.pipe(res);
        });
        upstream.on("timeout", () => upstream.destroy());
        upstream.on("error", () => sendBackendUnavailable(res));
        res.on("close", () => { if (!res.writableEnded) upstream.destroy(); });
        req.pipe(upstream);
    };
}

/** Mantiene el mismo enrutamiento entre Webpack y el servidor de producción. */
export function createDemoRequestProxy(env = process.env) {
    const localBackend = env.K_SERVICE ? "" : "http://127.0.0.1:3000";
    const demo = createDemoApiProxy(env.DEMO_BACKEND_URL || localBackend, env.DEMO_BACKEND_CLOUD_RUN_AUDIENCE);
    const bankPortal = createDemoApiProxy(env.PERFECT_FLOW_PORTAL_BACKEND_URL, env.PERFECT_FLOW_PORTAL_CLOUD_RUN_AUDIENCE);

    return (req, res, url) => {
        if (url.pathname.startsWith("/client-api/")) {
            if (demo) return demo(req, res, url);
            res.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
            return res.end(JSON.stringify({ success: false, message: "El backend del Demo no está configurado." }));
        }
        if (bankPortal && bankPortalPaths.test(url.pathname)) return bankPortal(req, res, url);
        return null;
    };
}
