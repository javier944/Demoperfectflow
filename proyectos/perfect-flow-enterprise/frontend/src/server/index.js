/**
 * Sirve el frontend compilado y entrega /api al backend de Enterprise.
 */
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createEnterpriseApiProxy, isEnterpriseApi } from "./api-proxy.js";

// El entorno inyectado por el hosting tiene prioridad sobre la configuración local.
try { process.loadEnvFile(new URL("../../.env", import.meta.url)); }
catch (error) { if (error.code !== "ENOENT") throw error; }
const frontendDirectory = fileURLToPath(new URL("../..", import.meta.url));
const publicDirectory = path.join(frontendDirectory, "dist");
const indexFile = path.join(publicDirectory, "index.html");
const PORT = Number(process.env.PORT || process.env.FRONTEND_PORT || 8090);
const HOST = process.env.FRONTEND_HOST || "0.0.0.0";
const proxyApi = createEnterpriseApiProxy(process.env.ENTERPRISE_BACKEND_URL || "http://127.0.0.1:4010");
const contentTypes = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ico": "image/x-icon",
};
if (!(await stat(indexFile).catch(() => null))?.isFile()) {
    console.error("No existe frontend/dist/index.html. Ejecuta npm run build antes de npm start.");
    process.exit(1);
}
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
    console.error("FRONTEND_PORT debe ser un puerto válido.");
    process.exit(1);
}

/**
 * Envía la respuesta con el estado y los datos recibidos.
 */
const send = (res, status, message) => {
    res.writeHead(status, {
        "Content-Type": "text/plain; charset=utf-8",
    });
    res.end(message);
};
const server = createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");

    let url;
    try {
        url = new URL(req.url, "http://localhost");
    } catch {
        return send(res, 400, "Ruta inválida");
    }
    if (isEnterpriseApi(url.pathname)) {
        return proxyApi(req, res, url);
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
        res.setHeader("Allow", "GET, HEAD");

        return send(res, 405, "Método no permitido");
    }

    let urlPath;

    try {
        urlPath = decodeURIComponent(url.pathname);
    } catch {
        return send(res, 400, "Ruta inválida");
    }

    if (urlPath.includes("\0") || urlPath.includes("\\")) {
        return send(res, 400, "Ruta inválida");
    }

    const relativePath = urlPath.replace(/^\/+/, "");
    const requestedFile = path.resolve(publicDirectory, relativePath);

    if (
        requestedFile !== publicDirectory &&
        !requestedFile.startsWith(publicDirectory + path.sep)
    ) {
        return send(res, 403, "Acceso denegado");
    }

    let file = requestedFile;
    let details = await stat(file).catch(() => null);

    if (!details?.isFile()) {
        const acceptsHtml = (req.headers.accept || "").includes("text/html");

        if (urlPath === "/" || (acceptsHtml && !path.extname(relativePath))) {
            file = indexFile;
            details = await stat(file);
        } else {
            return send(res, 404, "Archivo no encontrado");
        }
    }

    res.writeHead(200, {
        "Content-Type":
            contentTypes[path.extname(file).toLowerCase()] || "application/octet-stream",
        "Content-Length": details.size,
        "Cache-Control":
            path.extname(file).toLowerCase() === ".html" ? "no-store" : "public, max-age=3600",
    });

    if (req.method === "HEAD") {
        return res.end();
    }

    const stream = createReadStream(file);
    stream.on("error", (error) => {
        console.error("STATIC_FILE_ERROR", {
            code: error.code,
        });
        res.destroy(error);
    });
    stream.pipe(res);
});
server.listen(PORT, HOST, () => {
    console.log(`Frontend Enterprise desde dist en http://${HOST}:${PORT}`);
});
