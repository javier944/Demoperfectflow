/** Verifica los privilegios efectivos de MongoDB antes de habilitar consultas de reportes. */
const readActions = new Set([
    "changeStream",
    "collStats",
    "dbHash",
    "dbStats",
    "find",
    "killCursors",
    "listCollections",
    "listIndexes",
    "listSearchIndexes",
    "performRawDataOperations",
    "planCacheRead",
]);

const verifiedConnections = new WeakSet();

export async function verifyReportAccess(connection, variable) {
    const { authInfo } = await connection.db.admin().command({
        connectionStatus: 1,
        showPrivileges: true
    });
    const privileges = authInfo?.authenticatedUserPrivileges || [];
    const canReadReports = privileges.some(({ resource, actions }) =>
        resource.db === connection.name && actions.includes("find")
    );
    const canAccessOtherData = privileges.some(({ resource, actions }) =>
        (resource.db !== connection.name && actions.includes("find")) ||
        actions.some(action => !readActions.has(action))
    );
    if (!canReadReports || canAccessOtherData) {
        throw new Error(variable + " requiere una cuenta con permisos de lectura limitados a la base de reportes.");
    }
    verifiedConnections.add(connection);
}

export const forgetReportAccess = connection => verifiedConnections.delete(connection);

export const reportSourceReady = connection =>
    connection.readyState === 1 && verifiedConnections.has(connection);

export function requireReportSource(connection) {
    if (reportSourceReady(connection)) return;

    const error = new Error("La fuente de datos del reporte no está disponible.");
    error.status = 503;
    error.code = "REPORT_SOURCE_UNAVAILABLE";
    throw error;
}
