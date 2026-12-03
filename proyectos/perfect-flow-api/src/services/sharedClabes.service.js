/** Agrupa depósitos por CLABE y jugador para detectar cuentas compartidas sin alterar la elegibilidad. */
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import AccountVerification from "../models/AccountVerification.js";
import DepositTransaction from "../models/DepositTransaction.js";
import { extractDepositAccount } from "../utils/paymentData.js";
const MAX_RECORDS_PER_COLLECTION = 20_000;

/**
 * Convierte el valor a texto con la normalización utilizada por el módulo.
    */

/**
 * Comprueba el formato de la CLABE recibida.
    */
const isClabe = value => {
    return /^\d{18}$/.test(String(value ?? "").trim());
};

/**
 * Construye la clave utilizada para agrupar los registros consultados.
    */
const key = (player, transaction) => {
    return JSON.stringify([String(player ?? "").trim(), String(transaction ?? "").trim()]);
};

/**
 * Acumula el importe recibido dentro de su grupo.
    */
const addAmount = (totals, deposit) => {
    if (!Number.isFinite(deposit.amount) || deposit.amount < 0 || !/^[A-Z]{3}$/.test(deposit.currency)) {
        return;
    }
    const current = Math.round((totals[deposit.currency] || 0) * 100);
    const cents = Math.round(deposit.amount * 100);
    if (!Number.isSafeInteger(current + cents)) {
        const error = new Error("El monto acumulado excede la precisión admitida.");
        error.status = 422;
        error.code = "REPORT_AMOUNT_LIMIT";
        throw error;
    }
    totals[deposit.currency] = (current + cents) / 100;
};

/**
 * Lee los registros del origen de datos con el filtro recibido.
    */
const readRows = (Model, clientId, select) => {
    return Model.find({
        clientId
    }).select(select).limit(MAX_RECORDS_PER_COLLECTION + 1).maxTimeMS(10_000).lean();
};

/**
 * Construye el reporte de CLABEs compartidas a partir de las operaciones registradas.
    */
