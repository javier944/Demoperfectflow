import { randomBytes, createHash } from "node:crypto";
import MerchantCompany from "../models/MerchantCompany.js";
import { callPerfectFlow } from "./perfectFlow.service.js";
import { recordAudit } from "./audit.service.js";

const keyHash = value => createHash("sha256").update(value).digest("hex");

/** Genera y activa una credencial de un comercio previamente autorizado. */
export const issueCompanyApiCredential = async (company, req, { rotate = true } = {}) => {
    const clientId = company.clientId;
    if (!rotate && company.credentialStatus === "active") {
        throw Object.assign(new Error("El comercio ya tiene una API Key activa. Solicita una rotacion explicita."), { status: 409, code: "API_CREDENTIAL_ALREADY_ACTIVE" });
    }
    const credential = `pfm_${randomBytes(32).toString("hex")}`;
    // Primero activar en Perfect Flow; la respuesta de Enterprise será válida solo si
    // la API operativa aceptó la credencial. No registrar secretos en bitácoras.
    await callPerfectFlow(
        `/credentials/${encodeURIComponent(clientId)}`,
        {
            method: "PUT",
            body: {
                apiKey: credential,
                operatorId: req.user.username
            }
        },
    );
    try {
        await MerchantCompany.updateOne(
            {
                _id: company._id
            },
            {
                $set: {
                    credentialHash: keyHash(credential),
                    credentialLastFour: credential.slice(-4),
                    credentialStatus: "active",
                    credentialCreatedAt: new Date(),
                    updatedAt: new Date()
                }
            },
        );
    } catch (error) {
        // Fallar cerrado si la persistencia empresarial falla.
        await callPerfectFlow(
            `/credentials/${encodeURIComponent(clientId)}`,
            {
                method: "DELETE",
                body: {
                    operatorId: req.user.username
                }
            },
        ).catch(revokeError => console.error("CREDENTIAL_COMPENSATION_FAILED", revokeError.name));
        throw error;
    }
    await recordAudit({
        req,
        action: "company_credential_activated",
        target: clientId,
        details: {
            lastFour: credential.slice(-4)
        }
    });
    return credential;
};
