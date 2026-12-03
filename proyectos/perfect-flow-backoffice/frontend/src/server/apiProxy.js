import { request as requestHttp } from "node:http";
import { request as requestHttps } from "node:https";
import { cloudRunHeaders } from "./cloudRunIdentity.js";

const allowedRequestHeaders = ["accept", "authorization", "content-type", "content-length"];
const allowedResponseHeaders = [
    "content-type",
    "content-length",
    "content-disposition",
    "cache-control",
    "x-request-id",
    "retry-after",
];

const unavailable = (res) => {
    if (res.headersSent) {
        res.destroy();
        return;
    }
    res.writeHead(502, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
    });
    res.end(JSON.stringify({
        success: false,
        code: "BACKOFFICE_BACKEND_UNAVAILABLE",
        message: "El backend del Backoffice no está disponible temporalmente.",
    }));
};

/** Reenvía /api al backend privado sin sustituir el JWT administrativo del navegador. */
export function createBackofficeApiProxy(backendUrl = "http://127.0.0.1:4001") {
    const backend = new URL(backendUrl);
    const localHttp = backend.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(backend.hostname);
    if (backend.username || backend.password || backend.pathname !== "/" || backend.search || backend.hash ||
        (backend.protocol !== "https:" && !localHttp)) {
        throw new Error("BACKOFFICE_BACKEND_URL debe usar HTTPS o una dirección HTTP local.");
    }
    const request = backend.protocol === "https:" ? requestHttps : requestHttp;

    return async (req, res) => {
        let url;
        try {
            url = new URL(req.url, "http://localhost");
        } catch {
            return false;
        }
        if (!url.pathname.startsWith("/api/")) return false;

        const target = new URL(backend.origin);
        target.pathname = url.pathname;
        target.search = url.search;
        const headers = { Forwarded: "by=backoffice-web" };

        try {
            Object.assign(headers, await cloudRunHeaders(target));
        } catch {
            unavailable(res);
            return true;
        }
        if (req.aborted || res.destroyed) return true;

        for (const name of allowedRequestHeaders) {
            if (req.headers[name] !== undefined) headers[name] = req.headers[name];
        }

        const upstream = request(target, { method: req.method, headers, timeout: 30_000 }, response => {
            const responseHeaders = { "X-Content-Type-Options": "nosniff" };
            for (const name of allowedResponseHeaders) {
                if (response.headers[name] !== undefined) responseHeaders[name] = response.headers[name];
            }
            res.writeHead(response.statusCode || 502, responseHeaders);
            response.on("error", () => res.destroy());
            response.pipe(res);
        });
        upstream.on("timeout", () => upstream.destroy());
        upstream.on("error", () => unavailable(res));
        res.on("close", () => {
            if (!res.writableEnded) upstream.destroy();
        });
        req.pipe(upstream);
        return true;
    };
}
