/** Credenciales sintéticas: reproducen el aprovisionamiento vigente sin leer .env. */
import { createHash } from "node:crypto";
import MerchantApiCredential from "../../src/models/MerchantApiCredential.js";
import ProcessorAuthorization from "../../src/models/ProcessorAuthorization.js";
export { MerchantApiCredential, ProcessorAuthorization };

/** Registra la clave de prueba como hash; el middleware de producción no se modifica. */
export const seedMerchant = (clientId, apiKey) =>
    MerchantApiCredential.create({
        clientId,
        keyHash: createHash("sha256").update(apiKey).digest("hex"),
        lastFour: apiKey.slice(-4),
        active: true,
        updatedBy: "isolated-test",
    });

/** Concede explícitamente un permiso de prueba; nunca equivale a una variable de entorno. */
export const authorizeProcessor = (clientId, paymentProcessor) =>
    ProcessorAuthorization.create({
        clientId,
        paymentProcessor,
        status: "active",
        reason: "Synthetic fixture",
        updatedBy: "isolated-test",
        history: [],
    });
