import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { cloudRunHeaders } from "../services/cloudRunIdentity.js";
import { readPublicDemoResetScope, resetPublicDemoData } from "../services/demoCustomerReset.service.js";

const error = (status, code, message) => Object.assign(new Error(message), { status, code });
const sessionRequired = () => error(401, "DEMO_PORTAL_REQUIRED", "Inicia sesión con una cuenta aprobada del portal.");
const invalidConfirmation = () => error(409, "DEMO_RESET_SCOPE_CHANGED", "Consulta de nuevo el alcance y confirma el reinicio.");

async function readPortalIdentity(req) {
    const cookie = req.get("Cookie") || "";
    const token = /^pf_docs_session=([\w.-]+)$/.exec(cookie)?.[1];
    if (!token) throw sessionRequired();
    const base = new URL(process.env.DEMO_PORTAL_API_URL || "http://127.0.0.1:3001");
    if (base.username || base.password || (base.protocol !== "https:" &&
        !(base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)))) {
        throw new Error("Invalid portal API URL");
    }
    const target = new URL("/portal-api/me", base);
    const response = await fetch(target, {
        headers: { Cookie: cookie, ...await cloudRunHeaders(target, process.env.DEMO_PORTAL_CLOUD_RUN_AUDIENCE) },
        redirect: "error", signal: AbortSignal.timeout(8000)
    });
    if (!response.headers.get("Content-Type")?.includes("application/json")) {
        console.error("DEMO_PORTAL_RESPONSE_INVALID", { service: target.hostname, route: target.pathname,
            status: response.status, requestId: req.requestId });
        throw new Error("Invalid portal identity response");
    }
    if ([401, 403].includes(response.status)) throw sessionRequired();
    const payload = await response.json();
    const identity = payload?.data;
    if (!response.ok || payload?.success !== true || payload.code !== "ACCESS_GRANTED" || identity?.status !== "approved" ||
        typeof identity.id !== "string" || !identity.id || typeof identity.email !== "string" || !identity.email) {
        throw new Error("Invalid portal identity response");
    }
    return { token, id: identity.id, email: identity.email };
}

function signScope(identity, scope, operationId, expiry) {
    return createHmac("sha256", identity.token)
        .update(JSON.stringify([identity.id, scope, operationId, expiry])).digest("hex");
}

function readOperationId(confirmation, identity, scope) {
    const match = /^([a-f0-9-]{36})\.(\d{13})\.([a-f0-9]{64})$/.exec(confirmation || "");
    if (!match || Number(match[2]) <= Date.now()) throw invalidConfirmation();
    const [, operationId, expiry, signature] = match;
    if (!timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(signScope(identity, scope, operationId, expiry), "hex"))) {
        throw invalidConfirmation();
    }
    return operationId;
}

function publicDemoReset(customer, execute) {
    return async (req, res) => {
        res.set("Cache-Control", "no-store");
        try {
            const identity = await readPortalIdentity(req);
            const clientId = req.perfectFlowClientId;
            const websiteUsernameId = customer ? req.body?.websiteUsernameId ?? req.query.websiteUsernameId ?? null : undefined;
            const scope = readPublicDemoResetScope(clientId, websiteUsernameId);
            if (!scope) throw error(403, "DEMO_LAB_RESET_DISABLED", "El cliente o el entorno no está autorizado para el reinicio público.");
            if (!execute) {
                const operationId = randomUUID();
                const expiry = String(Date.now() + 5 * 60 * 1000);
                const scopeToken = [operationId, expiry, signScope(identity, scope, operationId, expiry)].join(".");
                return res.json({ success: true, code: "DEMO_LAB_RESET_SCOPE",
                    data: { ...scope, scopeToken }, requestId: req.requestId });
            }
            if (customer ? req.body?.confirm !== true : req.body?.confirmation !== "REINICIAR PRUEBAS") {
                throw error(400, "DEMO_RESET_CONFIRM_REQUIRED", "Confirma el reinicio de los datos de prueba.");
            }
            const operationId = readOperationId(req.body?.scopeToken, identity, scope);
            const data = await resetPublicDemoData(clientId, websiteUsernameId, scope, {
                operationId, operatorId: identity.id, operatorEmail: identity.email, requestId: req.requestId
            });
            return res.json({ success: true, code: customer ? "DEMO_CUSTOMER_RESET" : "DEMO_LAB_RESET",
                data, requestId: req.requestId });
        } catch (failure) {
            const result = failure.code === 11000
                ? error(409, "DEMO_RESET_DATA_CONFLICT", "La base reportó un conflicto al guardar el reinicio. La transacción se canceló.")
                : failure.status ? failure
                    : error(503, "DEMO_RESET_UNAVAILABLE", "No se pudo confirmar el reinicio con Perfect Flow.");
            return res.status(result.status).json({ success: false, code: result.code,
                message: result.message, requestId: req.requestId });
        }
    };
}

export const getPublicDemoReset = customer => publicDemoReset(customer, false);
export const postPublicDemoReset = customer => publicDemoReset(customer, true);
