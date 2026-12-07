import { StandaloneLivenessService } from "../services/standaloneLiveness.service.js";
import { publicBaseUrl } from "../utils/publicUrl.js";
import { publicIdentityMessage } from "../utils/publicIdentityMessage.js";

const token = req => /^Bearer ([a-f0-9]{64})$/.exec(req.get("Authorization") || "")?.[1];
const respond = async (req, res, operation, successStatus = 200, portal = false) => {
    try {
        const data = await operation();
        // No registrar el enlace privado ni las credenciales temporales.
        return res.status(successStatus).json({ success: true, code: "LIVENESS_SESSION", data, requestId: req.requestId, source: "perfect-flow" });
    } catch (error) {
        const controlled = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string";
        if (!controlled) console.error("STANDALONE_LIVENESS_ERROR", { requestId: req.requestId, type: error.name });
        return res.status(controlled ? error.status : 503).json({ success: false,
            code: controlled ? error.code : "LIVENESS_UNAVAILABLE",
            message: controlled ? (portal ? publicIdentityMessage(error, "No se pudo confirmar la prueba de vida.") : error.message) : "No se pudo confirmar la prueba de vida.",
            data: null, requestId: req.requestId, source: "perfect-flow" });
    }
};

const service = new StandaloneLivenessService();
export const createLiveness = (req, res) => respond(req, res, () => service.create({
    clientId: req.perfectFlowClientId, body: req.body, idempotencyKey: req.get("Idempotency-Key"), baseUrl: publicBaseUrl(req)
}), 201);
export const getLiveness = (req, res) => respond(req, res, () => service.status(req.perfectFlowClientId, req.params.sessionId));
export const getLivenessState = (req, res) => respond(req, res, () => service.state(req.params.sessionId, token(req)), 200, true);
export const startLiveness = (req, res) => respond(req, res, () => service.start(req.params.sessionId, token(req), req.body), 200, true);
export const getLivenessResult = (req, res) => respond(req, res, () => service.result(req.params.sessionId, token(req), req.body), 200, true);
