import "../styles/index.css";
import { startPage } from "../application/startPage.js";
import UsersView from "../application/UsersView.js";

/** Arranca exclusivamente la pantalla users; las reglas del negocio pertenecen al backend. */
export const renderPage = (dependencies) => new UsersView(dependencies).renderUsers();
startPage("users", renderPage);
