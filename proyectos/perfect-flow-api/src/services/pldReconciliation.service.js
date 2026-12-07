import PldIdentitySession from "../models/PldIdentitySession.js";
import { refreshIdentity, reconcileIdentityEvidence } from "./pldIdentity.service.js";

export function startPldIdentityReconciliation({ refresh = refreshIdentity, reconcile = reconcileIdentityEvidence } = {}) {
    let checking = false, archiving = false;
    const configured = () => process.env.PLD_EVIDENCE_KEY && process.env.VERIFICAMEX_API_KEY;
    const check = async () => {
        if (checking || !configured()) return;
        checking = true;
        try {
            const now = new Date();
            const rows = await PldIdentitySession.find({ status: { $in: ["open", "verifying"] }, providerMode: { $nin: ["aws_verificamex_hybrid", "aws_only"] }, providerId: { $exists: true },
                nextCheckAt: { $lte: now }, $and: [{ providerStatus: { $ne: "FINISHED" } }, { providerStatus: { $ne: "FAILED" } },
                    { $or: [{ processingUntil: null }, { processingUntil: { $lte: now } }] }] })
                .sort({ nextCheckAt: 1 }).limit(2).lean();
            await Promise.all(rows.map(async row => {
                try { await refresh(row); }
                catch (error) { console.error("PLD_RECONCILIATION_PENDING", { type: error.name }); }
            }));
        } catch (error) { console.error("PLD_RECONCILIATION_ERROR", { type: error.name }); }
        finally { checking = false; }
    };
    const recover = async () => {
        if (archiving || !configured()) return;
        archiving = true;
        try {
            const now = new Date();
            // Cola independiente: un video lento no detiene la recepción de otros dictámenes ni la respuesta del portal.
            const evidenceRows = await PldIdentitySession.find({
                status: { $in: ["verified", "review", "failed", "verifying"] },
                providerMode: { $nin: ["aws_verificamex_hybrid", "aws_only"] }, providerId: { $exists: true },
                providerStatus: { $in: ["FINISHED", "FAILED"] },
                $and: [
                    { $or: [{ evidenceStatus: "pending" }, { evidenceStatus: { $exists: false } }] },
                    { $or: [{ evidenceNextCheckAt: null }, { evidenceNextCheckAt: { $lte: now } }] },
                    { $or: [{ processingUntil: null }, { processingUntil: { $lte: now } }] }
                ]
            }).sort({ evidenceNextCheckAt: 1, createdAt: -1 }).limit(2).lean();
            await Promise.all(evidenceRows.map(async row => {
                try { await reconcile(row); }
                catch (error) { console.error("PLD_EVIDENCE_RECONCILIATION_PENDING", { sessionId: row.sessionId, code: error.code || error.name }); }
            }));
        } catch (error) { console.error("PLD_RECONCILIATION_ERROR", { type: error.name }); }
        finally { archiving = false; }
    };
    // Verifica el trabajo pendiente de MongoDB cada dos segundos; las fechas nextCheckAt/evidenceNextCheckAt
    // y el bloqueo de cada sesión limitan las peticiones al proveedor incluso con varios servidores.
    const tick = () => { void check(); void recover(); };
    const timer = setInterval(tick, 2000);
    timer.unref();
    tick();
    return () => clearInterval(timer);
}
