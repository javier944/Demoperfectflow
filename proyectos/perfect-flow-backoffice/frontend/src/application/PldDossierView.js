import { element } from "../components/element.js";
import { mexicoDates } from "../utils/MexicoDateFormatter.js";

const LABELS = {
    verified: "Verificado",
    status: "Estado",
    result: "Resultado",
    faceMatch: "Coincidencia facial (%)",
    evidenceStatus: "Evidencias",
    legalName: "Nombre completo",
    nombres: "Nombre(s)",
    apellidoPaterno: "Apellido paterno",
    apellidoMaterno: "Apellido materno",
    fechaNacimiento: "Fecha de nacimiento",
    curp: "CURP",
    expiryYear: "Vigencia",
    documentId: "Número de identificación",
    documentIdType: "Tipo de número documental",
    documentType: "Tipo de identificación",
    documentIssuer: "Autoridad emisora",
    nationalitySource: "Origen de nacionalidad",
    address: "Domicilio",
    matchesIne: "Domicilio coincide con INE",
    city: "Ciudad o población",
    confirmedAt: "Fecha de confirmación",
    countryOfBirth: "País de nacimiento",
    nationality: "Nacionalidad",
    occupation: "Actividad u ocupación",
    phone: "Teléfono",
    email: "Correo",
    street: "Calle",
    exteriorNumber: "Número exterior",
    interiorNumber: "Número interior",
    neighborhood: "Colonia",
    postalCode: "Código postal",
    municipality: "Municipio",
    state: "Estado",
    country: "País",
    raw: "Domicilio de identificación",
    addressConfirmed: "Domicilio confirmado",
    fundsOwnAndOnOwnBehalf: "Fondos propios y actúa por cuenta propia",
    knowsBeneficialOwner: "Conoce beneficiario controlador",
    beneficialOwnerInfoAvailable: "Dispone de datos del beneficiario",
    beneficialOwnerName: "Nombre del beneficiario",
    beneficialOwnerDetails: "Datos disponibles del beneficiario",
    reviewRequired: "Revisión requerida",
    reviewedBy: "Operador revisor",
    reviewedAt: "Fecha de revisión",
    reason: "Motivo",
    evidenceReference: "Referencia de evidencia revisada",
    dataAccurate: "Veracidad declarada",
    privacyNoticeAccepted: "Confirmación del aviso del casino",
    privacyNoticeAcceptanceSource: "Origen de confirmación del aviso",
    privacyNoticeVersion: "Versión de aviso (si fue informada)",
    signatureReference: "Referencia documental",
    acceptedAt: "Fecha de aceptación",
    recordedAt: "Fecha de registro",
    source: "Origen",
    satVerified: "RFC verificado ante SAT",
    pendingNextWithdrawal: "Pendiente para el siguiente retiro",
    checkedAt: "Comprobación",
    verifiedAt: "Verificado el",
    rfc: "RFC"
};

const STATES = {
    validated_ine: "INE validada",
    confirmed_ine: "Confirmado con INE",
    accepted: "Aceptado",
    rejected: "Rechazado",
    required: "Pendiente",
    missing: "Pendiente",
    recorded: "Registradas",
    review_pending: "Revisión pendiente",
    review_rejected: "Revisión rechazada",
    review_accepted: "Revisión aceptada",
    withdrawal_portal: "Sesión de retiro",
    customer_confirmed_at_merchant: "El titular confirma aceptación previa con su casino",
    merchant_recorded: "Registrado por el comercio",
    complete: "Archivadas",
    not_available: "No disponibles",
    pending_review: "Pendiente de revisión",
    sat_provider: "Verificamex / SAT",
    calculated: "Calculado; no verificado",
    verified: "Verificada",
    pending: "Pendiente",
    open: "En captura",
    verifying: "En verificación",
    incomplete: "Incompleto",
    not_evaluated: "No evaluado",
    unavailable: "No disponible",
    review: "En revisión",
    failed: "No validada"
};

const ISO_DATE_VALUE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/;

function formatFieldLabel(key) {
    return LABELS[key] || key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ");
}

