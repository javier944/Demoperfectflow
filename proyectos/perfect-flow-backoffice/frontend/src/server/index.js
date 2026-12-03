/** Sirve el panel compilado y reenvía las solicitudes al backend de Backoffice. */
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createBackofficeApiProxy } from "./apiProxy.js";

// El entorno inyectado por el hosting tiene prioridad sobre la configuración local.
try { process.loadEnvFile(new URL("../../.env", import.meta.url)); }
catch (error) { if (error.code !== "ENOENT") throw error; }
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const publicDirectory = path.join(root, "dist");
const port = Number(process.env.PORT || 8081);
const proxyBackofficeApi = createBackofficeApiProxy(process.env.BACKOFFICE_BACKEND_URL);
const types = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
};
createServer(async (req, res) => {
    if (await proxyBackofficeApi(req, res)) {
        return;
    }

    if (!["GET", "HEAD"].includes(req.method)) {
        res.writeHead(405).end();
        return;
    }

    let name;

    try {
        name = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    } catch {
        res.writeHead(400).end();

        return;
    }

    const candidate = path.resolve(publicDirectory, `.${name === "/" ? "/index.html" : name}`);

    if (!candidate.startsWith(publicDirectory + path.sep)) {
        res.writeHead(403).end();

        return;
    }

    try {
        const info = await stat(candidate);

        if (!info.isFile()) {
            throw new Error("NOT_A_FILE");
        }

        const content = await readFile(candidate);
        res.writeHead(200, {
            "Content-Type":
                types[path.extname(candidate).toLowerCase()] || "application/octet-stream",
            "Cache-Control": "public, max-age=300",
            "X-Content-Type-Options": "nosniff",
        });
        res.end(req.method === "HEAD" ? undefined : content);
    } catch {
        res.writeHead(404, {
            "Content-Type": "text/plain; charset=utf-8",
        }).end("No encontrado");
    }
}).listen(port, "0.0.0.0", () => {
    console.log(`Perfect Flow Backoffice web en 0.0.0.0:${port}`);
});
