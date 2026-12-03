import { Router } from "express";
import { receiveCep, receiveState } from "../controllers/stpCallbacks.controller.js";
import { rateLimit } from "../middlewares/rateLimit.js";
const router = Router();
router.use(rateLimit({
    limit: 120,
    windowMs: 60_000
}));
router.post("/cep", receiveCep);
router.post("/state", receiveState);
export default router;
