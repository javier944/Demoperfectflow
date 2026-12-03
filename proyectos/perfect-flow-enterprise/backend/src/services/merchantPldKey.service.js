import MerchantPldKey from "../models/MerchantPldKey.js";
import { randomSecret } from "./environmentFiles.service.js";
import { encryptBackofficeSecret, decryptBackofficeSecret } from "./backofficeSecrets.service.js";

/** La clave de cifrado no se rota con secretos de autorización: las evidencias históricas deben seguir accesibles. */
export async function getMerchantPldKey(clientId, environment, model = MerchantPldKey) {
    const scope = { clientId, environment };
    let row = await model.findOne(scope).lean();
    if (!row) {
        try {
            row = await model.findOneAndUpdate(scope, { $setOnInsert: { ...scope, encrypted: encryptBackofficeSecret(randomSecret()) } },
                { new: true, upsert: true, runValidators: true }).lean();
        } catch (error) {
            if (error.code !== 11000) throw error;
            row = await model.findOne(scope).lean();
        }
    }
    if (!row) throw new Error("No fue posible recuperar la clave de evidencia.");
    return decryptBackofficeSecret(row.encrypted);
}
