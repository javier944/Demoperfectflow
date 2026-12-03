/**
 * Conciliación de Match V3. SIN cambios por defecto.
 *
 * Uso:
 *   node --env-file=.env src/maintenance/reconcile-name-match-v3.js --client-id=1 --site-id=1001
 *   node --env-file=.env src/maintenance/reconcile-name-match-v3.js --client-id=1 --site-id=1001 --apply --confirm
 *
 * Exige un respaldo previo de MongoDB. Nunca consulta proveedores ni crea
 * billingEvents. Solamente actualiza las evidencias locales y el perfil.
 */
import mongoose from "mongoose";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import AccountVerification from "../models/AccountVerification.js";
import DepositTransaction from "../models/DepositTransaction.js";
import {
    evaluateStoredVerification,
    reevaluateWithdrawalNames,
} from "../services/withdrawalNameReevaluation.service.js";
const args = process.argv.slice(2);

/**
 * Lee la opción solicitada desde los argumentos de ejecución.
 */
const option = (name) => {
    return args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
};
const clientId = option("--client-id");
const websiteUsernameId = option("--site-id");
const limit = Number(option("--limit") || "100");
const apply = args.includes("--apply");
const confirm = args.includes("--confirm");
const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
if (!uri) {
    throw new Error(
        "Define MONGO_URI/MONGODB_URI en el entorno; no incluyas credenciales en el comando.",
    );
}
if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
    throw new Error("--limit debe ser 1 a 1000.");
}
if (apply && !confirm) {
    throw new Error("Para modificar datos se requieren --apply --confirm y respaldo previo.");
}
if (apply && (!clientId || !websiteUsernameId)) {
    throw new Error(
        "La aplicación requiere --client-id y --site-id. Concilia por comercio y jugador.",
    );
}
await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 10000,
});
try {
    const filter = Object.assign(
        {},
        clientId
            ? {
                  clientId,
              }
            : {},
        websiteUsernameId
            ? {
                  websiteUsernameId,
              }
            : {},
    );
    const profiles = await WithdrawalProfile.find(filter).limit(limit);
    const reports = [];
    for (const profile of profiles) {
        if (apply) {
            reports.push(
                Object.assign(
                    {},
                    {
                        clientId: profile.clientId,
                        websiteUsernameId: profile.websiteUsernameId,
                    },
                    await reevaluateWithdrawalNames({
                        clientId: profile.clientId,
                        websiteUsernameId: profile.websiteUsernameId,
                        profile,
                    }),
                ),
            );
            continue;
        }
        const verifications = await AccountVerification.find({
            clientId: profile.clientId,
            websiteUsernameId: profile.websiteUsernameId,
            status: {
                $in: ["verified", "review", "rejected"],
            },
        }).sort({
            createdAt: -1,
        });
        const inspected = new Set();
        for (const verification of verifications) {
            if (inspected.has(verification.clabe)) {
                continue;
            }
            inspected.add(verification.clabe);
            const deposit =
                verification.source === "payment_processor"
                    ? await DepositTransaction.findOne({
                          clientId: profile.clientId,
                          websiteUsernameId: profile.websiteUsernameId,
                          transactionId: verification.transactionId,
                      })
                    : null;
            const evaluated = evaluateStoredVerification(profile, verification, deposit);
            reports.push({
                clientId: profile.clientId,
                websiteUsernameId: profile.websiteUsernameId,
                clabeLast4: verification.clabe.slice(-4),
                currentStatus: verification.status,
                calculatedStatus: evaluated.status,
                nameDecision: evaluated.comparison.decision,
                evidenceReason: evaluated.reason,
                backofficeDecision: verification.decisionSource === "backoffice",
                // Es un informe; no promete que todas las transiciones sean aplicables.
                wouldReconsider:
                    verification.nameMatchReason === "missing_name" ||
                    verification.status === "review",
            });
        }
    }
    console.log(
        JSON.stringify(
            {
                mode: apply ? "APPLIED" : "DRY_RUN_READ_ONLY",
                profiles: profiles.length,
                report: reports,
            },
            null,
            2,
        ),
    );
} finally {
    await mongoose.disconnect();
}
