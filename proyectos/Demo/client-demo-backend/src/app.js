import { showClientHome, showDemoHealth } from "./controllers/system.controller.js";
import { securityHeaders } from "./middlewares/http.middleware.js";
import express from "express";
import morgan from "morgan";
import path from "path";
import { fileURLToPath } from "url";
import cors from "cors";
import perfectFlowRoutes from "./routes/perfectFlow.routes.js";
const app = express();
app.disable("x-powered-by");
const proxyHops = Number(process.env.DEMO_TRUST_PROXY_HOPS || 0);
if (Number.isInteger(proxyHops) && proxyHops > 0 && proxyHops <= 3) app.set("trust proxy", proxyHops);
app.use(securityHeaders);
const filename = fileURLToPath(import.meta.url);
const dirname = path.dirname(filename);
const publicPath = path.join(dirname, "../public");
app.use(morgan("dev"));

// Los orígenes permitidos se fijan en la configuración privada del servidor.
const defaultOrigins = ["http://localhost:3000", "http://127.0.0.1:3000", "http://localhost:5500", "http://127.0.0.1:5500", "http://localhost:5501", "http://127.0.0.1:5501"];
const allowedOrigins = (process.env.CLIENT_DEMO_ORIGINS || defaultOrigins.join(",")).split(",").map(origin => origin.trim()).filter(Boolean);
app.use(cors({
    origin: allowedOrigins,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Idempotency-Key", "X-Demo-Context", "X-Demo-Scenario", "X-Demo-Portal", "X-Demo-Device-Id", "Authorization"]
}));
// Las fotos de OCR son como máximo 2 MB antes de Base64; el resto de las rutas conserva su límite.
app.use("/client-api/identity-services", express.json({ limit: "3mb", inflate: false }));
app.use(express.json({ limit: "100kb" }));
// Los fallos del lector JSON se resuelven antes de entrar a las operaciones del demo.
app.use((error, req, res, next) => {
    if (error.type === "entity.too.large") {
        let response = {
            success: false,
            code: "REQUEST_TOO_LARGE",
            message: "La solicitud excede el tamaño permitido."
        };
        if (res.locals?.demoTrace) {
            res.setHeader("Cache-Control", "no-store");
            response = {
                ...response,
                demoTrace: {
                    ...res.locals.demoTrace,
                    redacted: false
                }
            };
        }
        return res.status(413).json(response);
    }
    if (error.type === "entity.parse.failed") {
        let response = {
            success: false,
            code: "INVALID_JSON",
            message: "El cuerpo de la solicitud no contiene JSON válido."
        };
        if (res.locals?.demoTrace) {
            res.setHeader("Cache-Control", "no-store");
            response = {
                ...response,
                demoTrace: {
                    ...res.locals.demoTrace,
                    redacted: false
                }
            };
        }
        return res.status(400).json(response);
    }
    if (error.type === "charset.unsupported" || error.type === "encoding.unsupported") {
        let response = {
            success: false,
            code: "UNSUPPORTED_ENCODING",
            message: "Usa JSON con codificación UTF-8."
        };
        if (res.locals?.demoTrace) {
            res.setHeader("Cache-Control", "no-store");
            response = {
                ...response,
                demoTrace: {
                    ...res.locals.demoTrace,
                    redacted: false
                }
            };
        }
        return res.status(415).json(response);
    }
    return next(error);
});
app.get("/healthz", showDemoHealth);
app.use(express.static(publicPath));
app.use("/client-api", perfectFlowRoutes);
app.get("/", showClientHome(publicPath));
export default app;
