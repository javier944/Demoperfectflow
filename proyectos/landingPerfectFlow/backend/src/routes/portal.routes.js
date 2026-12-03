import { registerPortal, signInPortal, signOutPortal, getPortalSession } from "../controllers/portal.controller.js";
import { Router } from "express";
import { rateLimit } from "../middlewares/publicAccess.middleware.js";
const router = Router();
// Las consultas de una sesión no consumen los intentos de autenticación.
const limitCredentials = rateLimit({ maximum: 120 });
const limitSessions = rateLimit({ maximum: 600 });
const limitSignOut = rateLimit({ maximum: 120 });
/**
 * Registro de usuarios.
 * Enterprise determina si la solicitud queda pendiente.
 */
router.post("/register", limitCredentials, registerPortal);
/**
 * Inicio de sesión.
 * Conserva el JWT únicamente en una cookie HttpOnly.
 */
router.post("/login", limitCredentials, signInPortal);
/**
 * Cierre de sesión.
 */
router.post("/logout", limitSignOut, signOutPortal);
/**
 * Consulta del usuario autenticado.
 */
router.get("/me", limitSessions, getPortalSession);
export default router;
