import { element } from "../components/element.js";
import { mexicoDates } from "../utils/MexicoDateFormatter.js";

/** Presenta únicamente archivos del expediente interno, agrupados por intento. */
const evidenceType = {
    INE_FRONT: ["INE - frente", "ine-frente"],
    ID_FRONT: ["Identificación - frente", "identificacion-frente"],
    INE_BACK: ["INE - reverso", "ine-reverso"],
    INE_FRONT_ORIGINAL: ["INE - captura frontal original", "ine-frente-original"],
    INE_BACK_ORIGINAL: ["INE - captura posterior original", "ine-reverso-original"],
    ID_BACK: ["Identificación - reverso", "identificacion-reverso"],
    FACE: ["Selfie", "selfie"],
    CROP_DOCUMENT_PORTRAIT: ["Retrato del documento", "retrato-documento"],
    CROP_LIVE_PORTRAIT: ["Retrato de la prueba de vida", "retrato-prueba-vida"],
    LIVENESS_AUDIT_1: ["Prueba de vida · Auditoría 1", "liveness-auditoria-1"],
    LIVENESS_AUDIT_2: ["Prueba de vida · Auditoría 2", "liveness-auditoria-2"],
    LIVENESS_AUDIT_3: ["Prueba de vida · Auditoría 3", "liveness-auditoria-3"],
    LIVENESS_AUDIT_4: ["Prueba de vida · Auditoría 4", "liveness-auditoria-4"],
    PDF_VERIFICATION_REPORT: ["Reporte de verificación", "reporte-verificacion"],
    VIDEO: ["Video de verificación", "video-verificacion"],
    address_proof: ["Comprobante de domicilio", "domicilio"],
    fiscal_certificate: ["Constancia fiscal", "constancia-fiscal"],
    curp_certificate: ["Constancia CURP", "constancia-curp"],
    beneficial_owner_declaration: ["Constancia firmada de beneficiario controlador", "constancia-beneficiario"],
    beneficial_owner_identification: ["Documentación de beneficiario controlador", "identificacion-beneficiario"],
    representation_document: ["Documento de representación", "representacion"],
    privacy_notice_evidence: ["Evidencia de aceptación del aviso", "aviso-privacidad"],
    other_identification: ["Identificación adicional", "identificacion-adicional"]
};

const mimeExtensions = {
    "application/pdf": "pdf",
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "video/mp4": "mp4",
    "video/webm": "webm"
};

const attemptStates = {
    verified: "Validada",
    review: "En revisión",
    failed: "Rechazada",
    unavailable: "No disponible",
    open: "Pendiente",
    verifying: "Verificando",
    creating: "Creando"
};

const archiveStates = {
    complete: "Evidencias archivadas",
    pending: "Archivo de evidencias pendiente",
    not_available: "El proveedor no entregó evidencias"
};

const documentStates = {
    provider_evidence: "Evidencia protegida",
    pending_review: "Pendiente de revisión",
    accepted: "Aceptada",
    rejected: "Rechazada"
};

const validStorageId = value => typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);

const fileType = file =>
    Object.hasOwn(evidenceType, file.type)
        ? evidenceType[file.type]
        : [/^[A-Za-z0-9_-]{1,80}$/.test(file.type || "") ? file.type : "Documento", "evidencia"];

const formatBytes = size => {
    if (!Number.isFinite(size) || size <= 0) {
        return null;
    }
    if (size < 1024 * 1024) {
        return Math.max(1, Math.round(size / 1024)) + " KB";
    }
    return (size / (1024 * 1024)).toFixed(2) + " MB";
};

export const evidenceFileName = file => {
    if (!validStorageId(file?.storageId) || !Object.hasOwn(mimeExtensions, file.mimeType)) {
        return null;
    }
    return "pld-" + fileType(file)[1] + "-" + file.storageId.slice(0, 12).toLowerCase() + "." + mimeExtensions[file.mimeType];
};

export default class PldEvidenceView {
    constructor({ customerId, apiUrl, headers, onError, renderReview, request = (...args) => fetch(...args) }) {
        this.customerId = customerId;
        this.apiUrl = apiUrl;
        this.headers = headers;
        this.onError = onError;
        this.renderReview = renderReview;
        this.request = request;
    }

