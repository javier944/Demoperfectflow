import LoadingIndicator from "./components/LoadingIndicator.js";
import "./styles.css";
import logo from "./assets/perfect-flow-logo.png";
import DemoApp from "./application/DemoApp.js";

// Una única instancia evita duplicar listeners y seguimientos.
const app = new DemoApp({ logo });
LoadingIndicator.install();
app.start();
