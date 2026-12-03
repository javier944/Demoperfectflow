import "../styles/index.css";
import { startPage } from "../application/startPage.js";
import BillingAccountView from "../application/BillingAccountView.js";

/** Arranca exclusivamente la pantalla billing-account; las reglas del negocio pertenecen al backend. */
export const renderPage = (dependencies) =>
    new BillingAccountView(dependencies).renderBillingAccount();
startPage("billing-account", renderPage);
