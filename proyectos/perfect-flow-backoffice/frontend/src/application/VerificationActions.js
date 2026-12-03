import { API_URL } from "../config.js";
import { ChangesModal } from "../components/ChangesModal.js";

// El idioma solo cambia la presentación: conserva valores de formularios y cuerpos enviados.
// El idioma solo cambia la presentación: conserva valores de formularios y cuerpos enviados.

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
                    const _httpResponse = await fetch(API_URL + `/api/verifications/${record._id}/decision`, {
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
                    const response = _responseData;
                    this.alertModal.open(response.data?.message || "Decisión guardada.", "Decisión registrada");
                    await this.reload("validations", this.reportState.currentFilters, this.reportState.currentPageNumber);
                } catch (error) {
                    this.showError(error);
                    throw error;
                }
            }
        });
    };
    /**
      * Construye la tarjeta de un indicador del panel.
      */
}