    render(container, data, selectedSessionId) {
        const section = element("section", "pld-evidence");
        section.append(element("h4", "", "Evidencias protegidas"));

        const attempts = Array.isArray(data.identityAttempts) ? [...data.identityAttempts] : [];
        const selectedIndex = attempts.findIndex(attempt => attempt.sessionId === selectedSessionId);
        if (selectedIndex > 0) {
            attempts.unshift(...attempts.splice(selectedIndex, 1));
        }

        const displayed = new Set();
        for (const attempt of attempts) {
            const selected = attempt.sessionId === selectedSessionId;
            const card = element(
                "article",
                selected ? "pld-evidence__attempt pld-evidence__attempt--selected" : "pld-evidence__attempt"
            );
            card.append(
                element("h5", "", "Intento de identidad · " + (attemptStates[attempt.status] || "Estado no informado")),
                element("p", "pld-evidence__meta", "Sesión: " + String(attempt.sessionId || "—"))
            );
            if (attempt.createdAt) {
                card.append(element("p", "pld-evidence__meta", "Fecha: " + mexicoDates.format(attempt.createdAt)));
            }
            if (attempt.providerMode) {
                const modeNames = {
                    verificamex_v3: "Verificamex integral",
                    aws_verificamex_hybrid: "Amazon AWS + Verificamex oficial (INE/CURP)",
                    aws_only: "Solo Amazon AWS (sin validación oficial INE/CURP)"
                };
                const providerLabel = (modeNames[attempt.providerMode] || attempt.providerMode) +
                    (attempt.fallbackUsed ? " · Respaldo automático utilizado" : "");
                card.append(element("p", "pld-evidence__meta", "Proveedor: " + providerLabel));
            }
            if (Array.isArray(attempt.uncoveredServices) && attempt.uncoveredServices.length) {
                card.append(element("p", "pld-evidence__meta", "Servicios descubiertos: " + attempt.uncoveredServices.join(", ")));
            }
            if (attempt.providerStatus === "FINISHED" && attempt.result === 100) {
                const okName = ["aws_verificamex_hybrid", "aws_only"].includes(attempt.providerMode) ? "Amazon AWS" : "Verificamex";
                card.append(element("p", "pld-evidence__meta", okName + ": verificación exitosa (100/100)"));
            } else if (Number.isFinite(attempt.result)) {
                card.append(element("p", "pld-evidence__meta", "Resultado proveedor: " + attempt.result + "/100"));
            }
            if (Number.isFinite(attempt.awsConfidence)) {
                card.append(element("p", "pld-evidence__meta", "Prueba de vida AWS: " + attempt.awsConfidence.toFixed(2) + "%"));
            }
            if (Number.isFinite(attempt.faceMatch)) {
                card.append(element("p", "pld-evidence__meta", "Coincidencia facial: " + attempt.faceMatch.toFixed(2) + "%"));
            }
            if (attempt.reason) {
                const reasonText = attempt.reason === "PREVIOUS_IDENTITY_CONFLICT"
                    ? "Diferencia con los datos de identidad anteriores"
                    : String(attempt.reason);
                card.append(element("p", "pld-evidence__meta", "Motivo: " + reasonText));
            }
            const archiveStatus = archiveStates[attempt.evidenceStatus] || "Estado de archivo no informado";
            card.append(element("p", "pld-evidence__archive-state", archiveStatus));

            const files = Array.isArray(attempt.files) ? attempt.files : [];
            for (const file of files) {
                if (!validStorageId(file?.storageId) || displayed.has(file.storageId)) {
                    continue;
                }
                displayed.add(file.storageId);
                card.append(this.fileCard(file));
            }
            if (!files.some(file => validStorageId(file?.storageId))) {
                card.append(element("p", "", "Aún no hay archivos protegidos para descargar."));
            }
            section.append(card);
        }

        const other = element("article", "pld-evidence__attempt");
        other.append(
            element("h5", "", attempts.length ? "Documentos adicionales del expediente" : "Documentos del expediente")
        );
        let count = 0;
        for (const file of Array.isArray(data.documents) ? data.documents : []) {
            if (!validStorageId(file?.storageId) || displayed.has(file.storageId)) {
                continue;
            }
            displayed.add(file.storageId);
            other.append(this.fileCard(file));
            count++;
        }
        if (count > 0 || !attempts.length) {
            if (!count) {
                other.append(element("p", "", "Aún no hay archivos protegidos para descargar."));
            }
            section.append(other);
        }

        container.append(section);
        return section;
    }

    fileCard(file) {
        const card = element("div", "pld-evidence__file");
        const description = element("div");
        description.append(element("strong", "", fileType(file)[0]));

        const meta = [
            typeof file.mimeType === "string" && file.mimeType.startsWith("video/") ? "Video" : null,
            formatBytes(file.size),
            documentStates[file.status] || null
        ].filter(Boolean).join(" · ");
        if (meta) {
            description.append(element("p", "pld-evidence__meta", meta));
        }

        const name = evidenceFileName(file);
        const button = element("button", "button button--secondary", name ? "Descargar" : "Formato no disponible");
        button.type = "button";
        button.disabled = !name;
        button.setAttribute("aria-label", "Descargar " + fileType(file)[0]);
        if (name) {
            button.onclick = () => this.download(file, name, button);
        }

        card.append(description, button);
        if (file.documentId && file.status === "pending_review" && this.renderReview) {
            const review = element("div", "pld-evidence__review");
            this.renderReview(review, file);
            card.append(review);
        }
        return card;
    }

    async download(file, name, button) {
        button.disabled = true;
        let url;
        try {
            const path =
                "/api/pld/expedients/" +
                encodeURIComponent(this.customerId) +
                "/files/" +
                encodeURIComponent(file.storageId);
            const response = await this.request(this.apiUrl + path, {
                headers: this.headers(),
                cache: "no-store",
                signal: AbortSignal.timeout(25000)
            });
            const mimeType = (response.headers?.get("content-type") || "").split(";")[0].trim().toLowerCase();
            if (!response.ok || mimeType !== file.mimeType) {
                throw new Error("No fue posible descargar la evidencia.");
            }
            url = URL.createObjectURL(await response.blob());
            const link = element("a");
            link.href = url;
            link.download = name;
            link.click();
        } catch (error) {
            this.onError?.(error.message);
        } finally {
            if (url) {
                setTimeout(() => URL.revokeObjectURL(url), 1000);
            }
            button.disabled = false;
        }
    }
}
