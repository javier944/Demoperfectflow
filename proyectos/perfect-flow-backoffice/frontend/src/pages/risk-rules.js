import "../styles/index.css";
import { startPage } from "../application/startPage.js";
import RiskPolicyView from "../application/RiskPolicyView.js";
import { API_URL } from "../config.js";
import PldCustomersView from "../application/PldCustomersView.js";

/** Configuración central. Enterprise consulta el comercio elegido, el Backoffice permite editar según rol. */
export const renderPage = async (dependencies) => {
    dependencies.mainContent.replaceChildren();
    dependencies.setTitle(
        "Reglas de riesgo",
        "Elige una condición y su acción. La API aplica las reglas cuando el usuario confirma «Usar esta cuenta» en el portal de retiro.",
    );
    const clientId = new URLSearchParams(location.search).get("clientId") || "";

    const url = "/api/risk/policy" + (clientId ? "?clientId=" + encodeURIComponent(clientId) : "");
    const role = dependencies.session.currentUser?.role;
    const canViewPld = ["admin", "superadmin", "auditor"].includes(role);
    const renderCustomers = canViewPld ? container => {
        const request = async path => {
            const response = await fetch(API_URL + path, {
                headers: { Authorization: "Bearer " + (sessionStorage.getItem("backoffice_token") || "") },
                cache: "no-store", signal: AbortSignal.timeout(25000)
            });
            const body = await response.json();
            if (!response.ok || body.success !== true) throw new Error(body.message || "No fue posible consultar clientes PLD.");
            return body.data;
        };
        return new PldCustomersView({ request, onSelect: id => {
            location.href = "pld.html?websiteUsernameId=" + encodeURIComponent(id);
        } }).render(container);
    } : null;
    await new RiskPolicyView({
        url,
        editable: ["admin", "superadmin"].includes(role),
        renderCustomers
    }).render(dependencies.mainContent);
};
startPage("risk-rules", renderPage);
