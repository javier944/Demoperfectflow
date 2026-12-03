import LoadingIndicator from "../shared/LoadingIndicator.js";
import AccountVerificationPortal from "./AccountVerificationPortal.js";

if (window.parent !== window) document.documentElement.classList.add("portal-embedded");

// Entrada de la pantalla. La clase conserva sus elementos, eventos y consultas.
document.querySelector("main.portal")?.setAttribute("data-pf-session", "true");
LoadingIndicator.install();
new AccountVerificationPortal().start();
