import { createHash } from "node:crypto";
import PldCase from "../models/PldCase.js";
import PldDocument from "../models/PldDocument.js";
import PldAudit from "../models/PldAudit.js";
import PldIdentitySession from "../models/PldIdentitySession.js";
import WithdrawalProfile from "../models/WithdrawalProfile.js";
import WithdrawalSession from "../models/WithdrawalSession.js";
import { compareNames } from "../utils/nameComparison.js";
import { encryptJson, decryptJson, evidenceContext, storeEvidenceBytes, validateEvidenceBytes } from "./pldEvidence.service.js";
import { verifiedIneAddress } from "./pldProfile.service.js";
import { inTransaction } from "../utils/mongoTransaction.js";
import { humanUpper } from "./profileContact.service.js";

const failure = (status, code, message) => Object.assign(new Error(message), { status, code });
const context = owner => evidenceContext({ ...owner, sessionId: "case" }, "domicile");
const fields = ["street", "exteriorNumber", "neighborhood", "postalCode", "municipality", "city", "state", "country"];

export function normalizeDeclaredDomicile(address) {
    const value = {};
    for (const key of [...fields, "interiorNumber"]) {
        const text = address?.[key];
        if (key === "interiorNumber" && (text === undefined || text === null || text === "")) { value[key] = null; continue; }
        if (typeof text !== "string" || !text.trim() || text.length > 150)
            throw failure(400, "PLD_DOMICILE_INVALID", "Completa los datos de tu domicilio actual.");
        value[key] = humanUpper(text);
    }
    return value;
}

export function currentDomicile(owner, dossier) {
    if (!dossier?.domicile) return null;
    const saved = decryptJson(dossier.domicile, context(owner));
    return saved.identitySessionId === dossier.identitySessionId ? saved : null;
}

export async function getDomicileStatus(owner, dossier, row, identity, profile, mongoSession) {
    let ine = null;
    try { ine = verifiedIneAddress(row, identity, profile); } catch { /* A missing or unarchived INE address needs independent evidence. */ }
    const saved = currentDomicile(owner, dossier);
    if (saved?.matchesIne === true && ine && humanUpper(saved.address?.raw) === ine.raw)
        return { status: "confirmed_ine", saved, ineAddress: ine.raw };
    if (saved?.matchesIne === false && saved.documentId) {
        const query = PldDocument.findOne({ ...owner, documentId: saved.documentId, category: "address_proof" }).select("status");
        const document = await (mongoSession ? query.session(mongoSession) : query).lean();
        return { status: document?.status || "required", saved, ineAddress: ine?.raw || null };
    }
    // Reutiliza confirmación previa registrada por el comercio únicamente si está vinculada a la misma INE.
    const old = dossier?.profile && decryptJson(dossier.profile, evidenceContext({ ...owner, sessionId: "case" }, "profile"));
    if (old?.addressConfirmed === true && old.address?.source === "verified_ine" && ine && old.address.identitySessionId === row.sessionId && humanUpper(old.address.raw) === ine.raw)
        return { status: "confirmed_ine", saved: { matchesIne: true, address: ine, source: "merchant_recorded" }, ineAddress: ine.raw };
    if (!ine && row?.evidenceStatus === "pending" && typeof identity?.address === "string" && identity.address.trim())
        return { status: "awaiting_evidence", saved: null, ineAddress: null };
    return { status: "required", saved: null, ineAddress: ine?.raw || null };
}

export function prepareDomicileProof(body) {
    const { mimeType, contentBase64 } = body || {};
    if (!["image/jpeg", "image/png", "application/pdf"].includes(mimeType) || typeof contentBase64 !== "string" || !contentBase64.length || contentBase64.length > 5600000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(contentBase64))
        throw failure(400, "PLD_DOCUMENT_INVALID", "Adjunta un comprobante PDF, JPG o PNG de hasta 4 MB.");
    const bytes = Buffer.from(contentBase64, "base64");
    if (!bytes.length || bytes.length > 4 * 1024 * 1024 || bytes.toString("base64") !== contentBase64)
        throw failure(400, "PLD_DOCUMENT_INVALID", "Contenido de comprobante inválido.");
    const id = createHash("sha256").update("address_proof").update(bytes).digest("hex");
    const file = { id, file_type: "address_proof", mime_type: mimeType, size: bytes.length };
    try { validateEvidenceBytes(file, bytes); } catch { throw failure(400, "PLD_DOCUMENT_INVALID", "El contenido no corresponde al tipo de archivo."); }
    return { id, bytes, file };
}

