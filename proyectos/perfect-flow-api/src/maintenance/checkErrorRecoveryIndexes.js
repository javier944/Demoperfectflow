import mongoose from "mongoose";
import ProviderBillingAttempt from "../models/ProviderBillingAttempt.js";
import AccountVerification from "../models/AccountVerification.js";

/**
 * Revisa duplicados antes de activar los índices nuevos de recuperación.
 * Solo lee la base indicada en MONGO_URI. No crea índices, no modifica documentos
 * y no elimina cargos anteriores. Imprime cantidades, nunca CLABEs o credenciales.
 */
const checkIndexes = async () => {
    if (!process.env.MONGO_URI) {
        throw new Error("MONGO_URI_NOT_CONFIGURED");
    }
    const connection = await mongoose
        .createConnection(process.env.MONGO_URI, {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 5000,
        })
        .asPromise();
    try {
        const readModel = (original) => {
            const schema = original.schema.clone();
            schema.set("autoIndex", false);
            schema.set("autoCreate", false);
            return connection.model(original.modelName, schema, original.collection.name);
        };
        const attempts = readModel(ProviderBillingAttempt);
        const verifications = readModel(AccountVerification);
        /** Cuenta grupos repetidos; no descarga ni imprime los documentos completos. */
        const duplicateGroups = async (model, match, fields) => {
            const rows = await model
                .aggregate(
                    [
                        {
                            $match: match,
                        },
                        {
                            $group: {
                                _id: fields,
                                count: {
                                    $sum: 1,
                                },
                            },
                        },
                        {
                            $match: {
                                count: {
                                    $gt: 1,
                                },
                            },
                        },
                        {
                            $count: "groups",
                        },
                    ],
                    {
                        maxTimeMS: 15000,
                    },
                )
                .exec();
            return rows[0]?.groups || 0;
        };
        const duplicateOperationKeys = await duplicateGroups(
            attempts,
            {
                operationKey: {
                    $type: "string",
                },
            },
            {
                clientId: "$clientId",
                operationKey: "$operationKey",
            },
        );
        const duplicateVerificationLinks = await duplicateGroups(
            verifications,
            {
                providerBillingAttemptId: {
                    $type: "string",
                },
            },
            {
                clientId: "$clientId",
                attemptId: "$providerBillingAttemptId",
            },
        );
        const repeatedHistoricalOperations = await duplicateGroups(
            attempts,
            {
                operationReference: {
                    $type: "string",
                    $ne: "",
                },
            },
            {
                clientId: "$clientId",
                websiteUsernameId: "$websiteUsernameId",
                source: "$source",
                operationReference: "$operationReference",
                clabe: "$clabe",
            },
        );
        const safeForNewUniqueIndexes =
            duplicateOperationKeys === 0 && duplicateVerificationLinks === 0;
        console.log({
            database: connection.name,
            duplicateOperationKeys,
            duplicateVerificationLinks,
            repeatedHistoricalOperations,
            safeForNewUniqueIndexes,
        });
        if (!safeForNewUniqueIndexes) {
            process.exitCode = 2;
        }
    } finally {
        await connection.close();
    }
};
checkIndexes().catch((error) => {
    console.error("INDEX_PREFLIGHT_FAILED", {
        code: error.code || error.name,
    });
    process.exitCode = 1;
});
