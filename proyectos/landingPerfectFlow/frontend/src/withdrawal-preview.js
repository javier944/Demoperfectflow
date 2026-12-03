import LoadingIndicator from "./components/LoadingIndicator.js";
import "./styles/loading.css";
LoadingIndicator.install();
import "./styles/portal-preview.css";
import "./styles/withdrawal-preview.css";
import "./styles/control-motion.css";
import logo from "./images/perfect-flow-logo.png";
import WithdrawalPreview from "./components/WithdrawalPreview.js";

if (window.parent !== window) document.documentElement.classList.add("portal-embedded");
document.getElementById("previewLogo").src = logo;
new WithdrawalPreview().render(document.getElementById("withdrawalPreview"));
