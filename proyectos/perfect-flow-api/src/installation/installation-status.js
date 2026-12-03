import "dotenv/config";
/** Consulta por HTTP el estado guardado por la API local, sin mostrar cabeceras privadas. */
const key =
    process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET ||
    process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET;
try {
    if (!key) throw new Error("Falta configurar la clave global.");
    const url = new URL(
        "/internal/backoffice/installation/status",
        "http://127.0.0.1:" + (process.env.PORT || 4000),
    );
    const response = await fetch(url, {
        headers: { "X-Backoffice-Secret": key },
        redirect: "error",
        signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    console.log(JSON.stringify(await response.json(), null, 2));
} catch (error) {
    console.error("Estado no disponible:", error.message);
    process.exitCode = 1;
}
