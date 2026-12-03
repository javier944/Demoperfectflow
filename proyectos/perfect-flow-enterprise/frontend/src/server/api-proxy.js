import { request as requestHttp } from "node:http";
import { request as requestHttps } from "node:https";
import { cloudRunHeaders } from "./cloudRunIdentity.js";

const requestHeaders = ["accept", "authorization", "content-type", "content-length"];
const responseHeaders = ["cache-control", "content-type", "content-length", "content-disposition", "retry-after", "x-request-id"];

export const isEnterpriseApi = pathname => pathname === "/api" || pathname.startsWith("/api/");

export function createEnterpriseApiProxy(backendUrl) {
    const backend = new URL(backendUrl);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(backend.hostname);
    if (backend.username || backend.password || backend.pathname !== "/" || backend.search || backend.hash ||
        (backend.protocol !== "https:" && (backend.protocol !== "http:" || !loopback))) {
        throw new Error("ENTERPRISE_BACKEND_URL debe indicar un origen HTTPS o HTTP de loopback.");
    }
    const requestUpstream = backend.protocol === "https:" ? requestHttps : requestHttp;

    return (req, res, url) => {
        const target = new URL(backend.origin);
        target.pathname = url.pathname;
        target.search = url.search;
        const fail = error => {
            console.error("ENTERPRISE_BACKEND_UNAVAILABLE", { path: url.pathname, code: error.code || error.name });
            if (res.headersSent) return res.destroy();
            res.writeHead(502, { "Content-Type": "application/json", "Cache-Control": "no-store" });
            return res.end(JSON.stringify({
                success: false,
                code: "ENTERPRISE_BACKEND_UNAVAILABLE",
                message: "El backend de Enterprise no está disponible."
            }));
        };

        cloudRunHeaders(target).then(headers => {
            if (res.destroyed) return;
            for (const name of requestHeaders) {
                if (req.headers[name] !== undefined) headers[name] = req.headers[name];
            }
            const upstream = requestUpstream(target, { method: req.method, headers, timeout: 120000 }, response => {
                const receivedHeaders = { "X-Content-Type-Options": "nosniff" };
                for (const name of responseHeaders) {
                    if (response.headers[name] !== undefined) receivedHeaders[name] = response.headers[name];
                }
                res.writeHead(response.statusCode || 502, receivedHeaders);
                response.on("error", fail);
                response.pipe(res);
            });
            upstream.on("timeout", () => upstream.destroy(new Error("Tiempo de espera agotado.")));
            upstream.on("error", fail);
            res.on("close", () => {
                if (!res.writableEnded) upstream.destroy();
            });
            req.pipe(upstream);
        }).catch(fail);
    };
}
