import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import mongoose from "mongoose";
import { once } from "node:events";

const problem = message => Object.assign(new Error(message), { status: 503, code: "PLD_STORAGE_UNAVAILABLE" });
const maxDocumentBytes = 8 * 1024 * 1024;
const maxVideoBytes = 32 * 1024 * 1024;
const maxEvidenceBytes = mime => ["video/mp4", "video/webm"].includes(mime) ? maxVideoBytes : maxDocumentBytes;
export function evidenceKey(value = process.env.PLD_EVIDENCE_KEY) {
    if (typeof value !== "string" || !/^[a-f0-9]{64}$/i.test(value)) throw problem("Configura PLD_EVIDENCE_KEY para conservar las evidencias.");
    return Buffer.from(value, "hex");
}
export function sealEvidence(bytes, context, key = evidenceKey()) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(context));
    const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}
export function openEvidence(bytes, context, key = evidenceKey()) {
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
}
export const evidenceContext = (owner, fileId) => JSON.stringify([owner.clientId, owner.websiteUsernameId, owner.sessionId, fileId]);
export const encryptJson = (value, context) => sealEvidence(Buffer.from(JSON.stringify(value)), context).toString("base64");
export const decryptJson = (value, context) => JSON.parse(openEvidence(Buffer.from(value, "base64"), context).toString("utf8"));
const bucket = () => new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: "pld_evidence" });
const allowedMime = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf", "video/mp4", "video/webm"]);
const safeFileId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(value);

