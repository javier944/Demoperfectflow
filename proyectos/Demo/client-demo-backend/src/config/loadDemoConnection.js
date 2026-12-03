// La configuración local se lee del .env; en hosting prevalece el entorno inyectado.
if (process.env.NODE_ENV !== "test") {
    try {
        process.loadEnvFile(new URL("../../.env", import.meta.url));
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
    }
}
