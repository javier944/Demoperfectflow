import { Router } from "express";
import { bootstrapAdmin } from "../controllers/bootstrap.controller.js";
import {
    getAuthenticationReadiness,
    signIn,
    verifySignInMfa,
    me,
    signOut,
    requestSignUp,
} from "../controllers/auth.controller.js";
import { protectPage } from "../middlewares/auth.js";
const router = Router();
router.get("/ready", getAuthenticationReadiness);
router.post("/bootstrap", bootstrapAdmin);
router.post("/login", signIn);
router.post("/login/mfa", verifySignInMfa);
router.post("/signup", requestSignUp);
router.get("/me", protectPage, me);
router.post("/logout", protectPage, signOut);
export default router;
