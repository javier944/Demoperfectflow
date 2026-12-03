import { startAuditSync } from "./services/auditSync.service.js";
import MfaEnrollment from "./models/MfaEnrollment.js";
import MfaChallenge from "./models/MfaChallenge.js";
import { validateConfiguration, PORT } from "./config/index.js";
import { connectDatabases, startReportDatabase, closeDatabases } from "./services/database.js";
import app from "./app.js";
try {
    validateConfiguration();
    await connectDatabases();
    await MfaEnrollment.createIndexes();
    await MfaChallenge.createIndexes();

    // Una sola cuenta superadmin por instancia/BD de Backoffice.

    const stopReportDatabase = startReportDatabase();
    const stopAuditSync = startAuditSync();
    const server = app.listen(PORT, "0.0.0.0", () => {
        console.log(`Perfect Flow Backoffice en 0.0.0.0:${PORT}`);
    });

    /**
     * Detiene los recursos o consultas que administra esta función.
     */
    const stop = () => {
        stopAuditSync();
        return server.close(async () => {
            await stopReportDatabase();
            await closeDatabases();
            process.exit(0);
        });
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
} catch (error) {
    console.error("BACKOFFICE_START_ERROR", error.message);
    process.exitCode = 1;
}