export async function getCurrentDomicile(owner, mongoSession) {
    const read = query => (mongoSession ? query.session(mongoSession) : query).lean();
    const dossier = await read(PldCase.findOne(owner).select("+domicile +profile"));
    const row = dossier?.identitySessionId && await read(PldIdentitySession.findOne({ ...owner, sessionId: dossier.identitySessionId, status: "verified", providerMode: { $ne: "aws_only" } }).select("+identity"));
    const profile = await read(WithdrawalProfile.findOne(owner));
    const identity = row?.identity && decryptJson(row.identity, evidenceContext(row, "identity"));
    if (!row || !identity || profile?.webSiteKycStatus !== "verified" || row.providerId !== profile.kycReferenceId || Number(identity.expiryYear) < new Date().getUTCFullYear() || !Number.isFinite(Number(identity.expiryYear)) || compareNames(identity.legalName, profile.customerName).decision !== "match")
        throw failure(409, "PLD_IDENTITY_REQUIRED", "Primero completa la identificación del titular.");
    return { dossier, row, identity, profile, state: await getDomicileStatus(owner, dossier, row, identity, profile, mongoSession) };
}

/** Conserva la respuesta del titular y vincula exactamente su comprobante a la declaración de domicilio. */
export async function saveWithdrawalDomicile({ owner, session, body, requestId }, { store = storeEvidenceBytes, transaction = inTransaction } = {}) {
    const current = await getCurrentDomicile(owner);
    if (!["required", "rejected"].includes(current.state.status)) return { status: current.state.status, reused: true };
    if (typeof body?.matchesIne !== "boolean") throw failure(400, "PLD_DOMICILE_INVALID", "Confirma si el domicilio de tu identificación es actual.");
    const address = body.matchesIne ? verifiedIneAddress(current.row, current.identity, current.profile) : normalizeDeclaredDomicile(body.address);
    const proof = body.matchesIne ? null : prepareDomicileProof(body);
    const documentOwner = { ...owner, sessionId: "documents" };
    if (proof && await PldDocument.findOne({ ...owner, documentId: proof.id }).lean())
        throw failure(409, "PLD_DOMICILE_DOCUMENT_REUSED", "El archivo ya está en el expediente. Adjunta un comprobante diferente o solicita revisión al comercio.");
    const reference = proof && await store(documentOwner, proof.file, async () => proof.bytes);
    const saved = { identitySessionId: current.row.sessionId, matchesIne: body.matchesIne, address,
        documentId: proof?.id || null, source: "withdrawal_portal", withdrawalSessionId: session.sessionId, confirmedAt: new Date() };
    const encrypted = encryptJson(saved, context(owner));
    await transaction(async mongoSession => {
        const fresh = await getCurrentDomicile(owner, mongoSession);
        const activeQuery = WithdrawalSession.findOne({ ...owner, sessionId: session.sessionId, status: "pending", portalClosedAt: null, expiresAt: { $gt: new Date() }, "pendingPldAccount.clabe": session.pendingPldAccount?.clabe });
        const active = await (mongoSession ? activeQuery.session(mongoSession) : activeQuery).lean();
        if (!active) throw failure(409, "PLD_PORTAL_STAGE_REQUIRED", "La sesión de retiro ya no está disponible.");
        if (fresh.row.sessionId !== current.row.sessionId || !["required", "rejected"].includes(fresh.state.status))
            throw failure(409, "PLD_DOMICILE_CHANGED", "El expediente cambió. Consulta nuevamente tu sesión.");
        if (proof) {
            await PldDocument.create([{ ...documentOwner, documentId: proof.id, category: "address_proof", reference, status: "pending_review", uploadedAt: new Date() }], { session: mongoSession });
            await PldAudit.create([{ ...owner, sessionId: "documents", withdrawalSessionId: session.sessionId, action: "document_uploaded", evidenceId: proof.id, requestId }], { session: mongoSession });
        }
        const profileContext = evidenceContext({ ...owner, sessionId: "case" }, "profile");
        const existing = fresh.dossier.profile && decryptJson(fresh.dossier.profile, profileContext);
        const patch = { domicile: encrypted };
        if (existing) patch.profile = encryptJson({ ...existing, address, addressSource: body.matchesIne ? "verified_ine" : "declared", addressConfirmed: true,
            interiorNumber: address.interiorNumber || null, domicileEvidence: body.matchesIne ? "confirmed_ine" : "pending_review" }, profileContext);
        const updated = await PldCase.updateOne({ ...owner, identitySessionId: current.row.sessionId }, { $set: patch }, { session: mongoSession });
        if (updated.matchedCount !== 1) throw failure(409, "PLD_DOMICILE_CHANGED", "El expediente cambió. Consulta nuevamente tu sesión.");
        await PldAudit.create([{ ...owner, sessionId: "case", withdrawalSessionId: session.sessionId, action: "domicile_confirmed", evidenceId: proof?.id, snapshot: encrypted, requestId }], { session: mongoSession });
    });
    return { status: proof ? "pending_review" : "confirmed_ine" };
}
