import { element } from "../components/element.js";
import { Title } from "../components/Title.js";
import { TextContent } from "../components/TextContent.js";
import { getReportPeriodError } from "../utils/ReportDateRange.js";

/** Presentación compartida de títulos y avisos para las pantallas administrativas. */
export default class Screen {
    constructor({ mainContent, alertModal }) {
        this.mainContent = mainContent;
        this.alertModal = alertModal;
    }

    setTitle = (text, subtitle = "") => {
        document.querySelector("#topbarTitle").textContent = text;
        const heading = element("div", "report__heading");
        new Title({ text }).render(heading);
        if (subtitle) new TextContent({ parraf: subtitle }).render(heading);
        this.mainContent.appendChild(heading);
    };

    /** El mismo límite de fechas se aplica antes de consultar o exportar. */
    ensureReportPeriod = (values) => {
        const message = getReportPeriodError(values);
        if (!message) return true;
        this.alertModal.open(message, "Período no permitido");
        return false;
    };
}