function formatFieldValue(value) {
    if (value === null || value === undefined || value === "") {
        return "Pendiente";
    }
    if (typeof value === "boolean") {
        return value ? "Sí" : "No";
    }
    if (typeof value === "string" && Object.hasOwn(STATES, value)) {
        return STATES[value];
    }
    if (typeof value === "string" && ISO_DATE_VALUE.test(value)) {
        return mexicoDates.format(value);
    }
    return String(value);
}

/** Presenta el expediente PLD del titular y permite exportarlo en PDF o ZIP autenticado. */
export default class PldDossierView {
    constructor({ apiUrl, headers, customerId, isCurrent, onError }) {
        this.apiUrl = apiUrl;
        this.headers = headers;
        this.customerId = customerId;
        this.isCurrent = isCurrent;
        this.onError = onError;
    }

    section(container, title, value) {
        const box = element("section", "pld-dossier__section");
        box.append(element("h4", "", title));
        const grid = element("dl", "pld-dossier__grid");

        const appendFields = (object, prefix = "") => {
            if (!object || typeof object !== "object") {
                const row = element("div");
                row.append(
                    element("dt", "", prefix || "Estado"),
                    element("dd", "", formatFieldValue(object))
                );
                grid.append(row);
                return;
            }

            for (const [key, item] of Object.entries(object)) {
                const name = prefix ? prefix + " / " + formatFieldLabel(key) : formatFieldLabel(key);
                if (Array.isArray(item)) {
                    if (!item.length) {
                        appendFields("Sin registros", name);
                    } else {
                        item.forEach((entry, index) => appendFields(entry, name + " " + (index + 1)));
                    }
                } else if (item && typeof item === "object") {
                    appendFields(item, name);
                } else {
                    appendFields(item, name);
                }
            }
        };

        appendFields(value);
        box.append(grid);
        container.append(box);
    }

    async download(format, button, otherButton, status) {
        if (button.disabled || !this.isCurrent()) {
            return;
        }
        button.disabled = true;
        otherButton.disabled = true;
        status.textContent = "Preparando expediente " + format.toUpperCase() + "...";

        try {
            const urlPath =
                this.apiUrl +
                "/api/pld/expedients/" +
                encodeURIComponent(this.customerId) +
                "/export/" +
                format;
            const response = await fetch(urlPath, {
                headers: this.headers(),
                cache: "no-store",
                signal: AbortSignal.timeout(180000)
            });

            if (!response.ok) {
                const result = await response.json().catch(() => null);
                throw new Error(result?.message || "No fue posible exportar el expediente.");
            }

            const expectedMime = format === "pdf" ? "application/pdf" : "application/zip";
            if (!response.headers.get("Content-Type")?.includes(expectedMime)) {
                throw new Error("La respuesta no contiene el archivo esperado.");
            }

            const blob = await response.blob();
            if (!this.isCurrent()) {
                return;
            }

            const objectUrl = URL.createObjectURL(blob);
            const anchor = element("a");
            anchor.href = objectUrl;
            anchor.download = "Perfect-Flow-Expediente-PLD." + format;
            anchor.click();
            setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
            status.textContent = "Archivo listo.";
        } catch (error) {
            if (this.isCurrent()) {
                status.textContent = error.message;
                this.onError?.(error.message);
            }
        } finally {
            button.disabled = false;
            otherButton.disabled = false;
        }
    }

