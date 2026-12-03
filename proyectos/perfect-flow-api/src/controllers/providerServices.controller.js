import { readProviderServicesOverview } from "../services/providerServices.service.js";

/** Vista de sólo lectura para Enterprise. No confirma credenciales con los proveedores. */
export const getProviderServices = async (req, res) => {
    try {
        const requested = req.query?.clientId;
        if (requested !== undefined && (typeof requested !== "string" || !/^[A-Za-z0-9._:-]{1,120}$/.test(requested))) {
            return res.status(400).json({
                success: false, code: "INVALID_CLIENT", message: "Indica un comercio válido.", requestId: req.requestId,
            });
        }
        const data = await readProviderServicesOverview(requested);
        return res.status(200).json({ success: true, code: "PROVIDER_SERVICES", data, requestId: req.requestId });
    } catch (error) {
        console.error("READ_PROVIDER_SERVICES_ERROR", { requestId: req.requestId, errorType: error.name });
        return res.status(503).json({
            success: false,
            code: "PROVIDER_SERVICES_UNAVAILABLE",
            message: "No fue posible consultar el catálogo de servicios de esta instalación.",
            requestId: req.requestId,
        });
    }
};
