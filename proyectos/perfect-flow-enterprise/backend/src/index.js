import MerchantDeployment from "./models/MerchantDeployment.js";
import MfaChallenge from "./models/MfaChallenge.js";
import { startClosingAuditRecovery } from "./services/billingAuditRecovery.service.js";
import { validateConfiguration, PORT } from "./config/index.js";
import { connectDatabases, closeDatabases } from "./services/database.js";
import app from "./app.js";
import { startMonthlyBilling } from "./services/monthlyBilling.service.js";
import MfaEnrollment from "./models/MfaEnrollment.js";
try {
    validateConfiguration();
    await connectDatabases();
    await Promise.all([MfaEnrollment.init(), MfaChallenge.init(), MerchantDeployment.init()]);
    const stopBilling = startMonthlyBilling();
    const stopAuditRecovery = startClosingAuditRecovery();
    const server = app.listen(PORT, "0.0.0.0", () => {
        console.log(`Perfect Flow Enterprise escuchando en el puerto ${PORT}.`);
    });

    /**
     * Detiene los recursos o consultas que administra esta función.
     */
    const stop = () => {
        stopBilling();
        stopAuditRecovery();
        server.close(async () => {
            await closeDatabases();
            process.exit(0);
        });
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
} catch (error) {
    console.error("ENTERPRISE_START_ERROR", error.message);
    process.exitCode = 1;
}
