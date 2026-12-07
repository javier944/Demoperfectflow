import WithdrawalProfile from "../models/WithdrawalProfile.js";
import PldCase from "../models/PldCase.js";
import PldIdentitySession from "../models/PldIdentitySession.js";

/** Clientes del comercio, incluso si nunca han iniciado la identidad PLD. */
export function customerPldPipeline({ clientId, websiteUsernameId, identityStatus, page, limit = 30 }) {
    return [
        { $match: { clientId, ...(websiteUsernameId && { websiteUsernameId }) } },
        { $project: { _id: 0, websiteUsernameId: 1, kycReferenceId: 1, webSiteKycStatus: 1, updatedAt: 1 } },
        { $lookup: { from: PldCase.collection.name, localField: "websiteUsernameId", foreignField: "websiteUsernameId",
            pipeline: [{ $match: { clientId } }, { $project: { _id: 0, identitySessionId: 1, identityVerifiedAt: 1, updatedAt: 1 } }], as: "dossiers" } },
        { $set: { dossier: { $arrayElemAt: ["$dossiers", 0] } } },
        { $lookup: { from: PldIdentitySession.collection.name, localField: "dossier.identitySessionId", foreignField: "sessionId",
            pipeline: [{ $match: { clientId, status: "verified", providerMode: { $ne: "aws_only" } } }, { $project: { _id: 0, websiteUsernameId: 1, providerId: 1 } }], as: "identities" } },
        { $set: { identity: { $arrayElemAt: ["$identities", 0] } } },
        { $set: { identityVerified: { $and: [
            { $eq: ["$webSiteKycStatus", "verified"] },
            { $ne: [{ $ifNull: ["$dossier.identityVerifiedAt", null] }, null] },
            { $ne: [{ $ifNull: ["$kycReferenceId", ""] }, ""] },
            { $eq: ["$identity.websiteUsernameId", "$websiteUsernameId"] },
            { $eq: ["$identity.providerId", "$kycReferenceId"] }
        ] } } },
        ...(identityStatus && identityStatus !== "all" ? [{ $match: { identityVerified: identityStatus === "verified" } }] : []),
        { $project: { websiteUsernameId: 1, identityVerified: 1,
            identitySessionId: { $ifNull: ["$dossier.identitySessionId", null] },
            identityVerifiedAt: { $cond: ["$identityVerified", "$dossier.identityVerifiedAt", null] },
            updatedAt: { $ifNull: ["$dossier.updatedAt", "$updatedAt"] } } },
        { $facet: { rows: [{ $sort: { updatedAt: -1, websiteUsernameId: 1 } }, { $skip: (page - 1) * limit }, { $limit: limit }],
            count: [{ $count: "total" }] } }
    ];
}

export async function listPldCustomers(filter, model = WithdrawalProfile) {
    const limit = 30;
    const [result] = await model.aggregate(customerPldPipeline({ ...filter, limit }));
    return { rows: result?.rows || [], total: result?.count?.[0]?.total || 0, page: filter.page, limit };
}
