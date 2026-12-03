/**
 * Separa los datos del procesador de la evidencia de identidad del cliente.
 * Se aplica exclusivamente a depósitos y evaluación bancaria por depósito.
 * No cambia MongoDB ni consulta proveedores. RFC y titular bancario siguen permitidos.
  */
export const rejectPaymentIdentityFields = (req, res, next) => {
    const identityFields = ["webSiteKycStatus", "kycProvider", "kycReferenceId", "kycVerifiedDate", "kycVerifiedTime", "fiscalIdentity"];
    const suppliedFields = identityFields.filter(field => {
        return Object.prototype.hasOwnProperty.call(req.body || {}, field);
    });
    if (suppliedFields.length > 0) {
        const response = {
            code: "KYC_FIELDS_NOT_ALLOWED",
            message: "El procesador de pagos no declara KYC. Envía identidad únicamente mediante /api/v1/rfc/profile desde el backend del comercio.",
            fields: suppliedFields,
            success: false,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(400).json(response);
    }
    return next();
};
