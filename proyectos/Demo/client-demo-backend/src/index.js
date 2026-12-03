import "./config/loadDemoConnection.js";
import app from "./app.js";

/** Demo es el proyecto corporativo reservado al cliente 1. */
if (process.env.PERFECT_FLOW_CLIENT_ID !== "1") {
    console.error("Configura Demo desde Enterprise > Demo. Solo admite PERFECT_FLOW_CLIENT_ID=1.");
    process.exitCode = 1;
} else {
    const port = Number(process.env.PORT) || 3000;
    const server = app.listen(port, "0.0.0.0", () => console.log("Demo comercial en http://localhost:" + port));
    server.on("error", error => {
        console.error(error.code === "EADDRINUSE" ? "El puerto " + port + " está ocupado." : "No fue posible iniciar el demo.");
        process.exitCode = 1;
    });
}