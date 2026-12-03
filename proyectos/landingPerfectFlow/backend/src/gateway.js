import { createServer } from "node:http";
import "dotenv/config";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { cloudRunHeaders as getCloudRunHeaders } from "./services/cloudRunIdentity.js";
import { protectedFiles, isPublicFile } from "./config.js";

const apiRoutes = new Map([
    ["/leads", ["GET", "POST"]],
    ["/portal-api/login", ["POST"]],
    ["/portal-api/register", ["POST"]],
    ["/portal-api/logout", ["POST"]],
    ["/portal-api/me", ["GET", "HEAD"]],
    ["/api/health", ["GET", "HEAD"]],
]);
const bodyLimit = 16 * 1024;
const responseHeaders = [
    "content-type", "cache-control", "retry-after", "x-request-id", "content-security-policy",
    "cross-origin-opener-policy", "cross-origin-resource-policy", "referrer-policy",
    "strict-transport-security", "x-content-type-options", "x-frame-options",
];

function sendError(res, status, code, message) {
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
    });
    res.end(JSON.stringify({ success: false, code, message }));
}

export function createLandingGateway({ backendUrl, gatewayOrigin, publicOrigin = "https://perfectflowglobal.com", cloudRunHeaders }) {
    const backend = new URL(backendUrl);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(backend.hostname);
    if (backend.username || backend.password || backend.pathname !== "/" || backend.search || backend.hash ||
        !(backend.protocol === "https:" && backend.hostname.endsWith(".run.app") ||
        loopback && backend.protocol === "http:" && !process.env.K_SERVICE)) {
        throw new Error("LANDING_BACKEND_URL debe contener el origen de Cloud Run.");
    }
    const allowedOrigins = new Set([publicOrigin, "https://www.perfectflowglobal.com", gatewayOrigin].filter(Boolean));

    return createServer(async (req, res) => {
        const [pathname] = (req.url || "").split("?", 1);
        const methods = apiRoutes.get(pathname) ||
            ((isPublicFile(pathname) || protectedFiles.has(pathname.slice(1))) ? ["GET", "HEAD"] : null);
        if (!methods) return sendError(res, 404, "ROUTE_NOT_FOUND", "La ruta no existe.");
        if (!methods.includes(req.method)) {
            res.setHeader("Allow", methods.join(", "));
            return sendError(res, 405, "METHOD_NOT_ALLOWED", "Método no permitido.");
        }

        const origin = req.headers.origin;
        if (origin && !allowedOrigins.has(origin)) {
            return sendError(res, 403, "ORIGIN_NOT_ALLOWED", "Origen no permitido.");
        }
        if (req.method === "POST" && Number(req.headers["content-length"]) > bodyLimit) {
            return sendError(res, 413, "PAYLOAD_TOO_LARGE", "El contenido supera el tamaño permitido.");
        }

        const target = new URL(req.url, backend.origin);
        const headers = {};
        if (origin) headers.Origin = origin;
        if (req.headers.accept) headers.Accept = req.headers.accept;
        if (req.headers["content-type"]) headers["Content-Type"] = req.headers["content-type"];
        if (pathname === "/leads" && req.method === "GET" && req.headers.authorization) {
            headers.Authorization = req.headers.authorization;
        }
        const session = req.headers.cookie?.split(";").map(value => value.trim())
            .find(value => value.startsWith("pf_docs_session="));
        if (session) headers.Cookie = session;

        try {
            let body;
            if (req.method === "POST") {
                const chunks = [];
                let length = 0;
                for await (const chunk of req.iterator({ destroyOnReturn: false })) {
                    length += chunk.length;
                    if (length > bodyLimit) {
                        res.setHeader("Connection", "close");
                        return sendError(res, 413, "PAYLOAD_TOO_LARGE", "El contenido supera el tamaño permitido.");
                    }
                    chunks.push(chunk);
                }
                body = Buffer.concat(chunks);
            }
            const upstream = await fetch(target, {
                method: req.method,
                headers: { ...headers, ...await cloudRunHeaders(target) },
                body,
                redirect: "manual",
                signal: AbortSignal.timeout(25_000),
            });
            for (const name of responseHeaders) {
                const value = upstream.headers.get(name);
                if (value) res.setHeader(name, value);
            }
            const cookies = upstream.headers.getSetCookie().filter(cookie => cookie.startsWith("pf_docs_session="));
            if (cookies.length) res.setHeader("Set-Cookie", cookies);
            const location = upstream.headers.get("location");
            if (location === "/portal.html") res.setHeader("Location", location);
            res.writeHead(upstream.status);
            if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), res);
            else res.end();
        } catch (error) {
            if (res.headersSent) return res.destroy();
            console.error("LANDING_GATEWAY_UPSTREAM", { route: pathname, error: error.name });
            return sendError(res, 502, "LANDING_UNAVAILABLE", "No se pudo conectar con la landing. Intenta más tarde.");
        }
    });
}

if (require.main === module) {
    createLandingGateway({
        backendUrl: process.env.LANDING_BACKEND_URL,
        gatewayOrigin: process.env.LANDING_GATEWAY_ORIGIN,
        publicOrigin: process.env.LANDING_PUBLIC_ORIGIN,
        cloudRunHeaders: getCloudRunHeaders,
    }).listen(Number(process.env.PORT || 8080), "0.0.0.0");
}
