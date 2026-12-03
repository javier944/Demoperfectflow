import { Router } from "express";
import { protectPage } from "../middlewares/auth.js";
import { limitMfaSetup } from "../middlewares/mfaEnrollment.middleware.js";
import {
    mfaStatus,
    setupMfa,
    confirmMfa,
} from "../controllers/mfaEnrollment.controller.js";

// Montar en /api/auth/mfa. Todos los usuarios autenticados pueden proteger su propia cuenta.
const router = Router();
router.use(protectPage);
router.get("/status", mfaStatus);
router.post("/setup", limitMfaSetup, setupMfa);
router.post("/confirm", confirmMfa);
export default router;
