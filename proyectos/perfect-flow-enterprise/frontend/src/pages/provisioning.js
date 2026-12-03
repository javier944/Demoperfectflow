import "../styles/index.css";
import { startPage } from "../application/startPage.js";
import ProvisioningView from "../application/ProvisioningView.js";

/** Arranca exclusivamente la pantalla provisioning; las reglas del negocio pertenecen al backend. */
export const renderPage = (dependencies) => new ProvisioningView(dependencies).renderProvisioning();
startPage("provisioning", renderPage);
