/**
 * Referencia de transporte para el backend de un comercio.
 *
 * Nunca colocar API keys en un bundle del navegador. El ejemplo es texto
 * para mostrar y copiar en la documentación, no código ejecutado aquí.
 */
export const transportExample = `// BACKEND DEL COMERCIO · Node.js / Express
// La identidad legal sale de la sesión autenticada del jugador.
const perfectFlowUrl = process.env.PERFECT_FLOW_API_URL;

async function enviarAPerfectFlow(res, ruta, { method = "POST", body, idempotencyKey } = {}) {
  try {
    const headers = {
      "X-Client-Id": process.env.PERFECT_FLOW_CLIENT_ID,
      "X-API-Key": process.env.PERFECT_FLOW_API_KEY
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

    const upstream = await fetch(\`\${perfectFlowUrl}\${ruta}\`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(20000)
    });

    // Devolver el HTTP y JSON originales sin decidir canWithdraw
    // ni transformar 422/403 en una respuesta exitosa.
    const resultado = await upstream.json();

    if (resultado.requestId) {
      res.set("X-Request-Id", resultado.requestId);
    }

    return res.status(upstream.status).json(resultado);
  } catch (error) {
    // Un timeout NO demuestra que el proveedor rechazó la operación.
    // Reconcilia la referencia antes de repetir un POST bancario.
    console.error("PERFECT_FLOW_TRANSPORT_ERROR", {
      type: error.name,
      causeCode: error.cause?.code || null
    });

    return res.status(502).json({
      success: false,
      source: "client-transport",
      code: "UPSTREAM_UNCONFIRMED",
      message: "No fue posible confirmar la operación. Consulta su referencia."
    });
  }
}`;
