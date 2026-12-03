import { requireCommercialSecret } from "../middlewares/commercialSecret.middleware.js";
import { rejectRetiredBillingMark, listProviderAttempts, reconcileBillingAttempts } from "../controllers/commercialInternal.controller.js";
import { Router } from "express";
const router = Router();
router.use(requireCommercialSecret);
// El cierre USD reserva eventos en Enterprise. La sincronización anterior queda retirada.
router.post("/billing-events/mark-billed", rejectRetiredBillingMark);
/** Consulta evidencia comercial del comercio; no expone claves ni respuestas bancarias crudas. */
router.get("/provider-attempts", listProviderAttempts);
/** Recupera escrituras de cargos con evidencia confirmada. Nunca reintenta llamadas al proveedor. */
router.post("/provider-attempts/reconcile", reconcileBillingAttempts);
export default router;
