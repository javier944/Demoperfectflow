import mongoose from "mongoose";
import AccountVerification from "../models/AccountVerification.js";
import AccountVerificationSession from "../models/AccountVerificationSession.js";
import BillingEvent from "../models/BillingEvent.js";
import { getDateTimeParts } from "../utils/dateTime.js";

// Ejecutar primero sin --apply. No revierte facturas emitidas ni altera cuentas.
const apply = process.argv.includes("--apply");
const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
if (!uri) {
    throw new Error("Configura MONGODB_URI o MONGO_URI.");
}
await mongoose.connect(uri);
try {
    const now = getDateTimeParts();
    const rejected = await AccountVerification.find({
        status: "rejected",
        trackingCode: {
            $type: "string",
        },
    }).lean();
    let sessionCount = 0;

    for (const v of rejected) {
        const filter = {
            clientId: v.clientId,
            websiteUsernameId: v.websiteUsernameId,
            clabe: v.clabe,
            trackingCode: v.trackingCode,
            status: "pending",
        };
        const count = await AccountVerificationSession.countDocuments(filter);
        sessionCount += count;

        if (apply && count) {
            await AccountVerificationSession.updateMany(filter, {
                $set: {
                    status: "rejected",
                    completedDate: v.completedDate || now.date,
                    completedTime: v.completedTime || now.time,
                    updatedDate: now.date,
                    updatedTime: now.time,
                },
            });
        }
    }
    // Solo servicios importados del procesador, sin consulta al proveedor y sin factura emitida.
    const imported = await AccountVerification.find({
        source: "payment_processor",
        status: "verified",
        $or: [
            {
                trackingCode: null,
            },
            {
                trackingCode: {
                    $exists: false,
                },
            },
        ],
    })
        .select("_id clientId")
        .lean();
    let eventCount = 0;

    for (const v of imported) {
        const filter = {
            clientId: v.clientId,
            accountVerificationId: v._id,
            eventType: "bank_account_verification",
            status: "billable",
            billedDate: null,
            billedTime: null,
            billingKey: null,
        };
        const count = await BillingEvent.countDocuments(filter);
        eventCount += count;

        if (apply && count) {
            await BillingEvent.updateMany(filter, {
                $set: {
                    status: "non_billable",
                },
            });
        }
    }
    console.log(
        JSON.stringify(
            {
                mode: apply ? "APPLIED" : "DRY_RUN",
                sessionsToReject: sessionCount,
                unbilledProcessorEventsToMarkNonBillable: eventCount,
                warning: "Revisar por separado eventos ya facturados o con billingKey.",
            },
            null,
            2,
        ),
    );
} finally {
    await mongoose.disconnect();
}
