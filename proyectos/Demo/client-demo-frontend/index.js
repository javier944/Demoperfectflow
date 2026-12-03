// Entrada para servidores estáticos. Usa los mismos módulos de la compilación.

const logo = "./src/assets/perfect-flow-logo.png";
import DemoApp from "./src/application/DemoApp.js";

// Una única instancia evita duplicar listeners y seguimientos.
const app = new DemoApp({ logo });
app.start();
