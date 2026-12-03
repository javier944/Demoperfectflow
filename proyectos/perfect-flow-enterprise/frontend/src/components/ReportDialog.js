import { element } from "./element.js";

/** Muestra el detalle dentro de la sección que lo abrió y devuelve el foco al cerrar. */
export function openReportDialog(container, title, content, { description, showClose = true } = {}) {
    const dialog = element("dialog", "report-dialog");
    dialog.setAttribute("aria-label", title);
    if (description) dialog.setAttribute("aria-description", description);
    const header = element("header");
    header.append(element("h3", "", title));
    if (showClose) {
        const close = element("button", "button button--secondary", "Cerrar");
        close.type = "button";
        close.onclick = () => dialog.close();
        header.append(close);
    }
    dialog.append(header, content);
    container.append(dialog);
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    dialog.showModal();
    return dialog;
}

/** Resuelve en verdadero solo al pulsar Confirmar. Escape y Cancelar cierran sin ejecutar la acción. */
export function confirmReportAction(title, description) {
    const form = element("form", "report-dialog__confirmation");
    form.method = "dialog";
    const actions = element("div", "filters__actions");
    const cancel = element("button", "button button--secondary", "Cancelar");
    cancel.type = "submit";
    cancel.value = "cancel";
    cancel.autofocus = true;
    const confirm = element("button", "button button--primary", "Confirmar");
    confirm.type = "submit";
    confirm.value = "confirm";
    actions.append(cancel, confirm);
    form.append(element("p", "modal__text", description), actions);

    const dialog = openReportDialog(document.body, title, form, { description, showClose: false });
    dialog.classList.add("report-dialog--confirmation");
    return new Promise((resolve) => {
        dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"), { once: true });
    });
}
