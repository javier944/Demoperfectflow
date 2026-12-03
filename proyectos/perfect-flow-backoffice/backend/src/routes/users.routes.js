import { resetUserMfa } from "../controllers/mfaReset.controller.js";
/**
 * Rutas users.routes.js.
 * Conserva métodos, direcciones y orden de autenticación y autorización.
 */
import { Router } from "express";
import {
    getUsers,
    getUsersQuota,
    signUp,
    updateUser,
    updateUserPassword,
} from "../controllers/users.controller.js";
import { protectPage, allowRoles } from "../middlewares/auth.js";
import { checkRolesExisted, checkDuplicateUsername } from "../middlewares/users.middleware.js";
import { ROLES } from "../config/roles.js";
const router = Router();
router.use(protectPage);
router.use(allowRoles(ROLES.SUPERADMIN, ROLES.ADMIN));
router.get("/", getUsers);
router.get("/quota", getUsersQuota);
router.post("/", checkRolesExisted, checkDuplicateUsername, signUp);
router.patch("/:id", checkRolesExisted, updateUser);
router.patch("/:id/password", updateUserPassword);
router.post("/:id/mfa/reset", resetUserMfa);
export default router;
