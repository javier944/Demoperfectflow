import "dotenv/config";
import express from "express";
import { fileURLToPath } from "node:url";
import { installationRoutes } from "../routes/installationSecrets.routes.js";
import { enableInstallationAccess } from "../middlewares/installationAccess.js";

/** Admite el primer uso incluso con .env vacío. No abre rutas financieras ni contacta a proveedores. */
function serveInstallation() {
    const api = fileURLToPath(new URL("../../", import.meta.url));
    const app = express();
    app.disable("x-powered-by");
    app.use("/internal/installation", installationRoutes());
    const port = Number(process.env.PORT || 4000);
    const server = app.listen(port, "127.0.0.1", () => {
        enableInstallationAccess(api);
        console.info(
            "Modo instalación en http://127.0.0.1:" +
                port +
                ". Al completar la configuración, reinicia para cargar la API operativa.",
        );
    });
    server.on("error", (error) => {
        console.error("No se pudo abrir el puerto de instalación:", error.code);
        process.exitCode = 1;
    });
}

serveInstallation();
