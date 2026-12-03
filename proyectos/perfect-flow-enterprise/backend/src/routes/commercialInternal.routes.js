import { checkApiBridge } from "../controllers/connection.controller.js";
import { verifyInternalSecret, verifyClientReportingSecret } from "../middlewares/commercialInternal.middleware.js";
import {
    getInternalBilling,
    getInternalAccount,
    getInternalUserLimit,
} from "../controllers/commercialInternal.controller.js";
import { Router } from "express";
const router = Router();
/** Canal entre backends. Nunca aceptar un token de usuario del navegador. */

router.get("/connection", verifyInternalSecret, checkApiBridge);
router.get("/clients/:clientId/billing", verifyClientReportingSecret, getInternalBilling);
router.get("/clients/:clientId/account", verifyClientReportingSecret, getInternalAccount);
router.get("/clients/:clientId/limits", verifyClientReportingSecret, getInternalUserLimit);
export default router;