export const buildSharedClabesReport = async (clientId, {
    page = 1,
    limit = 50
} = {}) => {
    // Seleccionar únicamente los campos que el reporte realmente necesita.
    const profileFields = ["websiteUsernameId", "customerName", "webSiteKycStatus", "requiresCustomerService", "accounts.clabe", "accounts.beneficiaryName", "accounts.bankName", "accounts.verificationStatus", "accounts.canWithdraw", "accounts.transactionId"].join(" ");
    const depositFields = ["websiteUsernameId", "customerName", "transactionId", "amount", "currency", "paymentProcessor", "clabe", "beneficiaryName", "createdDate", "createdTime", "paymentData.data.object.payment_method.type", "paymentData.data.object.payment_method.issuing_account_number", "paymentData.data.object.payment_method.issuing_account_holder_name", "paymentData.paymentMethod.type", "paymentData.paymentMethod.details.accountNumber", "paymentData.paymentMethod.details.accountHolderName"].join(" ");
    const verificationFields = ["websiteUsernameId", "transactionId", "clabe", "expectedBeneficiaryName", "verifiedBeneficiaryName", "bankName", "source", "status", "manuallyAuthorized", "createdDate", "createdTime"].join(" ");
    const [profiles, deposits, verifications] = await Promise.all([readRows(WithdrawalProfile, clientId, profileFields), readRows(DepositTransaction, clientId, depositFields), readRows(AccountVerification, clientId, verificationFields)]);
    // Nunca devolver un reporte silenciosamente incompleto.
    if ([profiles, deposits, verifications].some(rows => rows.length > MAX_RECORDS_PER_COLLECTION)) {
        const error = new Error("El reporte supera el límite interactivo de 20 000 registros por colección. Requiere una exportación de mayor volumen.");
        error.status = 422;
        error.code = "REPORT_CAPACITY_EXCEEDED";
        throw error;
    }
    const profileByPlayer = new Map(profiles.map(profile => [String(profile.websiteUsernameId ?? "").trim(), profile]));
    const relations = new Map();
    const transactionAccounts = new Map();
    const unassigned = new Map();

    /**
    * Añade la transacción al índice de operaciones consultadas.
        */
    const indexTransaction = (websiteUsernameId, transactionId, clabe) => {
        if (!String(transactionId ?? "").trim() || !isClabe(clabe)) {
            return;
        }
        const id = key(websiteUsernameId, transactionId);
        if (!transactionAccounts.has(id)) {
            transactionAccounts.set(id, new Set());
        }
        transactionAccounts.get(id).add(String(clabe ?? "").trim());
    };

    /**
    * Obtiene el registro del cliente asociado a la operación.
        */
    const getPlayer = (clabe, websiteUsernameId, customerName) => {
        clabe = String(clabe ?? "").trim();
        websiteUsernameId = String(websiteUsernameId ?? "").trim();
        if (!isClabe(clabe) || !websiteUsernameId) {
            return null;
        }
        if (!relations.has(clabe)) {
            relations.set(clabe, new Map());
        }
        const players = relations.get(clabe);
        const profile = profileByPlayer.get(websiteUsernameId);
        if (!players.has(websiteUsernameId)) {
            players.set(websiteUsernameId, {
                websiteUsernameId,
                customerName: profile?.customerName || customerName || null,
                kycStatus: profile?.webSiteKycStatus || "not_verified",
                relationshipSources: new Set(),
                account: null,
                deposits: {
                    count: 0,
                    totalsByCurrency: {},
                    transactions: []
                },
                verifications: []
            });
        }
        return players.get(websiteUsernameId);
    };
    for (const profile of profiles) {
        for (const account of profile.accounts || []) {
            const player = getPlayer(account.clabe, profile.websiteUsernameId, profile.customerName);
            if (!player) {
                continue;
            }
            player.relationshipSources.add("registered_account");
            player.account = {
                beneficiaryName: account.beneficiaryName || null,
                bankName: account.bankName || null,
                verificationStatus: account.verificationStatus || "pending",
                // Reporte observacional: la autorización real exige revalidación KYC.
                storedCanWithdrawFlag: account.canWithdraw === true,
                canWithdraw: false
            };
            indexTransaction(profile.websiteUsernameId, account.transactionId, account.clabe);
        }
    }
    for (const verification of verifications) {
        const player = getPlayer(verification.clabe, verification.websiteUsernameId, verification.expectedBeneficiaryName);
        if (!player) {
            continue;
        }
        player.relationshipSources.add("verification");
        player.verifications.push({
            verificationId: String(verification._id),
            status: verification.status,
            source: verification.source,
            manuallyAuthorized: verification.manuallyAuthorized === true,
            createdDate: verification.createdDate || null,
            createdTime: verification.createdTime || null
        });
        indexTransaction(verification.websiteUsernameId, verification.transactionId, verification.clabe);
    }
    for (const deposit of deposits) {
        const playerId = String(deposit.websiteUsernameId ?? "").trim();
        if (!playerId) {
            continue;
        }
        const extracted = extractDepositAccount(deposit);
        let clabe = extracted.clabe;
        let accountSource = extracted.source;
        if (!clabe && !extracted.conflict && String(deposit.transactionId ?? "").trim()) {
            const candidates = transactionAccounts.get(key(playerId, deposit.transactionId));
            if (candidates?.size === 1) {
                clabe = Array.from(candidates)[0];
                accountSource = "transaction_reference";
            }
        }
        const row = {
            transactionId: deposit.transactionId,
            amount: deposit.amount,
            currency: deposit.currency,
            processor: deposit.paymentProcessor,
            createdDate: deposit.createdDate || null,
            createdTime: deposit.createdTime || null
        };
        if (!clabe) {
            if (!unassigned.has(playerId)) {
                unassigned.set(playerId, {
                    websiteUsernameId: playerId,
                    customerName: profileByPlayer.get(playerId)?.customerName || deposit.customerName || null,
                    count: 0,
                    totalsByCurrency: {},
                    transactions: []
                });
            }
            const item = unassigned.get(playerId);
            item.count += 1;
            addAmount(item.totalsByCurrency, deposit);
            item.transactions.push({
                ...row,
                reason: extracted.conflict ? "conflicting_clabes" : "missing_clabe"
            });
            continue;
        }
        const player = getPlayer(clabe, playerId, deposit.customerName);
        player.relationshipSources.add("deposit");
        player.deposits.count += 1;
        addAmount(player.deposits.totalsByCurrency, deposit);
        player.deposits.transactions.push({
            ...row,
            accountSource
        });
    }
    const all = [];
    for (const [clabe, playersMap] of relations) {
        if (playersMap.size < 2) {
            continue;
        }
        const players = Array.from(playersMap.values()).sort((a, b) => a.websiteUsernameId.localeCompare(b.websiteUsernameId, "es", {
            numeric: true
        }));
        const totalsByCurrency = {};
        let depositCount = 0;
        for (const player of players) {
            player.relationshipSources = Array.from(player.relationshipSources).sort();
            player.deposits.transactions.sort((a, b) => `${a.createdDate} ${a.createdTime} ${a.transactionId}`.localeCompare(`${b.createdDate} ${b.createdTime} ${b.transactionId}`));
            player.verifications.sort((a, b) => a.verificationId.localeCompare(b.verificationId));
            depositCount += player.deposits.count;
            for (const [currency, amount] of Object.entries(player.deposits.totalsByCurrency)) {
                addAmount(totalsByCurrency, {
                    currency,
                    amount
                });
            }
        }
        all.push({
            clabe,
            playerCount: players.length,
            depositCount,
            totalsByCurrency,
            players
        });
    }
    all.sort((a, b) => b.playerCount - a.playerCount || a.clabe.localeCompare(b.clabe));
    const totalPlayers = new Set(all.flatMap(group => group.players.map(player => player.websiteUsernameId)));
    const totalsByCurrency = {};
    for (const group of all) {
        for (const [currency, amount] of Object.entries(group.totalsByCurrency)) {
            addAmount(totalsByCurrency, {
                currency,
                amount
            });
        }
    }
    const data = all.slice((page - 1) * limit, page * limit);
    const visiblePlayers = new Set(data.flatMap(group => group.players.map(player => player.websiteUsernameId)));
    return {
        reportVersion: 2,
        summary: {
            sharedClabeCount: all.length,
            playerCount: totalPlayers.size,
            depositCount: all.reduce((sum, group) => sum + group.depositCount, 0),
            totalsByCurrency
        },
        pagination: {
            page,
            limit,
            total: all.length,
            totalPages: Math.ceil(all.length / limit),
            hasMore: page * limit < all.length
        },
        data,
        unassignedDeposits: Array.from(unassigned.values()).filter(item => visiblePlayers.has(item.websiteUsernameId)),
        note: "Compartir una CLABE es una relación observada, no una prueba de fraude. Los depósitos sin CLABE conocida se muestran por separado."
    };
};
