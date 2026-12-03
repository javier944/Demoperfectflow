import "../styles/index.css";
import "../styles/operations.css";
import { startPage } from "../application/startPage.js";
import RiskPolicyView from "../application/RiskPolicyView.js";
import { element } from "../components/element.js";

/** Configuración central. Enterprise consulta el comercio elegido, el Backoffice permite editar según rol. */
export const renderPage = (dependencies) => {
    dependencies.mainContent.replaceChildren();
    dependencies.setTitle(
        "Reglas de riesgo",
        "Elige una condición y su acción. La API aplica las reglas cuando el usuario confirma «Usar esta cuenta» en el portal de retiro.",
    );
    const clientId = new URLSearchParams(location.search).get("clientId") || "";
    const form = element("form", "operations-filters");
    const input = element("input");
    input.classList.add("risk_search-input");
    input.placeholder = "ID del comercio";
    input.required = true;
    input.value = clientId;
    input.setAttribute("aria-label", "ID del comercio");
    const button = element("button", "button", "Consultar");
    form.append(input, button);
    form.onsubmit = (event) => {
        event.preventDefault();
        dependencies.navigate("risk-rules", { clientId: input.value });
    };
    dependencies.mainContent.append(form);
    if (!clientId) return;
    const url = "/api/companies/" + encodeURIComponent(clientId) + "/risk-policy";
    return new RiskPolicyView({ url, editable: false }).render(dependencies.mainContent);
};
startPage("risk-rules", renderPage);
