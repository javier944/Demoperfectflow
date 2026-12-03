import AccountVerification from "../models/source/AccountVerification.js";
import AccountVerificationSession from "../models/source/AccountVerificationSession.js";
import ProviderBillingAttempt from "../models/source/ProviderBillingAttempt.js";
import { manualVerificationOrigins } from "./reportFilters.service.js";
import { reportMidnight } from "../utils/ReportDateRange.js";

const nonEmptyText = { $type: "string", $ne: "" };
const failedAttempt = [
    { status: "failed" },
    { status: "uncertain", errorCode: nonEmptyText },
    { billingState: "not_billable", errorCode: nonEmptyText }
];
const validateProcess = "POST /accounts/validation";
const verifySessionProcess = "POST /:sessionId/verify-clabe";

/** Compara referencias presentes dentro del comercio y jugador de la fila. */
function referenceMatches(field, variable) {
    const value = "$$" + variable;
    return {
        $and: [
            { $ne: [{ $ifNull: [value, ""] }, ""] },
            { $eq: [field, value] }
        ]
    };
}

function relatedRecord(model, alias, variables, reference, match = {}) {
    return {
        $lookup: {
            from: model.collection.name,
            let: { merchant: "$clientId", player: "$websiteUsernameId", ...variables },
            pipeline: [{
                $match: {
                    ...match,
                    $expr: {
                        $and: [
                            { $eq: ["$clientId", "$$merchant"] },
                            { $eq: ["$websiteUsernameId", "$$player"] },
                            reference
                        ]
                    }
                }
            }, { $limit: 1 }],
            as: alias
        }
    };
}

const notRepresented = alias => ({ $match: { [alias + ".0"]: { $exists: false } } });
const verificationMatch = { $or: manualVerificationOrigins };

/** Los intentos fallidos sin AccountVerification conservan su origen y su referencia real. */
function providerFailureStages(scope, dateRange) {
    return [
        {
            $match: {
                ...scope,
                date: dateRange,
                source: { $in: ["manual", "external_validation"] },
                $or: failedAttempt
            }
        },
        relatedRecord(AccountVerification, "verification", {
            record: "$verificationId", attempt: "$id", tracking: "$trackingCode", clabe: "$clabe"
        }, {
            $or: [
                referenceMatches("$_id", "record"),
                referenceMatches("$providerBillingAttemptId", "attempt"),
                { $and: [referenceMatches("$trackingCode", "tracking"), referenceMatches("$clabe", "clabe")] }
            ]
        }, verificationMatch),
        notRepresented("verification"),
        {
            $set: {
                status: "error",
                recordType: "provider_attempt",
                createdDate: "$date",
                createdTime: "$time",
                completedDate: "$errorDate",
                completedTime: "$errorTime"
            }
        }
    ];
}

/** El último fallo guardado en una sesión cubre errores anteriores a la verificación. */
function sessionFailureStages(scope, dateRange) {
    return [
        {
            $match: {
                ...scope,
                linkedVerificationId: null,
                lastErrorCode: nonEmptyText,
                $or: [{ createdDate: dateRange }, { createdDate: null, lastErrorDate: dateRange }]
            }
        },
        relatedRecord(AccountVerification, "verification", {
            attempt: "$providerBillingAttemptId", tracking: "$trackingCode", clabe: "$clabe"
        }, {
            $or: [
                referenceMatches("$providerBillingAttemptId", "attempt"),
                { $and: [referenceMatches("$trackingCode", "tracking"), referenceMatches("$clabe", "clabe")] }
            ]
        }, verificationMatch),
        notRepresented("verification"),
        relatedRecord(ProviderBillingAttempt, "attempt", {
            id: "$providerBillingAttemptId", request: "$lastErrorRequestId", session: "$sessionId"
        }, {
            $or: [
                referenceMatches("$id", "id"),
                referenceMatches("$requestId", "request"),
                referenceMatches("$operationReference", "session")
            ]
        }, { source: "manual", $or: failedAttempt }),
        notRepresented("attempt"),
        {
            $set: {
                source: "manual",
                status: "error",
                recordType: "manual_session",
                errorCode: "$lastErrorCode",
                createdDate: { $ifNull: ["$createdDate", "$lastErrorDate"] },
                createdTime: { $ifNull: ["$createdTime", "$lastErrorTime"] },
                completedDate: "$lastErrorDate",
                completedTime: "$lastErrorTime"
            }
        }
    ];
}

