import "../styles/index.css";
import { startPage } from "../application/startPage.js";
import PortalRequestsView from "../application/PortalRequestsView.js";

/** Arranca exclusivamente la pantalla portal-access; las reglas del negocio pertenecen al backend. */
export const renderPage = (dependencies) =>
    new PortalRequestsView(dependencies).renderPortalAccess();
startPage("portal-access", renderPage);
