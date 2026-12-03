import { Router } from "express";
import { createLeads, getLeads } from "../controllers/leads.controller.js";
import { requireAdmin, rateLimit } from "../middlewares/publicAccess.middleware.js";
const router = Router();
router.get("/", requireAdmin, getLeads);
router.post("/", rateLimit({
    maximum: 20
}), createLeads);
export default router;