/** Lee longitudes EBML acotadas sin interpretar el contenido de audio o video. */
function ebmlLength(bytes, offset, limit = bytes.length) {
    const first = bytes[offset];
    if (!first || offset >= limit) return null;
    let width = 1, marker = 0x80;
    while (!(first & marker)) { marker >>= 1; width++; }
    if (offset + width > limit) return null;
    let value = BigInt(first & (marker - 1));
    for (let index = 1; index < width; index++) value = (value << 8n) | BigInt(bytes[offset + index]);
    const unknown = value === (1n << BigInt(width * 7)) - 1n;
    if (!unknown && value > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    return { width, size: unknown ? null : Number(value) };
}

function isWebm(bytes) {
    if (bytes.subarray(0, 4).toString("hex") !== "1a45dfa3") return false;
    const header = ebmlLength(bytes, 4);
    if (!header || !header.size || header.size > 4096) return false;
    let offset = 4 + header.width;
    const end = offset + header.size;
    if (end > bytes.length) return false;
    // EBML también es el contenedor de Matroska: exigir el DocType webm real.
    let webm = false;
    while (offset < end) {
        const first = bytes[offset];
        if (!first) return false;
        let idWidth = 1, marker = 0x80;
        while (!(first & marker)) { marker >>= 1; idWidth++; }
        if (idWidth > 4 || offset + idWidth > end) return false;
        const id = bytes.subarray(offset, offset + idWidth).toString("hex");
        offset += idWidth;
        const length = ebmlLength(bytes, offset, end);
        if (!length || length.size === null) return false;
        offset += length.width;
        if (length.size > end - offset) return false;
        if (id === "4282") {
            if (webm || length.size !== 4 || bytes.subarray(offset, offset + length.size).toString("ascii") !== "webm") return false;
            webm = true;
        }
        offset += length.size;
    }
    // La cabecera no basta: el elemento Segment contiene la evidencia audiovisual.
    if (!webm || bytes.subarray(end, end + 4).toString("hex") !== "18538067") return false;
    const segment = ebmlLength(bytes, end + 4);
    const available = segment && bytes.length - end - 4 - segment.width;
    return Boolean(segment && available > 0 && (segment.size === null || segment.size > 0 && segment.size <= available));
}

export async function downloadProviderFile(file, send = fetch) {
    let url;
    try { url = new URL(file.url); }
    catch { throw problem("El enlace del archivo del proveedor no es válido."); }
    const maxBytes = maxEvidenceBytes(file.mime_type);
    if (url.protocol !== "https:" || url.hostname !== "storage.googleapis.com" || url.username || url.password || url.port ||
        !safeFileId(file.id) || !allowedMime.has(file.mime_type) || !Number.isInteger(file.size) || file.size <= 0 || file.size > maxBytes)
        throw problem("El archivo del proveedor no cumple las condiciones de almacenamiento.");
    const response = await send(url, { signal: AbortSignal.timeout(30000), redirect: "error", cache: "no-store" });
    if (!response.ok || !response.body) throw problem("No se pudo recuperar el archivo de identidad.");
    const chunks = [];
    let total = 0;
    for await (const chunk of response.body) {
        total += chunk.length;
        if (total > maxBytes || total > file.size) throw problem("La evidencia supera el tamaño declarado.");
        chunks.push(Buffer.from(chunk));
    }
    const bytes = Buffer.concat(chunks);
    validateEvidenceBytes(file, bytes);
    return bytes;
}
export function validateEvidenceBytes(file, bytes) {
    if (!Buffer.isBuffer(bytes) || !allowedMime.has(file.mime_type) || bytes.length <= 0 || bytes.length > maxEvidenceBytes(file.mime_type) || bytes.length !== file.size || (file.mime_type === "application/pdf" && bytes.subarray(0, 5).toString() !== "%PDF-") ||
        (file.mime_type === "image/jpeg" && !(bytes[0] === 255 && bytes[1] === 216)) ||
        (file.mime_type === "image/png" && bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") ||
        (file.mime_type === "image/webp" && !(bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP")) ||
        (file.mime_type === "video/mp4" && bytes.subarray(4, 8).toString() !== "ftyp") ||
        (file.mime_type === "video/webm" && !isWebm(bytes)))
        throw problem("El archivo no coincide con su formato o tamaño declarado.");
    return bytes;
}
/** GridFS almacena únicamente ciphertext, no URLs temporales ni documentos en el filesystem. */
export async function archiveProviderFile(owner, file, send = fetch) {
    return storeEvidenceBytes(owner, file, () => downloadProviderFile(file, send));
}
export async function storeEvidenceBytes(owner, file, loadBytes) {
    const context = evidenceContext(owner, file.id);
    const storageId = createHash("sha256").update(context).digest("hex");
    const storage = bucket();
    const existing = await storage.find({ _id: storageId }).next();
    if (existing) return existing.metadata.reference;
    const bytes = validateEvidenceBytes(file, await loadBytes());
    const reference = { providerFileId: file.id, type: String(file.file_type).slice(0, 80), mimeType: file.mime_type,
        size: bytes.length, digest: createHash("sha256").update(bytes).digest("hex"), storageId };
    const encrypted = sealEvidence(bytes, context);
    const stream = storage.openUploadStreamWithId(storageId, storageId, { metadata: { reference, clientId: owner.clientId, websiteUsernameId: owner.websiteUsernameId } });
    stream.end(encrypted);
    await once(stream, "finish");
    return reference;
}
export async function readArchivedFile(owner, reference) {
    const context = evidenceContext(owner, reference.providerFileId);
    if (createHash("sha256").update(context).digest("hex") !== reference.storageId) throw problem("Referencia de evidencia inválida.");
    const maxBytes = maxEvidenceBytes(reference.mimeType);
    if (!allowedMime.has(reference.mimeType) || !Number.isInteger(reference.size) || reference.size <= 0 || reference.size > maxBytes)
        throw problem("Referencia de evidencia fuera de límites.");
    const chunks = [];
    let size = 0;
    for await (const chunk of bucket().openDownloadStream(reference.storageId)) {
        size += chunk.length;
        if (size > reference.size + 28) throw problem("Evidencia fuera de límites.");
        chunks.push(chunk);
    }
    const bytes = openEvidence(Buffer.concat(chunks), context);
    if (createHash("sha256").update(bytes).digest("hex") !== reference.digest) throw problem("No coincide la integridad de la evidencia.");
    return validateEvidenceBytes({ mime_type: reference.mimeType, size: reference.size }, bytes);
}
