import { API_URL } from "../config.js";
import { element } from "../components/element.js";
import { Inputs } from "../components/Inputs.js";
import { ChangesModal } from "../components/ChangesModal.js";
/**
  * Coordina navegación, estado de sesión y utilidades compartidas de la interfaz.
  * Las funciones de evento son campos flecha para conservar la instancia al pasarlas al DOM.
  */

export default class VerificationActions {
    constructor({
        mainContent,
        setTitle,
        alertModal,
        showError,
        reportState,
        reload
    }) {
        Object.assign(this, {
            mainContent,
            setTitle,
            alertModal,
            showError,
            reportState,
            reload
        });
        this.decisionModal = new ChangesModal();
    }
    /**
      * Abre el formulario utilizado para aportar evidencia administrativa.
      */
    showEvidenceForm = record => {
        this.mainContent.replaceChildren();
        this.setTitle("Evidencia bancaria", "Solo registrar documentos independientes verificables para revisión. No se aprueba automáticamente.");
        this.mainContent.appendChild(element("p", "infoText", `Verificación ${record._id} · Cliente ${record.clientId} · ${record.status}`));
        const form = element("form", "adminForm");
        const evidenceNameClass = new Inputs({
            id: "evidenceName",
            labelTextContent: "Titular confirmado por el banco (no declarado por el jugador)"
        });
        const evidenceSourceClass = new Inputs({
            id: "evidenceSource",
            labelTextContent: "Tipo de evidencia",
            options: [{
                value: "bank_document",
                text: "Documento bancario"
            }, {
                value: "bank_confirmation",
                text: "Confirmación directa del banco"
            }, {
                value: "processor_certificate",
                text: "Certificado del procesador"
            }]
        });
        const evidenceReferenceClass = new Inputs({
            id: "evidenceReference",
            labelTextContent: "Referencia verificable del documento o confirmación"
        });
        const evidenceReasonClass = new Inputs({
            id: "evidenceReason",
            labelTextContent: "Justificación y revisión (mínimo 12 caracteres)"
        });
        evidenceNameClass.render(form);
        evidenceSourceClass.render(form);
        evidenceReferenceClass.render(form);
        evidenceReasonClass.render(form);
        const button = element("button", "button button--primary", "Registrar para revisión");
        button.type = "submit";
        form.appendChild(button);
        form.addEventListener("submit", async event => {
            event.preventDefault();
            button.disabled = true;
            try {
                const _httpResponse = await fetch(API_URL + `/api/verifications/${record._id}/evidence`, {
                    method: "PATCH",
                    headers: {
                        Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`,
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        clientId: record.clientId,
                        beneficiaryName: evidenceNameClass.input.value.trim(),
                        evidenceSource: evidenceSourceClass.input.value,
                        evidenceReference: evidenceReferenceClass.input.value.trim(),
                        reason: evidenceReasonClass.input.value.trim()
                    }),
                    signal: AbortSignal.timeout(20000)
                });
                const _responseData = await _httpResponse.json();
                if (!_httpResponse.ok) {
                    const error = new Error(_responseData.message || "No fue posible completar la operación.");
                    error.status = _httpResponse.status;
                    error.code = _responseData.code;
                    error.requestId = _responseData.requestId || _httpResponse.headers.get("x-request-id");
                    error.upstreamRequestId = _responseData.upstreamRequestId;
                    throw error;
                }
                if (!_responseData || _responseData.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
                this.alertModal.open("Evidencia registrada para revisión. La cuenta continúa sin autorización de retiro.");
                this.reload("validations", this.reportState.currentFilters, this.reportState.currentPageNumber);
            } catch (error) {
                this.showError(error);
            } finally {
                button.disabled = false;
            }
        });
        const cancel = element("button", "button button--secondary", "Volver a validaciones");
        cancel.type = "button";
        cancel.addEventListener("click", () => this.reload("validations", this.reportState.currentFilters, this.reportState.currentPageNumber));
        form.appendChild(cancel);
        this.mainContent.appendChild(form);
    };
    /**
      * Abre el formulario de decisión administrativa para la operación seleccionada.
      */

    /**
      * Abre el formulario de decisión administrativa para la operación seleccionada.
      */
    showDecision = async record => {
        this.decisionModal.open({
            context: `Cliente ${record.clientId} · jugador ${record.websiteUsernameId} · verificación ${record._id}`,
            /**
              * Procesa el envío del formulario con la acción configurada.
              */
            onSubmit: async ({
                status,
                reason
            }) => {
                try {
                    const _httpResponse2 = await fetch(API_URL + `/api/verifications/${record._id}/decision`, {
                        method: "PATCH",
                        headers: {
                            Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`,
                            "Content-Type": "application/json"
                        },
                        body: JSON.stringify({
                            clientId: record.clientId,
                            status,
                            reason
                        }),
                        signal: AbortSignal.timeout(20000)
                    });
                    const _responseData2 = await _httpResponse2.json();
                    if (!_httpResponse2.ok) {
                        const error = new Error(_responseData2.message || "No fue posible completar la operación.");
                        error.status = _httpResponse2.status;
                        error.code = _responseData2.code;
                        error.requestId = _responseData2.requestId || _httpResponse2.headers.get("x-request-id");
                        error.upstreamRequestId = _responseData2.upstreamRequestId;
                        throw error;
                    }
                    if (!_responseData2 || _responseData2.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
                    const response = _responseData2;
                    this.alertModal.open(response.data?.message || "Decisión guardada.", "Decisión registrada");
                    await this.reload("validations", this.reportState.currentFilters, this.reportState.currentPageNumber);
                } catch (error) {
                    if (error.code === "INSUFFICIENT_BANK_EVIDENCE") {
                        this.alertModal.open("No puede autorizarse sin evidencia bancaria verificable. Registra evidencia independiente para revisión antes de aprobar.");
                    } else {
                        this.showError(error);
                    }
                    throw error;
                }
            }
        });
    };
    /**
      * Construye la tarjeta de un indicador del panel.
      */
}
