/** Ejemplo genérico de cómo iniciar un popup sin exponer la API key. */
export const popupExample = `// FRONTEND DEL CLIENTE
// Ejecuta esta función desde el clic del botón «Retirar».
async function abrirSesionDeRetiro() {
    // Abrir antes del await evita bloqueos del navegador.
    const ventana = window.open("about:blank", "perfectFlowRetiro", "width=520,height=740");

    if (!ventana) {
        alert("Permite abrir ventanas emergentes para continuar.");
        return;
    }

    ventana.document.title = "Preparando verificación";

    try {
        // El navegador se comunica con TU backend, nunca con la API key.
        const respuesta = await fetch("/client-api/withdrawals/session", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin"
        });

        const resultado = await respuesta.json();

        if (!respuesta.ok) {
            throw new Error(resultado.message || "No fue posible iniciar la sesión.");
        }

        // Acepta únicamente una URL HTTPS hacia tu dominio autorizado.
        const destino = new URL(resultado.withdrawalUrl);
        const dominiosPermitidos = ["api.tu-dominio.com"]; // Configura en tu aplicación.
        if (destino.protocol !== "https:" || !dominiosPermitidos.includes(destino.hostname)) {
            throw new Error("El destino del popup no está autorizado.");
        }

        ventana.location.replace(destino.href);
    } catch (error) {
        ventana.close();
        alert(error.message);
    }
}

// BACKEND DEL CLIENTE (Express). La identidad proviene de tu sesión.
// La API key se conserva exclusivamente en las variables del servidor.
app.post("/client-api/withdrawals/session", autenticarJugador, async (req, res) => {
    const respuesta = await fetch("https://api.tu-dominio.com/api/v1/withdrawals/session", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "X-Client-Id": process.env.PERFECT_FLOW_CLIENT_ID,
            "X-API-Key": process.env.PERFECT_FLOW_API_KEY
        },
        body: JSON.stringify({
            websiteUsernameId: req.jugador.id,
            customerName: req.jugador.nombreLegal
        })
    });

    const resultado = await respuesta.json();
    return res.status(respuesta.status).json(resultado);
});`;
export const bankPopupExample = popupExample
    .replaceAll('"/client-api/withdrawals/session"', '"/client-api/accounts/verification-session"')
    .replaceAll('"perfectFlowRetiro"', '"perfectFlowCuenta"')
    .replaceAll("resultado.withdrawalUrl", "resultado.verificationUrl")
    .replaceAll(
        '"https://api.tu-dominio.com/api/v1/withdrawals/session"',
        '"https://api.tu-dominio.com/api/v1/accounts/verification-session"',
    );
