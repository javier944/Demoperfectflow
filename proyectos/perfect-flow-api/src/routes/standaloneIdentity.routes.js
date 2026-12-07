import express from "express";
import { clientApiKey } from "../middlewares/clientApiKey.js";
import { rateLimit } from "../middlewares/rateLimit.js";
import { requireJsonBody } from "../middlewares/http.middleware.js";
import { postStandaloneIdentityOperation, readStandaloneIdentityOperation } from "../controllers/standaloneIdentity.controller.js";

const router = express.Router();
router.get("/operations/:operationId", rateLimit({ limit: 60, windowMs: 60000 }), clientApiKey, readStandaloneIdentityOperation);
router.post("/:serviceId", rateLimit({ limit: 20, windowMs: 60000 }), clientApiKey, express.json({ limit: "6mb", inflate: false }), requireJsonBody, postStandaloneIdentityOperation);
export default router;
