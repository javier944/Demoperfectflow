import "../styles/index.css";
import { startPage } from "../application/startPage.js";
import CompaniesView from "../application/CompaniesView.js";

/** Arranca exclusivamente la pantalla companies; las reglas del negocio pertenecen al backend. */
export const renderPage = (dependencies) => new CompaniesView(dependencies).renderCompanies();
startPage("companies", renderPage);
