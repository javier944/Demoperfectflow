/** Actualiza el importe del botón sin llamar a la API. El único envío ocurre en submit. */
export function bindCashierSubmit(form, amount, submit, send) {
    const choices = document.createElement("div");
    choices.className = "cashier-amounts";

    const shortcuts = [];
    function refreshLabel() {
        const number = Number(amount.value);
        const valid = Number.isFinite(number) && number > 0;
        for (const item of shortcuts) {
            if (item.button.setAttribute)
                item.button.setAttribute("aria-pressed", String(valid && item.value === number));
        }
        submit.textContent = form.dataset.action;
        if (valid) {
            const formatted = number.toLocaleString("es-MX", {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
            });
            submit.textContent += " " + formatted;
        }
    }

    for (const number of [100, 200, 300, 400, 500]) {
        const choice = document.createElement("button");
        choice.type = "button";
        choice.textContent = number.toLocaleString("es-MX");
        choice.onclick = () => {
            amount.value = String(number);
            refreshLabel();
        };
        shortcuts.push({ button: choice, value: number });
        choices.append(choice);
    }
    amount.closest("label")?.after(choices);
    amount.addEventListener("input", refreshLabel);
    refreshLabel();

    let sent = false;
    form.onsubmit = (event) => {
        event.preventDefault();
        if (sent || submit.disabled || !form.reportValidity()) return;
        sent = true;
        send(submit);
    };
}

/** El cajero muestra el método elegido y permite cambiarlo dentro del mismo popup. */
export function showMethodPicker(select) {
    if (!select.options.length) return;
    const summary = document.createElement("div");
    summary.className = "cashier-method";
    const value = document.createElement("strong");
    const edit = document.createElement("button");
    edit.type = "button";
    edit.textContent = "Cambiar";
    edit.setAttribute("aria-label", "Cambiar método");
    edit.hidden = select.options.length < 2;
    function update() {
        value.textContent = select.selectedOptions[0]?.textContent || "Sin método disponible";
        select.hidden = true;
        edit.setAttribute("aria-expanded", "false");
    }
    edit.onclick = () => {
        select.hidden = !select.hidden;
        edit.setAttribute("aria-expanded", String(!select.hidden));
        if (!select.hidden) select.focus();
    };
    select.addEventListener("change", update);
    summary.append(value, edit);
    select.before(summary);
    update();
}
