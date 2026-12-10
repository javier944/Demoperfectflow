import { confirmReportAction } from "./ReportDialog.js";

/**
 * Presenta el estado de cuenta mensual. No decide precios ni ejecuta pagos bancarios.
 * Enterprise puede entregar onMarkPaid; Backoffice siempre la usa en modo de lectura.
 */
export default class BillingAccount {
    /** Conserva datos y callbacks; construye el contenedor del componente. */
    constructor({ account, onMarkPaid = null, onError = null }) {
        this.account = account;
        this.onMarkPaid = onMarkPaid;
        this.onError = onError;
        this.container = document.createElement("section");
        this.container.className = "billingAccount";
    }

    /** Crea un nodo de texto sin interpretar HTML recibido de una API. */
    createElement(tag, className, text = "") {
        const node = document.createElement(tag);
        node.className = className;
        node.textContent = text;
        return node;
    }

    /** Formatea únicamente importes USD; los valores originales no se convierten. */
    formatAmount(value) {
        return `${Number(value || 0).toLocaleString("en-US", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        })} USD`;
    }

    /** Muestra YYYY-MM-DD como DD/MM/YYYY sin convertirlo a otra zona horaria. */
    formatDate(value) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) {
            return "";
        }
        return value.split("-").reverse().join("/");
    }

    /** Añade un indicador con etiqueta separada para que pueda traducirse sin tocar sus datos. */
    addSummary(parent, label, value) {
        const item = this.createElement("div", "billingAccount__summary-item");
        item.append(this.createElement("span", "billingAccount__label", label));
        item.append(
            this.createElement("strong", "billingAccount__amount", this.formatAmount(value)),
        );
        parent.appendChild(item);
    }

    /** Dibuja el detalle congelado de un cierre; no reutiliza las tarifas actuales. */
    createDetails(closing) {
        const details = this.createElement("details", "billingAccount__details");
        details.append(
            this.createElement(
                "summary",
                "billingAccount__details-title",
                "Ver servicios, cantidades y precios",
            ),
        );
        const table = this.createElement("table", "billingAccount__table");
        const header = this.createElement("tr", "");
        for (const label of ["Servicio", "Cantidad", "Precio USD", "Importe USD"]) {
            header.append(this.createElement("th", "", label));
        }
        const head = this.createElement("thead", "");
        head.append(header);
        table.append(head);
        const body = this.createElement("tbody", "");
        const labels = {
            rfc_calculation: "Cálculo de RFC",
            bank_account_verification: "Verificación bancaria automática",
            manual_bank_account_verification: "Verificación bancaria manual",
            withdrawal_management: "Gestión de retiro",
            pld_identity_verification: "Validación de identidad PLD",
            pld_identity_verification_aws: "Validación de identidad PLD (AWS)",
            pld_identity_verification_internal: "Validación de identidad PLD (motor interno ONNX + oficial)",
            fiscal_rfc_validation: "Consulta de datos fiscales SAT",
            identity_ocr_front: "OCR frontal INE (independiente)",
            identity_ocr_back: "OCR reverso INE (independiente)",
            identity_ocr_front_internal: "OCR frontal INE (motor interno)",
            identity_ocr_back_internal: "OCR reverso INE (motor interno)",
            identity_ocr_front_aws: "OCR frontal INE (respaldo Amazon AWS)",
            identity_ocr_back_aws: "OCR reverso INE (respaldo Amazon AWS)",
            identity_face_comparison: "Comparación facial (independiente)",
            identity_face_liveness: "Prueba de vida (independiente)",
            identity_face_comparison_internal: "Comparación facial (motor interno)",
            identity_face_liveness_internal: "Prueba de vida (motor interno)",
            identity_face_comparison_aws: "Comparación facial (respaldo Amazon AWS)",
            identity_face_liveness_aws: "Prueba de vida (respaldo Amazon AWS)",
            identity_ine_nominal: "Consulta INE Lista Nominal (independiente)",
            identity_curp_renapo: "Consulta CURP RENAPO (independiente)",
            identity_fiscal_rfc_validation: "Consulta SAT (independiente)",
            identity_verification_session: "Sesión compuesta de identidad / KYC (paquete)",
            name_matching: "Match de nombres (API independiente)",
            ine_document_math: "Validación matemática INE CURP/MRZ (API independiente)",
        };
        for (const item of closing.details || []) {
            const row = this.createElement("tr", "");
            const values = [
                labels[item.eventType] || item.eventType,
                item.quantity,
                this.formatAmount(item.unitPrice),
                this.formatAmount(item.amountUsd),
            ];
            for (const value of values) {
                row.append(this.createElement("td", "", String(value)));
            }
            body.append(row);
        }
        table.append(body);
        details.append(table);
        return details;
    }

    /** Presenta un cierre y, solo en Enterprise autorizado, la confirmación administrativa del pago. */
    createClosing(closing) {
        const card = this.createElement("article", "billingAccount__closing");
        const heading = this.createElement("div", "billingAccount__closing-heading");
        heading.append(this.createElement("h5", "billingAccount__month", closing.month));
        heading.append(
            this.createElement(
                "strong",
                "billingAccount__amount",
                this.formatAmount(closing.amountUsd),
            ),
        );
        const status = closing.status === "paid" ? "Pagado" : "Cerrado";
        heading.append(
            this.createElement(
                "span",
                `billingAccount__status billingAccount__status--${closing.status}`,
                status,
            ),
        );
        card.append(heading);
        card.append(
            this.createElement(
                "p",
                "infoText",
                `${this.formatDate(closing.startDate)} / ${this.formatDate(closing.endDate)}`,
            ),
        );
        card.append(this.createDetails(closing));
        if (closing.status === "paid") {
            const paid = this.createElement("p", "billingAccount__payment");
            paid.append(this.createElement("span", "", "Pago confirmado"));
            paid.append(
                document.createTextNode(
                    `: ${this.formatDate(closing.paidDate)} ${closing.paidTime || ""} · ${closing.paidBy || ""}`,
                ),
            );
            if (closing.paymentReference) {
                paid.append(document.createTextNode(` · ${closing.paymentReference}`));
            }
            card.append(paid);
        } else if (this.onMarkPaid) {
            const reference = this.createElement("input", "billingAccount__reference");
            reference.type = "text";
            reference.maxLength = 120;
            reference.setAttribute("aria-label", "Referencia de pago opcional");
            reference.placeholder = "Referencia de pago opcional";
            const button = this.createElement(
                "button",
                "button button--primary",
                "Marcar como pagado",
            );
            button.type = "button";
            button.addEventListener("click", async () => {
                if (
                    button.disabled ||
                    !await confirmReportAction(
                        "Marcar como pagado",
                        "¿Confirmas que recibiste el pago total? Esta acción solo registra el pago; no realiza una transferencia.",
                    )
                ) {
                    return;
                }
                button.disabled = true;
                try {
                    await this.onMarkPaid(closing, reference.value.trim());
                } catch (error) {
                    if (this.onError) {
                        this.onError(error);
                    }
                } finally {
                    button.disabled = false;
                }
            });
            const actions = this.createElement("div", "billingAccount__actions");
            actions.append(reference, button);
            card.append(actions);
        }
        return card;
    }

    /** Monta resumen y cierres en el contenedor indicado por la página. */
    render(parent) {
        this.container.replaceChildren();
        this.container.append(
            this.createElement("h4", "users__card-title", "Estado de cuenta comercial · USD"),
        );
        const summary = this.createElement("div", "billingAccount__summary");
        this.addSummary(summary, "Total cerrado", this.account.totalClosedUsd);
        this.addSummary(summary, "Pagado", this.account.totalPaidUsd);
        this.addSummary(summary, "Saldo", this.account.remainingUsd);
        this.container.append(summary);
        if (this.account.nextClosingDate) {
            const notice = this.createElement("p", "billingAccount__notice");
            notice.append(
                this.createElement(
                    "span",
                    "",
                    this.account.automaticClosingEnabled
                        ? "Próximo cierre automático"
                        : "Próximo mes disponible para cierre",
                ),
            );
            notice.append(
                document.createTextNode(`: ${this.formatDate(this.account.nextClosingDate)}`),
            );
            this.container.append(notice);
        }
        if (this.account.legacyHistoryAvailable) {
            this.container.append(
                this.createElement(
                    "p",
                    "infoText",
                    "Existen cierres del sistema anterior. Se conservan sin convertir ni volver a cobrar.",
                ),
            );
        }
        if (!(this.account.closings || []).length) {
            this.container.append(
                this.createElement("p", "infoText", "Todavía no hay cierres mensuales."),
            );
        }
        for (const closing of this.account.closings || []) {
            this.container.append(this.createClosing(closing));
        }
        parent.appendChild(this.container);
    }
}
