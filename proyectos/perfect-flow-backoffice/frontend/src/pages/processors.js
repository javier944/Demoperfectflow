import "../styles/index.css";
import { startPage } from "../application/startPage.js";
import ProcessorsView from "../application/ProcessorsView.js";

/** Arranca exclusivamente la pantalla processors; las reglas del negocio pertenecen al backend. */
export const renderPage = (dependencies) =>
    new ProcessorsView(dependencies).renderProcessors(
        Object.fromEntries(new URLSearchParams(location.search)),
    );
startPage("processors", renderPage);
