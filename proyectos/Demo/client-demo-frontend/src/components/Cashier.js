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
        const popup = new Popup({
            eyebrow: "MI CUENTA · PERFECT FLOW",
            title: "Cajero",
            subtitle: "Depósitos instantáneos y retiros con validación de titularidad.",
        });
        popup.modal.classList.add("cashier");
        const header = popup.modal.querySelector("header");
        const copy = header?.firstElementChild;
        if (header && copy) {
            const wrap = document.createElement("div");
            wrap.className = "cashier__brand-wrap";
            const mark = document.createElement("span");
            mark.className = "cashier__brand-mark";
            mark.setAttribute("aria-hidden", "true");
            header.prepend(wrap);
            wrap.append(mark, copy);
        }
        const trustBar = document.createElement("div");
        trustBar.className = "cashier__trust-bar";
        const trustPill = document.createElement("span");
        trustPill.className = "cashier__trust-pill";
        trustPill.textContent = "Sesión protegida por Perfect Flow";
        const trustMeta = document.createElement("span");
        trustMeta.textContent = "Titularidad y antifraude";
        trustBar.append(trustPill, trustMeta);
        popup.modal.append(trustBar);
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
            popup.modal.dataset.operation = control.item.id;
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
