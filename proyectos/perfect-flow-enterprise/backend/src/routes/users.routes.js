import { resetUserMfa } from "../controllers/mfaReset.controller.js";
import { Router } from "express";
import {
    getUsers,
    signUp,
    updateUser,
    updateUserPassword,
} from "../controllers/users.controller.js";
import { protectPage, allowRoles } from "../middlewares/auth.js";
import { checkRolesExisted, checkDuplicateUsername } from "../middlewares/users.middleware.js";
import { ROLES } from "../config/roles.js";
const router = Router();
router.use(protectPage);
router.use(allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN));
router.get("/", getUsers);
router.post("/", checkRolesExisted, checkDuplicateUsername, signUp);
router.patch("/:id", checkRolesExisted, updateUser);
router.patch("/:id/password", updateUserPassword);
router.post("/:id/mfa/reset", resetUserMfa);
export default router;
