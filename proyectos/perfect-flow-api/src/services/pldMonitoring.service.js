import DepositTransaction from "../models/DepositTransaction.js";
import WithdrawalTransaction from "../models/WithdrawalTransaction.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import PldIdentitySession from "../models/PldIdentitySession.js";

/** Vista operativa: no se confunde el dinero observado con actos legalmente reportables. */
export async function observedPldActivity(clientId, websiteUsernameId, now = new Date()) {
    const from = new Date(now);
    from.setUTCDate(1);
    from.setUTCMonth(from.getUTCMonth() - 5);
    from.setUTCHours(0, 0, 0, 0);
    const scope = { clientId, websiteUsernameId };
    const [deposits, withdrawals, profile] = await Promise.all([
        DepositTransaction.find({ ...scope, recordedAt: { $gte: from, $lte: now } }).select("amount currency recordedAt").limit(10001).lean(),
        WithdrawalTransaction.find({ ...scope, status: { $in: ["paid", "returned"] }, $or: [{ "payment.occurredAt": { $gte: from } }, { updatedAt: { $gte: from } }] })
            .select("amountCents currency status payment.occurredAt payment.events").limit(10001).lean(),
        WithdrawalProfile.findOne(scope).select("webSiteKycStatus fiscalIdentity accounts").lean()
    ]);
    if (deposits.length > 10000 || withdrawals.length > 10000) return { coverage: "LIMIT_EXCEEDED", from, to: now };
    const totals = {};
    const currency = code => totals[code] ||= { deposits: 0, depositCents: 0, paidWithdrawals: 0, withdrawalCents: 0, returned: 0 };
    for (const deposit of deposits) {
        if (!["MXN", "USD"].includes(deposit.currency) || !Number.isFinite(deposit.amount)) continue;
        const item = currency(deposit.currency);
        item.deposits++; item.depositCents += Math.round(deposit.amount * 100);
    }
    for (const withdrawal of withdrawals) {
        const event = withdrawal.payment?.events?.find(row => row.status === "paid");
        const occurredAt = event?.occurredAt || (withdrawal.status === "paid" ? withdrawal.payment?.occurredAt : null);
        if (!occurredAt || new Date(occurredAt) < from || new Date(occurredAt) > now || !Number.isSafeInteger(withdrawal.amountCents) ||
            !["MXN", "USD"].includes(withdrawal.currency)) continue;
        const item = currency(withdrawal.currency);
        item.paidWithdrawals++; item.withdrawalCents += withdrawal.amountCents;
        if (withdrawal.status === "returned") item.returned++;
    }
    const current = await PldIdentitySession.findOne({ ...scope, status: "verified" }).sort({ checkedAt: -1 }).select("+curpDigest").lean();
    const sharedCurp = current?.curpDigest ? await PldIdentitySession.distinct("websiteUsernameId", { clientId, websiteUsernameId: { $ne: websiteUsernameId }, status: "verified", curpDigest: current.curpDigest }) : [];
    return { from, to: now, coverage: "DEPOSITS_AND_PAID_WITHDRAWALS_ONLY", totals,
        sharedCurpCount: sharedCurp.length,
        bankAccountCount: profile?.accounts?.length || 0,
        regulatoryCalculation: "NOT_EVALUATED", note: "Sin apuestas, premios y clasificación jurídica de actos no se determina umbral regulatorio ni aviso." };
}
