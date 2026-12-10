/**
 * Genera ejemplos listos para copiar en cURL, Node.js (fetch ES Modules) y JavaScript cliente
 * para cualquier endpoint del catálogo, además de las guías completas de Popup e Iframe.
 */

const SAMPLE_BASE_URL = "https://api.tu-dominio.com";

function resolveSamplePath(path) {
    return String(path || "")
        .replace(":sessionId", "8ed9e5e5-4b5a-4051-8dc2-5a17d18dd3ed")
        .replace(":trackingCode", "TRK-2026-0001")
        .replace(":verificationId", "507f1f77bcf86cd799439011")
        .replace(":websiteUsernameId", "demo-1001");
}

export function buildCurlSnippet(endpoint, headers, body) {
    const url = `${SAMPLE_BASE_URL}${resolveSamplePath(endpoint.path)}`;
    const lines = [`curl -X ${endpoint.method} "${url}" \\`];
    const headerEntries = Object.entries(headers || {});
    for (let i = 0; i < headerEntries.length; i += 1) {
        const [key, value] = headerEntries[i];
        const isLast = i === headerEntries.length - 1 && body === null;
        lines.push(`  -H "${key}: ${value}"${isLast ? "" : " \\"}`);
    }
    if (body !== null && endpoint.method !== "GET") {
        const json = JSON.stringify(body, null, 2).replaceAll("'", "'\\''");
        lines.push(`  -d '${json}'`);
    }
    return lines.join("\n");
}

export function buildNodeSnippet(endpoint, headers, body) {
    const url = `${SAMPLE_BASE_URL}${resolveSamplePath(endpoint.path)}`;
    const safeHeaders = {};
    for (const [key, value] of Object.entries(headers || {})) {
        if (key === "X-Client-Id") safeHeaders[key] = "__ENV_CLIENT_ID__";
        else if (key === "X-API-Key") safeHeaders[key] = "__ENV_API_KEY__";
        else if (key === "X-Backoffice-Secret") safeHeaders[key] = "__ENV_BO_SECRET__";
        else safeHeaders[key] = value;
    }

    const headersCode = JSON.stringify(safeHeaders, null, 8)
        .replace('"__ENV_CLIENT_ID__"', "process.env.PERFECT_FLOW_CLIENT_ID")
        .replace('"__ENV_API_KEY__"', "process.env.PERFECT_FLOW_API_KEY")
        .replace('"__ENV_BO_SECRET__"', "process.env.PERFECT_FLOW_INTERNAL_SECRET");

    const hasBody = body !== null && endpoint.method !== "GET";
    const bodyBlock = hasBody
        ? `\n    const payload = ${JSON.stringify(body, null, 4).replace(/\n/g, "\n    ")};\n`
        : "";

    return `// Backend Node.js (ES Modules con fetch nativo, sin dependencias extra)
export async function ejecutarOperacion() {${bodyBlock}
    const response = await fetch("${url}", {
        method: "${endpoint.method}",
        headers: ${headersCode},${hasBody ? "\n        body: JSON.stringify(payload)," : ""}
        signal: AbortSignal.timeout(20000)
    });

    const data = await response.json();
    if (!response.ok) {
        console.error("PERFECT_FLOW_ERROR", {
            status: response.status,
            code: data.code,
            requestId: data.requestId
        });
        return { ok: false, status: response.status, data };
    }

    return { ok: true, status: response.status, data };
}`;
}

