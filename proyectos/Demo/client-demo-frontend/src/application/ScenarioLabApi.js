import { redactDemoDetails } from "../utils/redactDemoDetails.js";

/**
 * Transporte exclusivo del laboratorio. Usa las rutas que ya existen en
 * client-demo-backend: nunca invoca proveedores ni endpoints de Backoffice.
 * Conserva HTTP y body REAL para diagnosticar los resultados.
 */
export default class ScenarioLabApi {
    constructor({ baseUrl, sessionContext, scenarioId, request = (...args) => fetch(...args) }) {
        this.send = request;
        this.baseUrl = baseUrl.replace(/\/+$/, "");

        this.sessionContext = sessionContext;
        this.scenarioId = scenarioId;
    }

    /**
     * Registra exactamente el HTTP y los datos devueltos por el backend.
     * Nunca convierte un rechazo bancario en una respuesta de éxito.
     */
    request = async ({ path, method = "GET", body, idempotencyKey = null, timeoutMs = 45000 }) => {
        const controller = new AbortController();
        const started = Date.now();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const headers = {};
        if (body !== undefined) headers["Content-Type"] = "application/json";
        const publicReset = path.startsWith("demo-lab/public/");
        if (publicReset) headers["X-Demo-Portal"] = "1";
        if (this.scenarioId) headers["X-Demo-Scenario"] = this.scenarioId;
        if (this.sessionContext) headers["X-Demo-Context"] = this.sessionContext;
        if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

        try {
            const response = await this.send(this.baseUrl + "/client-api/" + path, {
                method,
                cache: "no-store",
                headers,
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                signal: controller.signal,
            });
            const text = await response.text();
            let data = null;
            try {
                data = JSON.parse(text);
            } catch {
                data = { message: "El backend no devolvió JSON válido.", bodyType: "non_json" };
            }
            return {
                httpStatus: response.status,
                ok: response.ok && data?.success !== false && data?.bodyType !== "non_json",
                method,
                path: "/client-api/" + path.split("?")[0],
                elapsedMs: Date.now() - started,
                requestId: response.headers.get("X-Request-Id") || data?.requestId || null,
                request: redactDemoDetails(body === undefined ? null : body),
                response: redactDemoDetails(data),
                // El dato original se conserva solo en memoria para el reintento explícito.
                original: data,
            };
        } catch (error) {
            return {
                httpStatus: null,
                ok: false,
                method,
                path: "/client-api/" + path.split("?")[0],
                elapsedMs: Date.now() - started,
                requestId: null,
                request: redactDemoDetails(body === undefined ? null : body),
                response: null,
                transportError: error.name === "AbortError"
                    ? "No llegó una respuesta HTTP dentro del plazo. La operación puede seguir en proceso; consulta su referencia antes de repetirla."
                    : error.message,
            };
        } finally {
            clearTimeout(timer);
        }
    };
}
