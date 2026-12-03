import LoadingIndicator from "./components/LoadingIndicator.js";
import "./styles/loading.css";
LoadingIndicator.install();
import "./styles/guides.css";
import "./styles/control-motion.css";
import { requireApprovedDocumentationAccess, attachPortalLogout } from "./portalAccess.js";
import DocumentationView from "./application/DocumentationView.js";

/** Arranca los controles de acceso y monta la guía de contratos de PerfectFlow. */
requireApprovedDocumentationAccess();
attachPortalLogout();
const documentation = new DocumentationView();
documentation.start();

