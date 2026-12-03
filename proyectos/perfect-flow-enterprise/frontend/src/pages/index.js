import "../styles/index.css";
import { startPage } from "../application/startPage.js";

/** Arranca exclusivamente la pantalla index; las reglas del negocio pertenecen al backend. */
export const renderPage = () => {};
startPage("index", renderPage);
