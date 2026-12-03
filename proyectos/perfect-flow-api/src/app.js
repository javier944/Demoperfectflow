import { uploadPldDocument } from "./controllers/pldDocument.controller.js";
import { authorizeWithdrawalPldPortal, saveWithdrawalPldDomicile } from "./controllers/withdrawalPldPortal.controller.js";
import { clientApiKey } from "./middlewares/clientApiKey.js";
import { requireKycCustomer } from "./middlewares/requireCustomer.js";
import { receiveVerificamexWebhook } from "./controllers/verificamexWebhook.controller.js";

import { captureProcessResult } from "./middlewares/processEvent.middleware.js";
import stpCallbacksRoutes from "./routes/stpCallbacks.routes.js";
import { normalizeCustomerIdentity } from "./middlewares/customerIdentity.middleware.js";
import { getHealth, getReadiness, showWithdrawalPortal, showAccountVerificationPortal, notFound } from "./controllers/system.controller.js";
import { securityHeaders, requireJsonBody, allowSessionFraming, allowWithdrawalCapture } from "./middlewares/http.middleware.js";
import express from "express";
import morgan from "morgan";
import path from "path";
import { fileURLToPath } from "url";
import { randomUUID } from "node:crypto";
import { rateLimit } from "./middlewares/rateLimit.js";
import integrationRoutes from "./routes/integration.routes.js";
import internalBackofficeRoutes from "./backoffice/internal.routes.js";
import commercialBillingRoutes from "./commercial/billing.routes.js";
import depositVerificationRoutes from "./routes/depositVerification.routes.js";
import withdrawalPortalRoutes from "./routes/withdrawalPortal.routes.js";
import { attachMerchantPldCustomer } from "./controllers/pld.controller.js";
import { requireInternalBackoffice } from "./backoffice/internalAuth.js";
import { enforceMerchantScope } from "./middlewares/merchantScope.middleware.js";
import { requireMerchantAction } from "./middlewares/merchantAction.middleware.js";
import accountVerificationPortalRoutes from "./routes/accountVerificationPortal.routes.js";
const app = express();
app.disable("x-powered-by");
app.use(securityHeaders);
const filename = fileURLToPath(import.meta.url);
const dirname = path.dirname(filename);

const publicDirectory = path.join(dirname, path.basename(dirname) === "build" ? "../public-build" : "../public");
const withdrawalPublic = path.join(publicDirectory, "withdrawal");
const accountVerificationPublic = path.join(publicDirectory, "account-verification");
const sharedPublic = path.join(publicDirectory, "shared");
// La referencia pública se declara aquí y cada controlador construye su respuesta.
app.use((req, res, next) => {
    req.requestId = randomUUID();
    res.locals.requestId = req.requestId;
    res.setHeader("X-Request-Id", req.requestId);
    res.setHeader("Cache-Control", "no-store");
    next();
});
// El webhook firmado debe conservar los bytes originales antes del parser JSON.
app.post("/webhooks/verificamex", express.raw({ type: "application/json", limit: "100kb", inflate: false }), receiveVerificamexWebhook);
// No capturar bodies ni respuestas privadas en la auditoría comercial.
app.use("/internal/installation", (req, res) => res.status(410).json({
    success: false, code: "INSTALLATION_MOVED_TO_ENTERPRISE",
    message: "La instalación se prepara desde Enterprise.", requestId: req.requestId, source: "perfect-flow"
}));
app.use(captureProcessResult);
// No registrar la URL íntegra de los popups: contiene un sessionId temporal.
morgan.token("safe-url", req => req.originalUrl.split("?")[0]
    .replace(/(\/(?:withdrawal|account-verification|withdrawal-api|account-verification-api)\/)[^/]+/g, "$1[session]")
    .replace(/(\/api\/v1\/customers\/)[^/]+/g, "$1[customer]")
    .replace(/(\/(?:kyc\/session|pld\/status|pld\/expedients|pld\/session)\/)[^/]+/g, "$1[private]"));
app.use(morgan(":remote-addr :method :safe-url :status :response-time ms"));
// Documento cifrado: autentica antes de aceptar un body de mayor tamaño, sin cambiar el limite de las otras rutas.
app.post("/api/v1/pld/documents", rateLimit({ limit: 20, windowMs: 60000 }), clientApiKey, express.json({ limit: "6mb", inflate: false }), requireJsonBody, normalizeCustomerIdentity, requireKycCustomer, uploadPldDocument);
app.post("/internal/backoffice/pld/expedients/:websiteUsernameId/documents", rateLimit({ limit: 20, windowMs: 60000 }), requireInternalBackoffice, enforceMerchantScope, requireMerchantAction, express.json({ limit: "6mb", inflate: false }), requireJsonBody, enforceMerchantScope, attachMerchantPldCustomer, uploadPldDocument);
app.post("/withdrawal-api/:sessionId/pld/domicile", rateLimit({ limit: 20, windowMs: 60000 }), authorizeWithdrawalPldPortal, express.json({ limit: "6mb", inflate: false }), requireJsonBody, saveWithdrawalPldDomicile);
app.use(express.json({
    limit: "100kb"
}));
// El parser puede fallar antes del controlador: este bloque solo atiende errores del body.
app.use((error, req, res, next) => {
    let status;
    let code;
    let message;
    if (error.type === "entity.parse.failed") {
        status = 400;
        code = "INVALID_JSON";
        message = "El cuerpo de la solicitud no contiene JSON válido.";
    } else if (error.type === "entity.too.large") {
        status = 413;
        code = "REQUEST_TOO_LARGE";
        message = "La solicitud excede el tamaño permitido.";
    } else if (error.type === "charset.unsupported" || error.type === "encoding.unsupported") {
        status = 415;
        code = "UNSUPPORTED_ENCODING";
        message = "Usa JSON con codificación UTF-8.";
    } else {
        return next(error);
    }
    const response = {
        success: false,
        code,
        message,
        requestId: req.requestId,
        source: "perfect-flow"
    };
    res.locals.processResult = response;
    return res.status(status).json(response);
});
// Una API JSON no debe interpretar un cuerpo de otro formato como objeto vacío.
app.use(requireJsonBody);
app.use(normalizeCustomerIdentity);
// Límite por proceso; las réplicas deben usar también control en el gateway.
app.use("/api/v1", rateLimit({
    limit: 120,
    windowMs: 60_000
}));
app.get("/", getHealth);
app.get("/health/ready", getReadiness);
app.use("/internal/backoffice", internalBackofficeRoutes);
app.use("/internal/commercial", commercialBillingRoutes);
app.use("/webhooks/stp", stpCallbacksRoutes);
app.use("/api/v1", integrationRoutes);
app.use("/api/v1", depositVerificationRoutes);
app.use("/withdrawal-api", withdrawalPortalRoutes);
app.use("/account-verification-api", accountVerificationPortalRoutes);
app.use("/portal-assets", express.static(sharedPublic));
// Los módulos ES de ambos portales resuelven sus importaciones relativas desde /shared/.
app.use("/shared", express.static(sharedPublic));
app.use("/withdrawal-assets", express.static(withdrawalPublic));
app.use("/account-verification-assets", express.static(accountVerificationPublic));
app.get("/withdrawal/:sessionId", allowSessionFraming, allowWithdrawalCapture, showWithdrawalPortal(withdrawalPublic));
app.get("/account-verification/:sessionId", allowSessionFraming, showAccountVerificationPortal(accountVerificationPublic));
app.use(notFound);
export default app;
