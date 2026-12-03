import WithdrawalProfile from "../../models/WithdrawalProfile.js";
import DepositTransaction from "../../models/DepositTransaction.js";
import RiskAlert from "../../models/RiskAlert.js";

/** Guarda un único aviso informativo junto con el depósito. La huella usa la referencia única del comercio. */
async function recordFirstDepositNotice(deposit, session) {
    const fingerprint = "first-deposit:" + deposit.transactionId;
    const occurredAt = deposit.recordedAt || deposit._id.getTimestamp();
    await RiskAlert.updateOne({
        clientId: deposit.clientId,
        sessionId: null,
        fingerprint
    }, {
        $setOnInsert: {
            clientId: deposit.clientId,
            websiteUsernameId: deposit.websiteUsernameId,
            customerName: deposit.customerName,
            relatedDepositId: deposit.transactionId,
            isFirstDeposit: true,
            depositContext: "first_recorded",
            operationType: "deposit",
            createdAt: occurredAt,
            updatedAt: occurredAt,
            noticeType: "first_deposit",
            evidenceSource: "merchant:" + deposit.paymentProcessor,
            fingerprint,
            evaluation: {
                evaluatedAt: occurredAt,
                action: "allow",
                score: 0,
                customerMessage: "Primer depósito registrado para este usuario en el comercio. Este aviso es informativo y no suma puntos de riesgo."
            }
        }
    }, {
        session,
        upsert: true,
        runValidators: true,
        timestamps: false
    });
}

/**
 * Identifica el primer movimiento por comercio y usuario. La misma transacción actualiza el perfil,
 * la marca del depósito y el aviso. Un perfil creado durante KYC puede tener cero depósitos.
 * @param {object} deposit Documento del depósito aceptado.
 * @param {boolean} inserted Indica si el registro se creó durante esta solicitud.
 * @param {object} session Transacción de registro, compartida por todas las escrituras.
 */
export async function classifyRegisteredDeposit(deposit, inserted, session) {
    const identity = {
        clientId: deposit.clientId,
        websiteUsernameId: deposit.websiteUsernameId
    };
    if (!inserted && typeof deposit.isFirstDeposit === "boolean") {
        if (deposit.isFirstDeposit) await recordFirstDepositNotice(deposit, session);
        return;
    }
    const profile = await WithdrawalProfile.findOne(identity).session(session);
    if (!profile) throw new Error("PROFILE_REQUIRED");
    if (!profile.firstDepositTransactionId) {
        const first = await DepositTransaction.findOne(identity).sort({
            _id: 1
        }).session(session);
        profile.firstDepositTransactionId = first.transactionId;
        profile.recordedDepositCount = await DepositTransaction.countDocuments(identity).session(session);
        if (first.transactionId !== deposit.transactionId) {
            first.isFirstDeposit = true;
            await first.save({
                session
            });
            await recordFirstDepositNotice(first, session);
        }
    } else if (inserted) {
        profile.recordedDepositCount += 1;
    }
    await profile.save({
        session
    });
    deposit.isFirstDeposit = profile.firstDepositTransactionId === deposit.transactionId;
    await deposit.save({
        session
    });
    if (deposit.isFirstDeposit) await recordFirstDepositNotice(deposit, session);
}

/**
 * Recupera el aviso de una instalación anterior usando el primer depósito persistido del perfil.
 * En modo consulta solo informa si falta el aviso. En escritura recibe una transacción del llamador.
 */
export async function reconcileFirstDeposit(identity, session, apply) {
    const profile = await WithdrawalProfile.findOne(identity).session(session);
    if (!profile) return "missingProfile";
    let first;
    if (profile.firstDepositTransactionId) {
        const filter = Object.assign({
            transactionId: profile.firstDepositTransactionId
        }, identity);
        first = await DepositTransaction.findOne(filter).session(session);
    } else {
        first = await DepositTransaction.findOne(identity).sort({
            _id: 1
        }).session(session);
    }
    if (!first) return "missingDeposit";
    const filter = {
        clientId: first.clientId,
        sessionId: null,
        fingerprint: "first-deposit:" + first.transactionId
    };
    const notice = await RiskAlert.exists(filter).session(session);
    if (notice && first.isFirstDeposit === true && profile.firstDepositTransactionId) return "complete";
    if (!apply) return "pending";
    profile.firstDepositTransactionId = first.transactionId;
    profile.recordedDepositCount = await DepositTransaction.countDocuments(identity).session(session);
    await profile.save({
        session
    });
    first.isFirstDeposit = true;
    await first.save({
        session
    });
    await recordFirstDepositNotice(first, session);
    return "repaired";
}
