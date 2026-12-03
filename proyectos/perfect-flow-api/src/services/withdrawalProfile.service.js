/** Crea o recupera el perfil del jugador sin cambiar de comercio ni reemplazar su identidad. */
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import { compareNames } from "../utils/nameComparison.js";
import { humanUpper } from "./profileContact.service.js";
/**
 * Obtiene o crea el perfil de retiro respetando el contexto del cliente.
  */
export const ensureWithdrawalProfile = async (clientId, websiteUsernameId, customerName) => {
    if (typeof clientId !== "string" || !clientId.trim() || typeof websiteUsernameId !== "string" || !websiteUsernameId.trim() || websiteUsernameId.length > 128 || typeof customerName !== "string" || !customerName.trim() || customerName.length > 200) {
        const error = new Error("Indica el identificador de usuario y su nombre para crear o recuperar el perfil.");
        error.status = 400;
        error.code = "CUSTOMER_REQUIRED_FIELDS";
        throw error;
    }
    websiteUsernameId = websiteUsernameId.trim();
    customerName = humanUpper(customerName);
    let profile = await WithdrawalProfile.findOne({
        clientId,
        websiteUsernameId
    });
    if (!profile) {
        try {
            return await WithdrawalProfile.create({
                clientId,
                websiteUsernameId,
                customerName,
                accounts: [],
                manualVerificationAttempts: 0,
                requiresCustomerService: false
            });
        } catch (error) {
            if (error.code !== 11000) throw error;
            // Otra solicitud creó el mismo perfil. Recuperarlo evita duplicados por concurrencia.
            profile = await WithdrawalProfile.findOne({
                clientId,
                websiteUsernameId
            });
            if (!profile) throw error;
        }
    }

    // El KYC verificado tiene precedencia sobre nombres enviados por el comercio.
    // No sustituir nunca una identidad aprobada durante un depósito o sesión.
    if (profile.webSiteKycStatus === "verified") {
        // El comercio y el ID del jugador identifican el perfil. El nombre
        // declarado no reemplaza ni invalida la identidad legal del KYC.
        return profile;
    }
    if (profile.customerName !== customerName) {
        profile.customerName = customerName;
        await profile.save();
    }
    return profile;
};

// Compatibilidad para módulos que comprueban explícitamente el perfil.

/**
 * Impide utilizar datos que pertenecen a otro cliente o perfil.
  */
export const assertSameCustomer = (profile, incomingName) => {
    if (!profile || compareNames(profile.customerName, incomingName).decision !== "match") {
        const error = new Error("La identidad enviada no coincide con el perfil registrado.");
        error.status = 409;
        error.code = "KYC_IDENTITY_CONFLICT";
        throw error;
    }
};
