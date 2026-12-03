/** Pipeline exclusivo de Clientes: actividad del periodo o alta explícita. Aislamiento por comercio y jugador en cada relación. */
export const customerActivityStages = query => {
    if (query.dateBasis === "created") return [];
    const start = new Date(query.startDate + "T00:00:00-06:00");
    const end = new Date(query.endDate + "T00:00:00-06:00");
    end.setUTCDate(end.getUTCDate() + 1);
    const owner = { $and: [{ $eq: ["$clientId", "$$merchant"] }, { $eq: ["$websiteUsernameId", "$$player"] }] };
    const letOwner = { merchant: "$clientId", player: "$websiteUsernameId" };
    return [
        { $lookup: { from: "deposittransactions", let: letOwner, pipeline: [
            { $match: { $expr: owner, createdDate: { $gte: query.startDate, $lte: query.endDate } } }, { $limit: 1 }, { $project: { _id: 1 } }
        ], as: "periodDeposits" } },
        { $lookup: { from: "withdrawaltransactions", let: letOwner, pipeline: [
            { $match: { $expr: owner, $or: [{ createdAt: { $gte: start, $lt: end } }, { approvedAt: { $gte: start, $lt: end } }, { "review.decidedAt": { $gte: start, $lt: end } }, { "payment.occurredAt": { $gte: start, $lt: end } }] } }, { $limit: 1 }, { $project: { _id: 1 } }
        ], as: "periodWithdrawals" } },
        { $lookup: { from: "accountverifications", let: letOwner, pipeline: [
            { $match: { $expr: owner, $or: [{ createdDate: { $gte: query.startDate, $lte: query.endDate } }, { completedDate: { $gte: query.startDate, $lte: query.endDate } }] } }, { $limit: 1 }, { $project: { _id: 1 } }
        ], as: "periodVerifications" } },
        { $match: { $or: [{ "periodDeposits.0": { $exists: true } }, { "periodWithdrawals.0": { $exists: true } }, { "periodVerifications.0": { $exists: true } }, { createdAt: { $gte: start, $lt: end } }] } },
        { $unset: ["periodDeposits", "periodWithdrawals", "periodVerifications"] }
    ];
};
