import { sessionBankName } from "../shared/sessionMessage.js";

/** Selector pequeño y reutilizable para mostrar cuentas registradas. */
export class BankAccountSelect {
    /** Prepara el selector de cuentas y su estado de selección para el portal bancario. */
    constructor(accounts = [], onChange = () => {}) {
        this.accounts = accounts;
        this.onChange = onChange;
        this.container = document.createElement("div");
        this.container.className = "field";
        this.input = document.createElement("select");
        this.input.className = "account-select";
        this.input.id = "registeredAccount";
    }

    /**
     * Monta o actualiza los elementos del componente con los datos recibidos.
     */
    render() {
        const label = document.createElement("label");
        label.textContent = "Cuenta bancaria registrada";
        label.htmlFor = this.input.id;

        for (const [position, account] of this.accounts.entries()) {
            const option = document.createElement("option");
            option.value = String(position);
            option.textContent = `${sessionBankName(account.bankName) || "Cuenta"} · •••• ${String(
                account.clabe || "",
            ).slice(-4)}`;
            this.input.append(option);
        }
        this.input.addEventListener("change", () => this.onChange(this.selected()));
        this.container.append(label, this.input);

        return this.container;
    }

    /**
     * Obtiene la cuenta o la opción seleccionada en el control.
     */
    selected() {
        return this.accounts[Number(this.input.value)] || null;
    }
}
