import { createHash } from "node:crypto";
import BillingEvent from "../models/BillingEvent.js";
import RiskAlert from "../models/RiskAlert.js";
import PldIdentitySession from "../models/PldIdentitySession.js";
import { getDateTimeParts } from "../utils/dateTime.js";

export const PLD_BILLING_EVENT = "pld_identity_verification";

/** Una sesion confirmada por el proveedor produce un solo consumo; consultar no factura. */
export async function recordPldBilling(row, providerStatus) {
    if (!["FINISHED", "FAILED"].includes(providerStatus) || !row.providerId) return;
    const { date, time } = getDateTimeParts();
    await BillingEvent.updateOne({ clientId: row.clientId, eventType: PLD_BILLING_EVENT, referenceId: row.sessionId }, {
        $setOnInsert: { websiteUsernameId: row.websiteUsernameId, referenceType: "pld_identity_session", quantity: 1,
            status: "billable", verificationSource: "verificamex_v3", providerStatus, date, time, createdDate: date, createdTime: time }
    }, { upsert: true });
}

const messages = {
    pld_identity_review: "La identidad necesita revisi\u00f3n: el resultado recibido no permite confirmar todos los datos.",
    pld_identity_failed: "El proveedor no aprob\u00f3 la verificaci\u00f3n de identidad.",
    pld_identity_unavailable: "No fue posible confirmar la verificaci\u00f3n. Consulta el estado antes de repetirla.",
    pld_shared_identity: "Una identidad verificada coincide con otros perfiles del mismo comercio. Revisa las referencias."
};

/** Notificacion de identidad, no una decision bancaria. No contiene CURP, RFC ni documentos. */
export async function recordPldAlert(row, noticeType, relatedProfiles = [], mongoSession) {
    const message = messages[noticeType];
    if (!message) return;
    const fingerprint = createHash("sha256").update(JSON.stringify([row.clientId, row.sessionId, noticeType])).digest("hex");
    await RiskAlert.updateOne({ clientId: row.clientId, sessionId: row.sessionId, fingerprint }, {
        $setOnInsert: { websiteUsernameId: row.websiteUsernameId, customerName: row.customerName, operationType: "identity",
            noticeType, relatedProfiles, evidenceSource: "verificamex_v3", state: "open", evaluation: {
                status: "complete", action: noticeType === "pld_identity_unavailable" ? "notify" : "review", score: null,
                evaluatedAt: new Date(), customerMessage: message
            } }
    }, { upsert: true, ...(mongoSession ? { session: mongoSession } : {}) });
}

export async function alertSharedPldIdentity(row, curpDigest, mongoSession) {
    const query = PldIdentitySession.distinct("websiteUsernameId", { clientId: row.clientId, websiteUsernameId: { $ne: row.websiteUsernameId }, status: "verified", curpDigest });
    const related = await (mongoSession ? query.session(mongoSession) : query);
    if (related.length) await recordPldAlert(row, "pld_shared_identity", related.slice(0, 100), mongoSession);
}
