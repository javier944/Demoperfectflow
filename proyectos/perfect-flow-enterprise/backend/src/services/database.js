import { ADMIN_URI, SOURCE_URI, LANDING_URI } from "../config/index.js";
import { adminConnection, sourceConnection, landingConnection } from "../database/connections.js";
import { adminModels } from "../models/index.js";
import { forgetReportAccess, verifyReportAccess } from "./reportAccess.service.js";
import { initializeDeploymentRegistry, closeDeploymentPools } from "./merchantDeployment.service.js";

const reports = [
    {
        connection: sourceConnection,
        uri: SOURCE_URI,
        variable: "PERFECT_FLOW_GLOBAL_READONLY_MONGO_URI"
    },
    {
        connection: landingConnection,
        uri: LANDING_URI,
        variable: "LANDING_READONLY_MONGO_URI"
    }
].filter(report => report.uri);

const retryTimers = new Map();

/** Abre la fuente de lectura y verifica los permisos antes de aceptar consultas. */
async function connectReportDatabase({ connection, uri, variable }) {
    try {
        await connection.openUri(uri, {
            serverSelectionTimeoutMS: 5000,
            maxPoolSize: 5,
            autoIndex: false,
            autoCreate: false,
        });
        await verifyReportAccess(connection, variable);
        return true;
    } catch (error) {
        await connection.close().catch(closeError => console.error("DATABASE_CLOSE_ERROR", {
            type: closeError.name
        }));
        const temporarilyUnavailable = [
            "MongooseServerSelectionError", "MongoServerSelectionError", "MongoNetworkError", "MongoNetworkTimeoutError"
        ].includes(error.name);
        if (!temporarilyUnavailable) {
            throw error;
        }
        console.error("REPORT_SOURCE_UNAVAILABLE", { variable, type: error.name });
        return false;
    }
}

/** Reintenta conexiones ajenas sin suspender la aplicación empresarial. */
function retryReportDatabase(report) {
    const timer = setTimeout(async () => {
        try {
            if (!await connectReportDatabase(report) && retryTimers.has(report.connection)) {
                retryReportDatabase(report);
            }
        } catch (error) {
            console.error("REPORT_SOURCE_CONFIGURATION_ERROR", {
                variable: report.variable,
                type: error.name,
            });
        } finally {
            if (retryTimers.get(report.connection) === timer) {
                retryTimers.delete(report.connection);
            }
        }
    }, 30000);
    retryTimers.set(report.connection, timer);
    timer.unref();
}

/** Abre la base empresarial y prepara las fuentes externas habilitadas. */
export async function connectDatabases() {
    try {
        await adminConnection.openUri(ADMIN_URI, {
            serverSelectionTimeoutMS: 10000,
            maxPoolSize: 8,
        });
        await Promise.all(adminModels.map(model => model.init()));
        initializeDeploymentRegistry();
        const results = await Promise.allSettled(reports.map(connectReportDatabase));
        const failure = results.find(result => result.status === "rejected");
        if (failure) throw failure.reason;
        results.forEach((result, index) => {
            if (!result.value) retryReportDatabase(reports[index]);
        });
    } catch (error) {
        await closeDatabases().catch(closeError => console.error("DATABASE_CLOSE_ERROR", {
            type: closeError.name
        }));
        throw error;
    }
}

/** Libera los pools y cancela los reintentos al detener el servidor. */
export async function closeDatabases() {
    await closeDeploymentPools();
    for (const timer of retryTimers.values()) clearTimeout(timer);
    retryTimers.clear();
    for (const report of reports) forgetReportAccess(report.connection);
    const results = await Promise.allSettled([adminConnection.close(), sourceConnection.close(), landingConnection.close()]);
    const failure = results.find(result => result.status === "rejected");
    if (failure) throw failure.reason;
}

/** Devuelve una sesión para confirmar juntos los cierres y sus eventos. */
export const startAdminSession = () => adminConnection.startSession();
