import { API_URL } from "../config.js";
import BillingAccount from "../components/BillingAccount.js";
import { element } from "../components/element.js";
// El idioma solo cambia la presentación: conserva valores de formularios y cuerpos enviados.

/**
  * Presenta consultas, filtros y estados de los reportes sin generar eventos facturables.
  * Las funciones de evento son campos flecha para conservar la instancia al pasarlas al DOM.
  * @param {Object} options Contenedor, sesión y acciones explícitas que necesita esta pantalla.
  */

/** Pantalla BillingAccountView: consulta datos y presenta su resultado; no genera cargos por consultar. */
export default class BillingAccountView {
    constructor({
        mainContent,
        setTitle,
        showError
    }) {
        this.mainContent = mainContent;
        this.setTitle = setTitle;
        this.showError = showError;
    }
    /**
      * Muestra el estado de cuenta comercial sin alterar los registros de origen.
      */
    renderBillingAccount = async () => {
        this.mainContent.replaceChildren();
        this.setTitle("Estado de cuenta", "Cierres mensuales y pagos de tu comercio, exclusivamente en USD.");
        const loading = element("p", "infoText", "Consultando saldo comercial en Enterprise...");
        this.mainContent.appendChild(loading);
        try {
            const _httpResponse = await fetch(API_URL + "/api/billing/account", {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`
                },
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
            loading.remove();
            // Sin callback de pago: el cliente solo puede consultar sus propios cierres.
            const account = new BillingAccount({
                account: response.data
            });
            account.render(this.mainContent);
        } catch (error) {
            loading.remove();
            this.showError(error);
        }
    };
}
