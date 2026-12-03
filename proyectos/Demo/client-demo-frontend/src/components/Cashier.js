import { Popup } from "./Popup.js";

export default class Cashier {
    constructor(deposits, withdrawals, verification, canVerify = () => false) {
        this.deposits = deposits;
        this.withdrawals = withdrawals;
        this.verification = verification;
        this.canVerify = canVerify;
    }

    open = ({ operation = "deposit", withdrawalAmount, currency, trackingCode } = {}) => {
        if (operation === "verification") return this.openVerification({ trackingCode });
        const popup = new Popup({ eyebrow: "MI CUENTA", title: "Cajero" });
        popup.modal.classList.add("cashier");
        const tabs = document.createElement("nav");
        tabs.className = "cashier-tabs";
        tabs.setAttribute("aria-label", "Operación");

        const operations = [
            { id: "deposit", label: "Depositar", render: () => this.deposits.openDepositInfo(popup) },
            { id: "withdrawal", label: "Retirar", render: () =>
                this.withdrawals.openWithdrawalForm(popup, { amount: withdrawalAmount, currency }) },
        ];
        const controls = operations.map(item => {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = item.label;
            const control = { item, button };
            button.onclick = () => select(control);
            tabs.append(button);
            return control;
        });

        function select(control) {
            for (const other of controls)
                other.button.setAttribute("aria-pressed", String(other === control));
            popup.setFooter([]);
            control.item.render();
        }

        const verify = document.createElement("button");
        verify.type = "button";
        verify.textContent = "Verificar cuenta";
        verify.onclick = () => {
            if (!this.canVerify()) return;
            popup.close();
            this.openVerification();
        };
        this.verificationButton = verify;
        this.updateVerificationAccess();
        tabs.append(verify);

        popup.modal.querySelector("header").after(tabs);
        popup.open();
        select(controls.find(control => control.item.id === operation) || controls[0]);
    };

    updateVerificationAccess() {
        if (!this.verificationButton) return;
        this.verificationButton.disabled = !this.canVerify();
        this.verificationButton.title = this.canVerify() ? "" : "Disponible para clientes con identidad verificada.";
    }

    openVerification = ({ trackingCode } = {}) => {
        // Consultar el seguimiento existente es independiente de solicitar otra verificación.
        if (!trackingCode && !this.canVerify()) {
            this.verification.setStatus("Verificar cuenta está disponible únicamente para clientes con identidad verificada.");
            return;
        }
        return this.verification.openManualVerificationFlow({ trackingCode });
    };

}
