import { startPldIdentityReconciliation } from "./services/pldReconciliation.service.js";
import "dotenv/config";
import ConnectionString from "mongodb-connection-string-url";
import { validarConfiguracionStp } from "./services/stpConfiguration.service.js";
import { startBankValidationTimeoutWorker } from "./services/bankValidationTimeout.service.js";
import { startVerificamexReconciliation } from "./services/verificamexReconciliation.service.js";
import { startCustomerRiskWorker } from "./services/risk/customerRisk.service.js";
import { assertCustomerIdentityMigrated, retireLegacyWithdrawalProfileIndex } from "./services/customerIdentityMigration.service.js";
import { startDepositRiskRecovery } from "./services/risk/depositRisk.service.js";
import "./models/ProcessEvent.js";
import { startStpReconciliation } from "./services/stpCep.service.js";
import "./models/StpCep.js";
import "./models/StpCallback.js";
import "./models/BankAccountControl.js";
import "./models/MerchantAction.js";
import "./models/StpPennyTest.js";
import "./models/DepositTransaction.js";
import "./models/MerchantRiskPolicy.js";
import "./models/WithdrawalTransaction.js";
import "./models/RiskAlert.js";
import mongoose from "mongoose";
import app from "./app.js";
import "./models/ProviderBillingAttempt.js";
import "./models/BillingEvent.js";
import "./models/AccountVerification.js";
import { startProviderBillingReconciliation } from "./services/bankBilling.service.js";
const PORT = Number(process.env.PORT || 4000);
try {
    if (process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID && !/^[A-Za-z0-9._:-]{1,120}$/.test(process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID)) throw new Error("PERFECT_FLOW_DEPLOYMENT_CLIENT_ID invalido.");
    const mongoUri = process.env.MONGO_URI;
    if (!mongoUri) throw new Error("Configura MONGO_URI en Perfect Flow API.");
    if (!new ConnectionString(mongoUri).pathname.slice(1)) {
        throw new Error("MONGO_URI debe indicar la base de datos operativa de Perfect Flow.");
    }
    const infrastructureSecret = process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET ||
        process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET || "";
    const billingSecret = process.env.PERFECT_FLOW_COMMERCIAL_BILLING_SECRET || "";
    if (infrastructureSecret.length < 32) {
        throw new Error("Configura PERFECT_FLOW_INFRASTRUCTURE_SECRET (mínimo 32 caracteres).");
    }
    if (billingSecret.length < 32) {
        throw new Error("Configura PERFECT_FLOW_COMMERCIAL_BILLING_SECRET (mínimo 32 caracteres).");
    }
    if (infrastructureSecret === billingSecret) {
        throw new Error("Usa claves distintas para facturación e infraestructura.");
    }
    if (!["true", "false", undefined].includes(process.env.STP_ENABLED)) {
        throw new Error("STP_ENABLED debe ser true o false.");
    }
    if (process.env.STP_ENABLED === "true") await validarConfiguracionStp();
    await mongoose.connect(mongoUri, {
        autoIndex: false
    });
    await mongoose.connection.db.command({
        ping: 1
    });
    await assertCustomerIdentityMigrated();
    // Inicializar todos los modelos cargados después de comprobar la migración, antes de recibir tráfico.
    for (const model of Object.values(mongoose.models)) await model.createIndexes();
    if (await retireLegacyWithdrawalProfileIndex()) {
        console.info("Índice legado de identidad retirado de los perfiles.");
    }
    const stopBilling = startProviderBillingReconciliation();
    const stopTimeout = startBankValidationTimeoutWorker();
    console.log("Database is connected");
    const server = app.listen(PORT, "0.0.0.0", () => {
        console.log(`Server listening on port ${server.address().port}`);
    });
    const stopStp = startStpReconciliation();
    const stopVerificamex = startVerificamexReconciliation();
    const stopPld = startPldIdentityReconciliation();
    const stopCustomerRisk = startCustomerRiskWorker();
    const stopDepositRisk = startDepositRiskRecovery();
    server.on("error", async error => {
        stopStp();
        stopVerificamex();
        stopPld();
        stopCustomerRisk();
        stopDepositRisk();
        stopTimeout();
        stopBilling();
        console.error(error.code === "EADDRINUSE" ? `El puerto ${PORT} está ocupado. Cierra la otra instancia del servidor.` : "No fue posible iniciar el servidor.");
        await mongoose.disconnect();
        process.exitCode = 1;
    });
    const stop = () => {
        stopStp();
        stopVerificamex();
        stopPld();
        stopCustomerRisk();
        stopDepositRisk();
        stopTimeout();
        stopBilling();
        server.close(async () => {
            await mongoose.disconnect();
            process.exit(0);
        });
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
} catch (error) {
    console.error("ARRANQUE_DETENIDO", error.message.replace(/mongodb(?:\+srv)?:\/\/[^\s]+/gi, "[URI protegida]"));
    process.exit(1);
}
