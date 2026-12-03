import WithdrawalProfile from "../models/WithdrawalProfile.js";
import DepositTransaction from "../models/DepositTransaction.js";
import AccountVerification from "../models/AccountVerification.js";
import WithdrawalSession from "../models/WithdrawalSession.js";
import ProviderBillingAttempt from "../models/ProviderBillingAttempt.js";

const legacyProfileIndex = "clientId_1_webSiteId_1";
const currentProfileIndex = "clientId_1_websiteUsernameId_1";

function isUniqueProfileIndex(index, field) {
    const keys = Object.keys(index?.key || {});
    return index?.unique === true && !index.sparse && !index.partialFilterExpression &&
        keys.length === 2 && keys[0] === "clientId" && keys[1] === field &&
        index.key.clientId === 1 && index.key[field] === 1;
}

/** Retira el índice antiguo solo si la identidad vigente ya está protegida. */
export async function retireLegacyWithdrawalProfileIndex() {
    const collection = WithdrawalProfile.collection;
    const indexes = await collection.indexes();
    const legacy = indexes.find(index => index.name === legacyProfileIndex);
    if (!legacy) return false;

    const current = indexes.find(index => index.name === currentProfileIndex);
    if (!isUniqueProfileIndex(legacy, "webSiteId") || !isUniqueProfileIndex(current, "websiteUsernameId")) {
        throw new Error("CUSTOMER_PROFILE_INDEX_MIGRATION_REQUIRED: verifica el índice único de identidad antes de retirar webSiteId.");
    }
    const unmigrated = await collection.findOne({ webSiteId: { $exists: true } }, { projection: { _id: 1 } });
    if (unmigrated) {
        throw new Error("CUSTOMER_ID_MIGRATION_REQUIRED: migra los perfiles que todavía usan webSiteId.");
    }
    try {
        await collection.dropIndex(legacyProfileIndex);
        return true;
    } catch (error) {
        if (error.code === 27 || error.codeName === "IndexNotFound") return false;
        throw error;
    }
}

/** Antes de aceptar tráfico, comprueba si algún perfil u operación conserva el identificador anterior.
 * El filtro admite el campo histórico aunque ya no forme parte de los esquemas actuales.
 * @throws {Error} Requiere ejecutar la migración si existe al menos un documento pendiente.
 */
export async function assertCustomerIdentityMigrated() {
    const models = [WithdrawalProfile, DepositTransaction, AccountVerification, WithdrawalSession, ProviderBillingAttempt];
    for (const model of models) {
        const record = await model.findOne({
            webSiteId: {
                $exists: true
            }
        }).setOptions({
            strictQuery: false
        }).select("_id").lean();
        if (record) {
            throw new Error("CUSTOMER_ID_MIGRATION_REQUIRED: ejecuta src/maintenance/migrate-customer-identity.js con los servicios detenidos antes de iniciar esta versión.");
        }
    }
}
