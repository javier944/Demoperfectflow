import { requireReportSource } from "../services/reportAccess.service.js";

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
    schema.pre(["find", "findOne", "countDocuments", "distinct", "estimatedDocumentCount"], function checkSource() {
        requireReportSource(this.model.db);
    });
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
            requireReportSource(this.model().db);
        },
    );
};
