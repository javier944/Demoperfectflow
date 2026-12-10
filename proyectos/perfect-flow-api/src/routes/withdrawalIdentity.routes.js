import express, { Router } from "express";
import { rateLimit } from "../middlewares/rateLimit.js";
import { requireJsonBody } from "../middlewares/http.middleware.js";
import {
    authorizeWithdrawalIdentityPortal, getWithdrawalIdentityPortalState, postWithdrawalIdentityDocument,
    postWithdrawalIdentityLivenessStart, postWithdrawalIdentityLivenessResult
} from "../controllers/withdrawalIdentity.controller.js";

const router = Router({ mergeParams: true });
const smallJson = express.json({ limit: "100kb", inflate: false });
router.get("/state", rateLimit({ limit: 60, windowMs: 60_000 }), authorizeWithdrawalIdentityPortal, getWithdrawalIdentityPortalState);
router.post("/document", rateLimit({ limit: 20, windowMs: 60_000 }), authorizeWithdrawalIdentityPortal,
    express.json({ limit: "6mb", inflate: false }), requireJsonBody, postWithdrawalIdentityDocument);
router.post("/liveness/start", rateLimit({ limit: 10, windowMs: 60_000 }), authorizeWithdrawalIdentityPortal, smallJson, requireJsonBody, postWithdrawalIdentityLivenessStart);
router.post("/liveness/result", rateLimit({ limit: 60, windowMs: 60_000 }), authorizeWithdrawalIdentityPortal,
    express.json({ limit: "10mb", inflate: false }), requireJsonBody, postWithdrawalIdentityLivenessResult);
export default router;