/** Recurre al monitor cuando el servidor rechazó la solicitud antes de crear otro registro. */
function requestFailureStages(scope, dateRange) {
    return [
        {
            $match: {
                ...scope,
                websiteUsernameId: scope.websiteUsernameId || nonEmptyText,
                severity: "error",
                process: { $in: [validateProcess, verifySessionProcess] },
                occurredAt: {
                    $gte: reportMidnight(dateRange.$gte),
                    $lt: reportMidnight(dateRange.$lte, true)
                }
            }
        },
        // El portal de retiro también usa verify-clabe. Una sesión bancaria real identifica el origen manual.
        relatedRecord(AccountVerificationSession, "manualSession", { id: "$sessionId" },
            referenceMatches("$sessionId", "id"), { linkedVerificationId: null }),
        { $match: { $or: [{ process: validateProcess }, { "manualSession.0": { $exists: true } }] } },
        relatedRecord(AccountVerification, "verification", { request: "$requestId", operation: "$operationId" }, {
            $or: [
                referenceMatches("$errorRequestId", "request"),
                referenceMatches({ $toString: "$_id" }, "operation"),
                referenceMatches("$transactionId", "operation")
            ]
        }, verificationMatch),
        notRepresented("verification"),
        relatedRecord(ProviderBillingAttempt, "attempt", { request: "$requestId", operation: "$operationId" }, {
            $or: [referenceMatches("$requestId", "request"), referenceMatches("$id", "operation")]
        }, { $or: failedAttempt }),
        notRepresented("attempt"),
        relatedRecord(AccountVerificationSession, "failedSession", { request: "$requestId" },
            referenceMatches("$lastErrorRequestId", "request"), { linkedVerificationId: null, lastErrorCode: nonEmptyText }),
        notRepresented("failedSession"),
        {
            $set: {
                source: { $cond: [{ $eq: ["$process", validateProcess] }, "external_validation", "manual"] },
                status: "error",
                recordType: "request_error",
                errorCode: "$code",
                createdDate: { $dateToString: { date: "$occurredAt", format: "%Y-%m-%d", timezone: "America/Mexico_City" } },
                createdTime: { $dateToString: { date: "$occurredAt", format: "%H:%M:%S", timezone: "America/Mexico_City" } }
            }
        }
    ];
}

export function manualVerificationReportStages(filter) {
    const scope = Object.assign({}, ...filter.$and.filter(condition => condition.clientId || condition.websiteUsernameId));
    const dateRange = filter.$and.find(condition => condition.createdDate).createdDate;
    const status = filter.$and.find(condition => condition.status)?.status;
    const stages = [{ $match: filter }, { $set: {
        recordType: "verification",
        completedDate: { $ifNull: ["$completedDate", "$errorDate"] },
        completedTime: { $ifNull: ["$completedTime", "$errorTime"] }
    } }];
    if (!status || status === "error") {
        stages.push(
            { $unionWith: { coll: ProviderBillingAttempt.collection.name, pipeline: providerFailureStages(scope, dateRange) } },
            { $unionWith: { coll: AccountVerificationSession.collection.name, pipeline: sessionFailureStages(scope, dateRange) } },
        );
        if (!filter.$and.some(condition => condition.clabe)) {
            stages.push({ $unionWith: { coll: "processevents", pipeline: requestFailureStages(scope, dateRange) } });
        }
        stages.push({ $match: filter });
    }
    return stages;
}
