import WithdrawalProfile from "../../models/WithdrawalProfile.js";
import { createHash } from "node:crypto";
import DepositTransaction from "../../models/DepositTransaction.js";
import WithdrawalTransaction from "../../models/WithdrawalTransaction.js";

export const registrationSignalFields = { clientIp: "registrationIp" };
export const registrationSignalDateField = () => "registrationEvidenceAt";

/** Compara señales declaradas dentro del mismo comercio y periodo (registro, depósito y retiro). Nunca compara cuentas de otros comercios. */
export async function sharedDepositSignal({ clientId, websiteUsernameId, field, values, start, end = new Date(), mongoSession, model = DepositTransaction, profileModel = WithdrawalProfile, withdrawalModel = WithdrawalTransaction }) {
    if (!Object.hasOwn(registrationSignalFields, field)) throw new Error("Señal de depósito desconocida.");
    const distinct = [...new Set(values.filter(value => typeof value === "string" && value.length))].sort();
    if (!distinct.length) return { available: false, count: 0, profiles: [], fingerprint: null };
    const query = model.find({ clientId, websiteUsernameId: { $ne: websiteUsernameId }, [field]: { $in: distinct }, recordedAt: { $gte: start, $lte: end } })
        .select("websiteUsernameId").limit(10001);
    if (mongoSession) query.session(mongoSession);
    const rows = await query.lean();
    if (rows.length > 10000) throw Object.assign(new Error("El historial de coincidencias requiere un periodo menor."), { status: 503, code: "RISK_HISTORY_LIMIT" });
    const registrationField = registrationSignalFields[field];
    const registrations = profileModel.find({ clientId, websiteUsernameId: { $ne: websiteUsernameId },
        [registrationField]: { $in: distinct }, [registrationSignalDateField(field)]: { $gte: start, $lte: end } }).select("websiteUsernameId").limit(10001);
    if (mongoSession) registrations.session(mongoSession);
    const registered = await registrations.lean();
    if (registered.length > 10000) throw Object.assign(new Error("El historial de registro requiere un periodo menor."), { status: 503, code: "RISK_HISTORY_LIMIT" });
    let withdrawalRows = [];
    if (withdrawalModel && typeof withdrawalModel.find === "function") {
        const wQuery = withdrawalModel.find({
            clientId,
            websiteUsernameId: { $ne: websiteUsernameId },
            [field]: { $in: distinct },
            createdAt: { $gte: start, $lte: end }
        }).select("websiteUsernameId").limit(10001);
        if (mongoSession) wQuery.session(mongoSession);
        withdrawalRows = await wQuery.lean();
        if (withdrawalRows.length > 10000) throw Object.assign(new Error("El historial de retiros requiere un periodo menor."), { status: 503, code: "RISK_HISTORY_LIMIT" });
    }
    const profiles = [...new Set([...rows, ...registered, ...withdrawalRows].map(row => row.websiteUsernameId))].sort();
    const fingerprint = createHash("sha256").update(JSON.stringify([field, distinct, profiles])).digest("hex");
    return { available: true, count: profiles.length, profiles, fingerprint };
}