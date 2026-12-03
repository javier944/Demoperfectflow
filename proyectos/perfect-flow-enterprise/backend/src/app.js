import operationsRoutes from "./routes/operations.routes.js";
import { getHealth, notFound } from "./controllers/system.controller.js";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { FRONTEND_ORIGIN, LANDING_ORIGIN } from "./config/index.js";
import { randomUUID } from "node:crypto";
import { protectPage } from "./middlewares/auth.js";
import authRoutes from "./routes/auth.routes.js";
import usersRoutes from "./routes/users.routes.js";
import companiesRoutes from "./routes/companies.routes.js";
import enterpriseRoutes from "./routes/enterprise.routes.js";
import commercialInternalRoutes from "./routes/commercialInternal.routes.js";
import mfaEnrollmentRoutes from "./routes/mfaEnrollment.routes.js";
const app = express();
app.disable("x-powered-by");
app.use(helmet());
app.use(cors({
    origin: Array.from(FRONTEND_ORIGIN.split(",")).concat([LANDING_ORIGIN]).map(item => item.trim()),
    methods: ["GET", "POST", "PUT", "PATCH", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"]
}));
// Identifica cada solicitud para relacionar la respuesta con la auditoría y el puente.
app.use((req, res, next) => {
    req.requestId = randomUUID();
    res.set("X-Request-Id", req.requestId);
    res.set("Cache-Control", "no-store");
    next();
});
app.use(express.json({
    limit: "64kb"
}));
// El lector JSON rechaza la solicitud antes de autenticar o ejecutar el controlador.
app.use((error, req, res, next) => {
    // Esta frontera cubre únicamente la lectura del body, antes de las rutas.
    if (res.headersSent) {
        return next(error);
    }
    let status = 400;
    let code = "INVALID_JSON";
    let message = "El body no contiene un JSON válido.";
    if (error.type === "entity.too.large") {
        status = 413;
        code = "PAYLOAD_TOO_LARGE";
        message = "El body supera el tamaño permitido.";
    } else if (error.type === "charset.unsupported" || error.type === "encoding.unsupported") {
        status = 415;
        code = "UNSUPPORTED_ENCODING";
        message = "Usa JSON con codificación UTF-8.";
    } else if (error.type !== "entity.parse.failed" && error.type !== "request.aborted") {
        return next(error);
    }
    return res.status(status).json({
        success: false,
        code,
        message,
        data: null,
        requestId: req.requestId
    });
});
morgan.token("safe-path", req => req.path);
app.use(morgan(":method :safe-path :status :response-time ms"));
app.get("/api/health", getHealth);
app.use("/internal/commercial", commercialInternalRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/auth/mfa", mfaEnrollmentRoutes);
app.use("/api/users", usersRoutes);
app.use("/api/companies", companiesRoutes);
app.use("/api/enterprise", enterpriseRoutes);
app.use("/api", protectPage);
app.use(operationsRoutes);
app.use(notFound);
export default app;
