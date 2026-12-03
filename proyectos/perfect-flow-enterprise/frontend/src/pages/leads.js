import "../styles/index.css";
import { startPage } from "../application/startPage.js";
import LeadsView from "../application/LeadsView.js";

/** Arranca exclusivamente la pantalla leads; las reglas del negocio pertenecen al backend. */
export const renderPage = (dependencies) => new LeadsView(dependencies).renderEnterpriseLeads();
startPage("leads", renderPage);
