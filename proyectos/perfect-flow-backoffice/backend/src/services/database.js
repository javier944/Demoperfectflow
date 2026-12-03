import mongoose from "mongoose";
import { ADMIN_URI, SOURCE_URI } from "../config/index.js";
import { adminConnection, sourceConnection } from "../database/connections.js";
import { adminModels } from "../models/index.js";

const reportReadActions = new Set([
    "changeStream", "collStats", "dbHash", "dbStats", "find", "indexStats", "killCursors",
    "listCollections", "listIndexes", "listSearchIndexes", "performRawDataOperations", "planCacheRead",
]);

/** Comprueba los permisos efectivos, incluidos los heredados de roles personalizados. */
const verifyReportPermissions = async database => {
    const { authInfo } = await database.command({ connectionStatus: 1, showPrivileges: true }, { timeoutMS: 10000 });
    const privileges = authInfo?.authenticatedUserPrivileges;
    if (!Array.isArray(privileges) ||
        !privileges.some(({ actions }) => Array.isArray(actions) && actions.includes("find")) ||
        privileges.some(({ resource, actions }) => resource?.db !== database.databaseName ||
            !Array.isArray(actions) || actions.some(action => !reportReadActions.has(action)))) {
        throw new Error("PERFECT_FLOW_READONLY_MONGO_URI debe usar un usuario de solo lectura limitado a la base de Perfect Flow API.");
    }
};

/** Inicializa las colecciones y los índices que pertenecen a Backoffice. */
export const connectDatabases = async () => {
    try {
        await adminConnection.openUri(ADMIN_URI, {
            serverSelectionTimeoutMS: 10000,
            maxPoolSize: 8
        });
        await Promise.all(adminModels.map(model => model.init()));
    } catch (error) {
        await adminConnection.close().catch(closeError => console.error("DATABASE_CLOSE_ERROR", {
            type: closeError.name
        }));
        throw error;
    }
};

const connectReportDatabase = async () => {
    const client = new mongoose.mongo.MongoClient(SOURCE_URI, {
        serverSelectionTimeoutMS: 5000,
        maxPoolSize: 8,
        readPreference: "secondaryPreferred"
    });
    try {
        const database = client.db();
        if (database.databaseName === adminConnection.name) {
            throw new Error("Backoffice y Perfect Flow API deben usar bases de datos con nombres distintos.");
        }
        await client.connect();
        await verifyReportPermissions(database);
        sourceConnection.setClient(client);
    } catch (error) {
        await client.close();
        throw error;
    }
};

/** Abre la fuente de reportes sin depender de ella para iniciar el acceso administrativo. */
export const startReportDatabase = () => {
    if (!SOURCE_URI) return async () => {};

    let pending;
    const connect = () => {
        if (pending || sourceConnection.getClient()) return;
        pending = connectReportDatabase()
            .catch(error => console.error("REPORT_DATABASE_UNAVAILABLE", {
                code: error.code || error.name,
                message: error.name === "Error" ? error.message : undefined
            }))
            .finally(() => { pending = undefined; });
    };
    const timer = setInterval(connect, 30000);
    timer.unref();
    connect();
    return async () => {
        clearInterval(timer);
        await pending;
    };
};

/** Libera ambos pools al detener el servidor. */
export const closeDatabases = async () => {
    const results = await Promise.allSettled([adminConnection.close(), sourceConnection.close()]);
    const failure = results.find(result => result.status === "rejected");
    if (failure) {
        throw failure.reason;
    }
};