export function buildJsClientSnippet(endpoint, body) {
    const clientRoute = resolveSamplePath(endpoint.path).replace(/^\/api\/v1\//, "/client-api/");
    const isPortalSession = endpoint.popup === true && endpoint.method === "POST";

    if (isPortalSession) {
        const urlField = endpoint.path.includes("withdrawals")
            ? "withdrawalUrl"
            : endpoint.path.includes("verification-session")
                ? "verificationUrl"
                : "data?.portalUrl || data?.withdrawalUrl";
        return `// Frontend JavaScript (tu sitio -> tu backend; NUNCA envíes X-API-Key aquí)
// Ejecuta esta función dentro del evento click del botón del usuario.
async function abrirSesionPerfectFlow() {
    // 1. Abre el popup antes del await para evitar el bloqueador del navegador.
    const popup = window.open("about:blank", "perfectFlowSession", "width=520,height=760");
    if (!popup) {
        alert("Permite ventanas emergentes para continuar.");
        return;
    }

    try {
        // 2. Tu backend agrega X-Client-Id, X-API-Key y gameIp del usuario.
        const response = await fetch("${clientRoute}", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(${JSON.stringify(body || {}, null, 8).replace(/\n/g, "\n            ")})
        });

        const payload = await response.json();
        if (!response.ok) {
            throw new Error(payload.message || "No fue posible abrir la sesión.");
        }

        const targetUrl = payload.${urlField};
        const parsed = new URL(targetUrl);
        if (parsed.protocol !== "https:" || parsed.hostname !== "api.tu-dominio.com") {
            throw new Error("Origen de portal no autorizado.");
        }

        popup.location.replace(parsed.href);
    } catch (error) {
        popup.close();
        alert(error.message);
    }
}`;
    }

    const hasBody = body !== null && endpoint.method !== "GET";
    return `// Frontend JavaScript (siempre pasa por tu propio backend autenticado)
// Tu servidor adjunta X-Client-Id, X-API-Key y gameIp (o registrationIp al alta) antes de llamar a Perfect Flow.
async function llamarDesdeCliente() {
    const response = await fetch("${clientRoute}", {
        method: "${endpoint.method}",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" }${
            hasBody
                ? `,\n        body: JSON.stringify(${JSON.stringify(body, null, 8).replace(/\n/g, "\n        ")})`
                : ""
        }
    });

    const data = await response.json();
    if (!response.ok) {
        throw new Error(data.message || "Operación rechazada por el servidor.");
    }
    return data;
}`;
}

export const SESSION_WINDOW_SNIPPETS = {
    popup: `// 1. FRONTEND: Popup seguro para cualquier sesión (KYC, KYC+PLD, Cuenta o Retiro)
const PERFECT_FLOW_ORIGIN = "https://api.tu-dominio.com";

export async function abrirPopupSesion({ endpointCliente, body, alFinalizar }) {
    // Abrir en el mismo gesto de clic evita que Chrome/Safari bloqueen el popup.
    const popup = window.open(
        "about:blank",
        "perfectFlowPortal",
        "width=520,height=760,menubar=no,toolbar=no,location=yes,status=no"
    );
    if (!popup) {
        throw new Error("Tu navegador bloqueó la ventana emergente. Permítela e intenta de nuevo.");
    }

    let sessionId = null;

    const onMessage = async (event) => {
        // Verifica SIEMPRE el origen exacto de Perfect Flow.
        if (event.origin !== PERFECT_FLOW_ORIGIN) return;
        const msg = event.data;
        if (!msg || typeof msg !== "object") return;
        if (msg.sessionId && sessionId && msg.sessionId !== sessionId) return;

        // Nunca apruebes solo por postMessage: confirma siempre el estado real desde tu backend.
        if (["completed", "approved", "review", "rejected", "closed"].includes(msg.status)) {
            window.removeEventListener("message", onMessage);
            await alFinalizar(sessionId);
        }
    };
    window.addEventListener("message", onMessage);

    try {
        const res = await fetch(endpointCliente, {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body || {})
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.message || "No fue posible crear la sesión.");

        sessionId = data.sessionId || data.data?.sessionId;
        const portalUrl = data.withdrawalUrl || data.verificationUrl || data.data?.portalUrl;
        const destino = new URL(portalUrl);
        if (destino.origin !== PERFECT_FLOW_ORIGIN) {
            throw new Error("URL de sesión fuera del dominio autorizado.");
        }

        popup.location.replace(destino.href);
    } catch (error) {
        window.removeEventListener("message", onMessage);
        popup.close();
        throw error;
    }
}`,
    iframe: `// 2. FRONTEND: Iframe embebido (requiere registrar tu origen en Enterprise > allowedOrigins)
const PERFECT_FLOW_ORIGIN = "https://api.tu-dominio.com";

export function montarIframeSesion({ contenedor, portalUrl, sessionId, alFinalizar }) {
    const destino = new URL(portalUrl);
    if (destino.origin !== PERFECT_FLOW_ORIGIN) {
        throw new Error("Origen no autorizado para incrustar sesión.");
    }

    contenedor.textContent = "";
    const iframe = document.createElement("iframe");
    iframe.src = destino.href;
    iframe.title = "Sesión segura de Perfect Flow";
    // Permiso de cámara indispensable para captura de INE y prueba de vida en vivo.
    iframe.setAttribute("allow", "camera; clipboard-write");
    iframe.style.width = "100%";
    iframe.style.minHeight = "680px";
    iframe.style.border = "0";
    iframe.style.borderRadius = "18px";

    const onMessage = async (event) => {
        if (event.origin !== PERFECT_FLOW_ORIGIN) return;
        if (!event.data || event.data.sessionId !== sessionId) return;
        if (["completed", "approved", "review", "rejected"].includes(event.data.status)) {
            window.removeEventListener("message", onMessage);
            // Consulta SIEMPRE el estado autoritativo en tu backend (GET).
            await alFinalizar(sessionId);
        }
    };

    window.addEventListener("message", onMessage);
    contenedor.appendChild(iframe);
    return () => {
        window.removeEventListener("message", onMessage);
        contenedor.textContent = "";
    };
}`,
    backend: `// 3. BACKEND (Express / ES Modules): adjunta gameIp obligatoria y reenvía sin alterar HTTP
export async function crearSesionRetiroCliente(req, res) {
    try {
        const gameIp = req.ip; // Con app.set("trust proxy", 1) detrás de tu balanceador o Cloudflare.

        const response = await fetch("https://api.tu-dominio.com/api/v1/withdrawals/session", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Client-Id": process.env.PERFECT_FLOW_CLIENT_ID,
                "X-API-Key": process.env.PERFECT_FLOW_API_KEY,
                "Idempotency-Key": req.body.idempotencyKey
            },
            body: JSON.stringify({
                websiteUsernameId: req.usuario.id,
                customerName: req.usuario.nombreLegal,
                withdrawalAmount: req.body.amount,
                currency: "MXN",
                paymentMethod: "bank_transfer",
                gameIp
            }),
            signal: AbortSignal.timeout(20000)
        });

        const payload = await response.json();
        return res.status(response.status).json(payload);
    } catch (error) {
        return res.status(502).json({
            success: false,
            code: "PERFECT_FLOW_UNREACHABLE",
            message: "No fue posible conectar con Perfect Flow.",
            source: "client-transport"
        });
    }
}`
};
