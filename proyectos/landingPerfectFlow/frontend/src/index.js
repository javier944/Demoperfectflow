import LoadingIndicator from "./components/LoadingIndicator.js";
import "./styles/loading.css";
LoadingIndicator.install();
import "./styles/index.css";
import "./styles/landing-premium.css";
import "./styles/control-motion.css";
import LandingApp from "./application/LandingApp.js";

// El inicio instancia los formularios y controles una sola vez.
new LandingApp().start();
