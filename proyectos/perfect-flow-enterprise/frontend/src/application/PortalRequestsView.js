import { API_URL } from "../config.js";
import { chart, groupValues } from "../utils/ChartPresentation.js";
import { formatField } from "../utils/ReportFields.js";
import { element } from "../components/element.js";
import { Inputs } from "../components/Inputs.js";

/** Agrupa solicitudes por estado con los registros recibidos. */
function SolicitudesPorEstadoChart(rows) { return chart("Solicitudes por estado", groupValues(rows, row => formatField(row.status, "status"), row => 1), "Datos de la consulta actual."); }

/**
    * Presenta y resuelve solicitudes de acceso al portal de documentación.
    * Las funciones de evento son campos flecha para conservar la instancia al pasarlas al DOM.
    * @param {Object} options Contenedor, sesión y acciones explícitas que necesita esta pantalla.
    */
export default class PortalRequestsView {
    constructor({
        mainContent,
        setTitle,
        session,
        showError
    }) {
        this.mainContent = mainContent;
        this.setTitle = setTitle;
        this.session = session;
        this.showError = showError;
    }
    /**
        * Muestra las solicitudes y permisos de acceso al portal.
        */
    renderPortalAccess = async () => {
        this.mainContent.replaceChildren();
        this.setTitle("Acceso a documentación", "Las cuentas nuevas permanecen pendientes hasta que un administrador las apruebe.");
        try {
            const _httpResponse = await fetch(API_URL + "/api/enterprise/access/requests?limit=100", {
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
            const result = _responseData;
            this.mainContent.appendChild(SolicitudesPorEstadoChart(result.data.rows.map(user => ({
                status: formatField(user.status, "status")
            }))));
            for (const user of result.data.rows) {
                const card = element("section", "users__card");
                card.appendChild(element("h3", "users__card-title", `${user.companyName} · ${user.email}`));
                card.appendChild(element("p", "infoText", `Estado: ${formatField(user.status, "status")} · ID de empresa: ${user.clientId || "sin asignar"}`));
                if (this.session.currentUser.role === "admin") {
                    const form = element("form", "adminForm");
                    const status = new Inputs({
                        id: `status-${user.id}`,
                        labelTextContent: "Decisión",
                        options: [{
                            value: "approved",
                            text: "Aprobar"
                        }, {
                            value: "rejected",
                            text: "Rechazar"
                        }, {
                            value: "suspended",
                            text: "Suspender"
                        }]
                    });
                    const clientId = new Inputs({
                        id: `client-${user.id}`,
                        labelTextContent: "clientId comercial (opcional)"
                    });
                    clientId.input.value = user.clientId || "";
                    status.render(form);
                    clientId.render(form);
                    const button = element("button", "button button--primary", "Guardar decisión");
                    button.type = "submit";
                    form.appendChild(button);
                    form.addEventListener("submit", async event => {
                        event.preventDefault();
                        button.disabled = true;
                        try {
                            const _httpResponse2 = await fetch(API_URL + `/api/enterprise/access/requests/${user.id}`, {
                                method: "PATCH",
                                headers: {
                                    Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`,
                                    "Content-Type": "application/json"
                                },
                                body: JSON.stringify({
                                    status: status.input.value,
                                    clientId: clientId.input.value.trim()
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
                            await this.renderPortalAccess();
                        } catch (error) {
                            this.showError(error);
                        } finally {
                            button.disabled = false;
                        }
                    });
                    card.appendChild(form);
                }
                this.mainContent.appendChild(card);
            }
            if (!result.data.rows.length) {
                this.mainContent.appendChild(element("p", "infoText", "Sin solicitudes de acceso."));
            }
        } catch (error) {
            this.showError(error);
        }
    };
}
