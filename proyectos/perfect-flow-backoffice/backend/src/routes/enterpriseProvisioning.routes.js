import { checkApiBridge } from "../controllers/connection.controller.js";
/**
 * Rutas enterpriseProvisioning.routes.js.
 * Conserva métodos, direcciones y orden de autenticación y autorización.
 */
import { Router } from "express";
import { requireEnterpriseProvisioning } from "../middlewares/enterpriseProvisioning.auth.js";
import { getSuperadminStatus, createSuperadmin } from "../controllers/enterpriseProvisioning.controller.js";
const router = Router();

// Este router no usa JWT ni está disponible desde la API pública de usuarios.
// Exige clientId y el secreto individual instalado en el servidor.
router.use(requireEnterpriseProvisioning);
router.get("/connection", checkApiBridge);
router.get("/superadmin", getSuperadminStatus);
router.post("/superadmin", createSuperadmin);
export default router;
