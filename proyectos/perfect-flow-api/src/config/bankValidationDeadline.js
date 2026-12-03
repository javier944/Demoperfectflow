export const BANK_VALIDATION_LIMIT_MS = 5 * 60_000;
export const BANK_TIMEOUT_CODE = "BANK_VALIDATION_TIMEOUT_5M";
export const BANK_TIMEOUT_CODES = [BANK_TIMEOUT_CODE, "BANK_VALIDATION_TIMEOUT_10M"];
export const PROVIDER_ERROR_CODE = "PROVIDER_ERROR";
export const NON_BILLABLE_BANK_ERRORS = [...BANK_TIMEOUT_CODES, PROVIDER_ERROR_CODE];

export const bankValidationOverdue = (verification, now = new Date()) =>
    ["pending", "initiating"].includes(verification.status) && Boolean(verification.createdAt) &&
    now.getTime() - new Date(verification.createdAt).getTime() >= BANK_VALIDATION_LIMIT_MS;

export const bankTimeoutResponse = errorCode => BANK_TIMEOUT_CODES.includes(errorCode)
    ? { errorCode, errorCategory: "time_out", billable: false }
    : {};
