import LoadingIndicator from "./components/LoadingIndicator.js";
import "./styles/loading.css";
LoadingIndicator.install();
import "./styles/guides.css";
import "./styles/docs-premium.css";
import "./styles/control-motion.css";
import { requireApprovedDocumentationAccess, attachPortalLogout } from "./portalAccess.js";
import DocumentationView from "./application/DocumentationView.js";
import MotionEffects from "./components/MotionEffects.js";

/** Arranca los controles de acceso, efectos visuales y monta la guía interactiva de Perfect Flow. */
requireApprovedDocumentationAccess();
attachPortalLogout();
const documentation = new DocumentationView();
documentation.start();
const motionEffects = new MotionEffects();
motionEffects.render();
