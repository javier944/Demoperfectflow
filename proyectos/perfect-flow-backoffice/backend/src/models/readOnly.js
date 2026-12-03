import { sourceConnection } from "../database/connections.js";

/**
 * Impide escrituras mediante los modelos de consulta. La cuenta de MongoDB debe
 * conservar el rol read: este complemento no reemplaza los permisos del servidor.
 * @param {import('mongoose').Schema} schema Esquema que solo se usará para leer.
 */
export const readOnly = schema => {
    schema.set("autoCreate", false);
    schema.set("autoIndex", false);
    schema.set("bufferCommands", false);
    const rejectWrite = () => {
        throw new Error("READ_ONLY_MODEL: esta conexión solo permite consultas.");
    };
    schema.pre(
        [
            "save",
            "insertMany",
            "bulkWrite",
            "updateOne",
            "updateMany",
            "replaceOne",
            "findOneAndUpdate",
            "findOneAndReplace",
            "findOneAndDelete",
            "deleteOne",
            "deleteMany",
        ],
        rejectWrite,
    );
    schema.pre(
        "aggregate",
        function preventOutputStages() {
            const containsWrite = stages => stages.some(stage => stage.$out ||
                stage.$merge ||
                stage.$facet && Object.values(stage.$facet).some(containsWrite) ||
                stage.$lookup?.pipeline && containsWrite(stage.$lookup.pipeline) ||
                stage.$unionWith?.pipeline && containsWrite(stage.$unionWith.pipeline));
            if (containsWrite(this.pipeline())) {
                rejectWrite();
            }
        },
    );
    schema.pre(["aggregate", "countDocuments", "distinct", "estimatedDocumentCount", "find", "findOne"], () => {
        if (sourceConnection.readyState === 1) return;

        const reportUnavailableError = new Error("La base de reportes de Perfect Flow API no está disponible temporalmente.");
        reportUnavailableError.status = 503;
        reportUnavailableError.code = "REPORT_DATABASE_UNAVAILABLE";
        throw reportUnavailableError;
    });
};
