import AdminUser from "./AdminUser.js";
import AdminAuditLog from "./AdminAuditLog.js";
import MerchantCompany from "./MerchantCompany.js";
import MerchantWithdrawalAlert from "./MerchantWithdrawalAlert.js";
import MerchantUserQuotaMutex from "./MerchantUserQuotaMutex.js";

// Inicializar únicamente modelos administrativos; las conexiones de lectura no crean índices.
export const adminModels = [AdminUser, AdminAuditLog, MerchantCompany, MerchantWithdrawalAlert, MerchantUserQuotaMutex];
