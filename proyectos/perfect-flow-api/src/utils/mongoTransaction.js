import mongoose from "mongoose";
// No hay fallback a escrituras parciales: facturación y autorización son atómicas.

/**
 * Ejecuta la operación con el manejo de transacción y recuperación existente.
  */
export const inTransaction = async operation => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
        const session = await mongoose.startSession();
        try {
            let result;
            await session.withTransaction(async () => {
                result = await operation(session);
            }, {
                readPreference: "primary",
                readConcern: {
                    level: "snapshot"
                },
                writeConcern: {
                    w: "majority"
                }
            });
            return result;
        } catch (error) {
            if (error.code === 11000 && attempt < 2) {
                continue;
            }
            if (error.code === 20 || error.codeName === "IllegalOperation") {
                const transactionsRequiredError = new Error("La operación requiere una base de datos configurada para transacciones.");
                transactionsRequiredError.status = 503;
                transactionsRequiredError.code = "TRANSACTIONS_REQUIRED";
                throw transactionsRequiredError;
            }
            throw error;
        } finally {
            await session.endSession();
        }
    }
};
