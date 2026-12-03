import WithdrawalProfile from "./WithdrawalProfile.js";
import DepositTransaction from "./DepositTransaction.js";
import AccountVerification from "./AccountVerification.js";
import AccountVerificationSession from "./AccountVerificationSession.js";
import WithdrawalSession from "./WithdrawalSession.js";
import BillingEvent from "./BillingEvent.js";
import ProviderBillingAttempt from "./ProviderBillingAttempt.js";

// Lista cerrada: los reportes no pueden elegir una colección arbitraria del servidor.
export const sourceModels = Object.freeze({
    withdrawalprofiles: WithdrawalProfile,
    deposittransactions: DepositTransaction,
    accountverifications: AccountVerification,
    accountverificationsessions: AccountVerificationSession,
    withdrawalsessions: WithdrawalSession,
    billingevents: BillingEvent,
    providerbillingattempts: ProviderBillingAttempt
});
