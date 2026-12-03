import { prepareDepositEvidence } from "../services/depositEvidence.service.js";
import { recordDeposit } from "../services/depositLedger.service.js";

/** Recibe el depósito del comercio autenticado. Responde 201 al crearlo y 200 al recuperar la misma operación. */
export const registerDeposit = async (req, res) => {
    try {
        const {
            evidence,
            evidenceTrust
        } = await prepareDepositEvidence(req.perfectFlowClientId, req.perfectFlowCustomer, req.body);
        const deposit = await recordDeposit(evidence, evidenceTrust);
        const response = {
            ...deposit,
            success: true,
            code: "OK",
            message: deposit.message,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(deposit.alreadyRegistered ? 200 : 201).json(response);
    } catch (error) {
        if (error instanceof Error && Number.isInteger(error.status) && typeof error.code === "string" && error.code !== "TRANSACTIONS_REQUIRED") {
            const response = {
                code: error.code,
                message: error.message,
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(error.status).json(response);
        }
        if (error.code === 11000) {
            const response = {
                code: "DEPOSIT_ALREADY_EXISTS",
                message: "La transacción ya existe.",
                success: false,
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(409).json(response);
        }
        console.error("REGISTER_DEPOSIT_ERROR", {
            requestId: req.requestId,
            type: error.name
        });
        const response = {
            message: "No fue posible registrar el depósito.",
            success: false,
            code: "REQUEST_ERROR",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(500).json(response);
    }
};
