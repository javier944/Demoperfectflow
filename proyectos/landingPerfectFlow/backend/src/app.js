import { getHealth, serveProtectedDocument, notFound } from "./controllers/system.controller.js";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import path from "node:path";
import { existsSync } from "node:fs";
import leadsRoutes from "./routes/leads.routes.js";
import portalRoutes from "./routes/portal.routes.js";
import { FRONTEND_URL, protectedFiles, isPublicFile } from "./config.js";
import { randomUUID } from "node:crypto";
import { rateLimit } from "./middlewares/publicAccess.middleware.js";
const app = express();
const backendDirectory = path.resolve(__dirname, "..");

// Express entrega los archivos compilados cuando están disponibles.
const bundledFrontend = existsSync(path.join(backendDirectory, "public", "index.html"));
const publicFilesPath = path.resolve(backendDirectory, process.env.LANDING_DIST_PATH || (bundledFrontend ? "public" : "../frontend/dist"));
const allowedOrigins = new Set(["http://localhost:3001", "http://127.0.0.1:3001", "http://localhost:8080", "http://127.0.0.1:8080", ...FRONTEND_URL.split(",").map(origin => origin.trim())].filter(Boolean));
app.disable("x-powered-by");
app.set("query parser", "simple");
// La referencia de solicitud se declara sin interceptar las respuestas de los controladores.
app.use((req, res, next) => {
    res.locals.requestId = randomUUID();
    res.set({
        "X-Request-Id": res.locals.requestId,
        "Cache-Control": "no-store"
    });
    next();
});
// El origen se valida aquí con una respuesta directa; CORS solo añade las cabeceras permitidas.
app.use((req, res, next) => {
    const origin = req.get("Origin");
    if (origin && !allowedOrigins.has(origin)) {
        return res.status(403).json({
            success: false,
            code: "ORIGIN_NOT_ALLOWED",
            message: "Origen no permitido.",
            requestId: res.locals.requestId,
            source: "perfect-flow-landing"
        });
    }
    next();
});
app.use(helmet());
app.use(cors({
    origin: Array.from(allowedOrigins),
    credentials: true,
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"]
}));
app.use(["/api", "/leads"], rateLimit({
    maximum: 120
}));
app.use(express.json({
    limit: "16kb"
}));
// Únicamente traduce errores producidos por el parser, antes de ejecutar las rutas.
app.use((error, req, res, next) => {
    if (error.type === "entity.parse.failed") {
        return res.status(400).json({
            success: false,
            code: "INVALID_JSON",
            message: "El body no contiene un JSON válido.",
            requestId: res.locals.requestId,
            source: "perfect-flow-landing"
        });
    }
    if (error.type === "entity.too.large") {
        return res.status(413).json({
            success: false,
            code: "PAYLOAD_TOO_LARGE",
            message: "El body supera el tamaño permitido.",
            requestId: res.locals.requestId,
            source: "perfect-flow-landing"
        });
    }
    if (error.type === "charset.unsupported" || error.type === "encoding.unsupported") {
        return res.status(415).json({
            success: false,
            code: "UNSUPPORTED_ENCODING",
            message: "Usa JSON con codificación UTF-8.",
            requestId: res.locals.requestId,
            source: "perfect-flow-landing"
        });
    }
    return next(error);
});
app.get("/api/health", getHealth);
app.use("/leads", leadsRoutes);
app.use("/portal-api", portalRoutes);

// Nunca exponer los documentos y sus bundles a traves del middleware publico.
app.get([...protectedFiles].map(file => "/" + file), rateLimit({ maximum: 120 }));
app.get("/:file", serveProtectedDocument(publicFilesPath, protectedFiles));

const servePublicFile = express.static(publicFilesPath, {
    index: "index.html",
    setHeaders(res) {
        res.setHeader("Cache-Control", "no-store");
    }
});
app.use((req, res, next) => {
    if (!isPublicFile(req.path)) return next();
    return servePublicFile(req, res, next);
});
app.use(notFound);
console.log("Origenes CORS autorizados:", Array.from(allowedOrigins));
export default app;
