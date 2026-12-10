/**
 * Presentación de los contratos de la documentación.
 * Conserva los tipos JSON de los ejemplos de integración.
 */
export class GuideExamples {
    /** Completa marcadores preservando null, booleanos, números y CLABE como texto. */
    inject(value, context) {
        if (Object.prototype.toString.call(value) === "[object Array]")
            return value.map((item) => this.inject(item, context));
        if (value && typeof value === "object")
            return Object.fromEntries(
                Object.entries(value).map(([key, child]) => [key, this.inject(child, context)]),
            );
        if (typeof value !== "string") return value;
        const match = value.match(/^\{\{(\w+)\}\}$/);
        if (match && Object.hasOwn(context, match[1])) return context[match[1]];
        return value.replace(/\{\{(\w+)\}\}/g, (text, key) => context[key] ?? text);
    }

    /** Cabeceras de integración; los valores son marcadores, nunca credenciales del navegador. */
    headers(endpoint) {
        if (endpoint.id === "instalacion")
            return {
                "X-Backoffice-Secret": "SECRETO_DE_INFRAESTRUCTURA",
            };
        const headers = {
            "X-Client-Id": "TU_CLIENT_ID",
            "X-API-Key": "TU_API_KEY",
        };
        if (endpoint.method !== "GET") headers["Content-Type"] = "application/json";
        if (endpoint.id === "rfc") headers["Idempotency-Key"] = "rfc-operacion-001";
        if (endpoint.id === "retiro-iniciar") headers["Idempotency-Key"] = "retiro-operacion-001";
        if (endpoint.id === "sesion-kyc-crear") {
            headers["Idempotency-Key"] = `${endpoint.id}-001`;
        }
        return headers;
    }
}
