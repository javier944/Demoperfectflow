import AdminUser from "./AdminUser.js";
import AdminAuditLog from "./AdminAuditLog.js";
import MerchantCompany from "./MerchantCompany.js";
import MerchantDeployment from "./MerchantDeployment.js";
import PortalUser from "./PortalUser.js";
import BootstrapLock from "./BootstrapLock.js";
import MerchantUserLimit from "./MerchantUserLimit.js";
import MerchantBackofficeProvisioning from "./MerchantBackofficeProvisioning.js";
import MerchantBackofficeSecret from "./MerchantBackofficeSecret.js";
import LegacyBillingClosing from "./LegacyBillingClosing.js";
import BillingRate from "./BillingRate.js";
import BillingRateChange from "./BillingRateChange.js";
import BillingClosing from "./BillingClosing.js";
import BillingClosingEvent from "./BillingClosingEvent.js";
import BillingMonthlyJob from "./BillingMonthlyJob.js";
import BillingProviderRate from "./BillingProviderRate.js";

// Inicializar únicamente modelos administrativos; las conexiones de lectura no crean índices.
export const adminModels = [
    AdminUser,
    AdminAuditLog,
    MerchantCompany,
    MerchantDeployment,
    PortalUser,
    BootstrapLock,
    MerchantUserLimit,
    MerchantBackofficeProvisioning,
    MerchantBackofficeSecret,
    LegacyBillingClosing,
    BillingRate,
    BillingRateChange,
    BillingClosing,
    BillingClosingEvent,
    BillingMonthlyJob,
    BillingProviderRate,
];
