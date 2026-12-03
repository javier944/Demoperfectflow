import Auth from "../components/Auth.js";
import Screen from "./Screen.js";
import VerificationActions from "./VerificationActions.js";

/** Prepara los componentes comunes de las pantallas administrativas específicas. */
export function startPage(page, renderPage) {
    const auth = new Auth();
    auth.protectPage(page, async (session) => {
        const mainContent = document.querySelector("#mainContent");
        const alertModal = auth.alertModal;
        const showError = auth.showError;
        const screen = new Screen({ mainContent, alertModal, showError });
        const reportState = { currentFilters: {}, currentPageNumber: 1 };
        const verification = new VerificationActions({
            mainContent,
            alertModal,
            showError,
            reportState,
            reload: auth.navigate,
            setTitle: screen.setTitle,
        });
        await renderPage({
            mainContent,
            alertModal,
            showError,
            session,
            reportState,
            navigate: auth.navigate,
            setTitle: screen.setTitle,
            ensureReportPeriod: screen.ensureReportPeriod,
            showDecision: verification.showDecision,
            openProcessors: (values) => auth.navigate("processors", values),
        });
    });
}
