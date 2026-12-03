import { PORT } from "./config.js";
import { connectDatabase } from "./database.js";
import app from "./app.js";

/**
 * Prepara las dependencias necesarias y abre el servidor HTTP.
 */
const startServer = async () => {
    try {
        await connectDatabase();
        console.log("Base de datos conectada correctamente.");
        app.listen(PORT, "0.0.0.0", () => {
            console.log(`Landing API escuchando en el puerto ${PORT}.`);
        });
    } catch (error) {
        console.error("No se pudo iniciar la API de leads:", error);
        process.exitCode = 1;
    }
};
startServer();
