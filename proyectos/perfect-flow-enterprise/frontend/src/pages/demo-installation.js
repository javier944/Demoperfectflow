import "../styles/index.css";
import { startPage } from "../application/startPage.js";
import DemoInstallationView from "../application/DemoInstallationView.js";

export const renderPage = dependencies => new DemoInstallationView(dependencies).render();
startPage("demo-installation", renderPage);