    render(container, data) {
        const root = element("section", "pld-dossier");
        const hero = element("header", "pld-dossier__hero");
        const title = element("div");
        title.append(
            element("p", "pld-dossier__eyebrow", "PERFECT FLOW · CONFIDENCIAL"),
            element("h3", "", data.identityData?.legalName || "Expediente del cliente"),
            element("p", "", "Casino en línea · México · Usuario " + this.customerId)
        );

        const actions = element("div", "pld-dossier__actions");
        const pdfButton = element("button", "button button--primary", "Crear PDF");
        const zipButton = element("button", "button button--secondary", "Descargar ZIP");
        pdfButton.type = "button";
        zipButton.type = "button";

        const status = element("p");
        status.setAttribute("role", "status");
        pdfButton.onclick = () => this.download("pdf", pdfButton, zipButton, status);
        zipButton.onclick = () => this.download("zip", zipButton, pdfButton, status);

        actions.append(pdfButton, zipButton);
        hero.append(title, actions);
        root.append(hero, status);

        const indicators = element("div", "pld-dossier__indicators");
        const signedDeclaration = (data.documents || []).some(
            doc => doc.type === "beneficial_owner_declaration" && doc.status === "accepted"
        );
        const rfcLabel = data.fiscal?.verified
            ? "Verificado"
            : data.fiscal?.pendingNextWithdrawal
                ? "Pendiente para el siguiente retiro"
                : "Pendiente";

        const indicatorItems = [
            ["Identidad", formatFieldValue(data.identity?.status), data.identity?.verified],
            ["RFC SAT", rfcLabel, data.fiscal?.verified],
            ["Datos", data.profileRecorded ? "Registrados" : "Pendientes", data.profileRecorded],
            ["Domicilio", formatFieldValue(data.domicile?.status), ["confirmed_ine", "accepted"].includes(data.domicile?.status)],
            ["Declaraciones", formatFieldValue(data.declarationsStatus), ["recorded", "review_accepted"].includes(data.declarationsStatus)],
            ["Constancia firmada", signedDeclaration ? "Revisada" : "Pendiente", signedDeclaration]
        ];

        for (const [name, value, ok] of indicatorItems) {
            const card = element("div", "pld-dossier__indicator");
            card.append(
                element("span", "", name),
                element("strong", ok ? "pld-dossier__ok" : "pld-dossier__pending", value)
            );
            indicators.append(card);
        }
        root.append(indicators);

        const reviewNotice = element("div", "pld-dossier__notice");
        reviewNotice.append(
            element("strong", "", "Revisión documental del casino · LFPIORPI, artículo 17, fracción I"),
            element(
                "p",
                "",
                "Identificación: 325 UMA. Aviso: 645 UMA. Aplican a los actos y operaciones de juegos con apuesta según su naturaleza y acumulación, no sólo al retiro. El expediente debe integrarse previamente cuando corresponda al operar por internet."
            ),
            element(
                "p",
                "",
                "El monitoreo de pagos de Perfect Flow es parcial: el casino debe aportar su historial de apuestas, premios y demás operaciones, así como la evaluación de riesgo, listas/PEP y seguimiento de avisos. Los estados de identidad no certifican el cumplimiento integral."
            ),
            element(
                "p",
                "",
                "La constancia sobre beneficiario controlador debe conservarse con la firma correspondiente. Si el titular conoce a otra persona beneficiaria, identifica y documenta cuando disponga de la información. La versión del aviso es una referencia de trazabilidad, no una firma."
            )
        );
        if (data.declarations?.knowsBeneficialOwner === true) {
            reviewNotice.append(
                element(
                    "p",
                    "",
                    "Atención: el titular declaró conocer a un beneficiario controlador. Revisar identificación y documentación."
                )
            );
        }
        if (data.declarations?.fundsOwnAndOnOwnBehalf === false) {
            reviewNotice.append(
                element(
                    "p",
                    "",
                    "Atención: el titular indicó que los fondos no le pertenecen o no actúa por cuenta propia. Se requiere revisión documentada."
                )
            );
        }
        root.append(reviewNotice);

        const sections = [
            ["Identidad oficial", data.identityData],
            [
                "Resultado de verificación",
                {
                    status: data.identity?.status,
                    result: data.identity?.result,
                    faceMatch: data.identity?.faceMatch,
                    evidenceStatus: data.identity?.evidenceStatus
                }
            ],
            ["Datos fiscales", data.fiscalData || data.fiscal],
            ["Domicilio confirmado por el titular", data.domicile],
            ["Datos y domicilio", data.profile],
            ["Declaraciones", data.declarations],
            ["Revisión documentada de declaraciones", data.declarationsReview || { status: data.declarationsStatus }],
            ["Consentimiento", data.consent],
            ["Pagos observados por Perfect Flow (no historial íntegro de juego)", data.operationalActivity]
        ];
        for (const [name, value] of sections) {
            this.section(root, name, value);
        }

        container.append(root);
    }
}
