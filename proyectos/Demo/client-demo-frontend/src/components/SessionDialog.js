import { describeProviderMessage } from "../utils/describeProviderMessage.js";
import SessionProgress from "./SessionProgress.js";

/** Presenta el portal bancario dentro del comercio. El portal conserva sus controles y su sesión. */
export default class SessionDialog {
    constructor(title) {
        title = describeProviderMessage(title);
        this.element = document.createElement("dialog");
        this.element.className = "bank-session";
        this.element.setAttribute("data-pf-session", "true");
        this.element.setAttribute("aria-label", title);
        const header = document.createElement("header");
        header.className = "bank-session__header";
        const identity = document.createElement("div");
        identity.className = "bank-session__identity";
        const mark = document.createElement("span");
        mark.className = "bank-session__brand-mark";
        mark.setAttribute("aria-hidden", "true");
        const copy = document.createElement("div");
        copy.className = "bank-session__heading";
        const eyebrow = document.createElement("span");
        eyebrow.className = "bank-session__eyebrow";
        eyebrow.textContent = "PERFECT FLOW";
        const heading = document.createElement("strong");
        heading.className = "bank-session__title";
        heading.textContent = describeProviderMessage(title);
        copy.append(eyebrow, heading);
        identity.append(mark, copy);
        this.closeButton = document.createElement("button");
        this.closeButton.type = "button";
        this.closeButton.className = "bank-session__close";
        this.closeButton.textContent = "Cerrar";
        this.closeButton.addEventListener("click", this.close);
        header.append(identity, this.closeButton);
        this.status = document.createElement("div");
        this.status.className = "bank-session__status";
        this.frame = document.createElement("iframe");
        this.frame.title = title;
        this.frame.hidden = true;
        this.frame.referrerPolicy = "no-referrer";
        this.element.append(header, this.status);
        document.body.append(this.element);
        this.element.addEventListener("close", this.dispose, { once: true });
        this.element.showModal();
        window.addEventListener("message", this.onMessage);
    }

    get closed() {
        return !this.element.open;
    }

    /** Sustituye el estado local únicamente mientras se prepara el portal. */
    showState({ title, message, loading = false }) {
        if (this.closed || this.url) return;
        this.progress?.setBusy(false);
        this.progress = null;
        if (loading) {
            this.progress = new SessionProgress({
                heading: describeProviderMessage(title),
                steps: ["Confirmar la sesión", "Abrir el portal de PerfectFlow"],
            });
            this.progress.render(this.status);
            this.progress.update(0, describeProviderMessage(message));
            this.progress.setBusy(true);
            return;
        }
        const heading = document.createElement("strong");
        heading.textContent = describeProviderMessage(title);
        const description = document.createElement("span");
        description.setAttribute("role", "status");
        description.textContent = describeProviderMessage(message);
        this.status.replaceChildren(heading, description);
    }

    /** Carga una vez la dirección validada y mantiene el avance hasta que abra el portal. */
    navigate(url) {
        if (this.closed || this.url === url) return;
        const portal = new URL(url);
        this.origin = portal.origin;
        const needsCamera =
            portal.pathname.startsWith("/withdrawal/") ||
            portal.pathname.startsWith("/identity-session/") ||
            portal.pathname.startsWith("/kyc-session/") ||
            portal.pathname.startsWith("/identity-liveness/");
        if (needsCamera) {
            this.frame.allow = "camera 'src' https://validacionidentidad.com https://kyc.verificamex.com; microphone 'src' https://validacionidentidad.com https://kyc.verificamex.com";
        }
        this.url = url;
        this.element.removeAttribute("data-pf-session-external");
        this.element.classList.remove("bank-session--portal");
        this.frame.hidden = true;
        this.status.hidden = false;
        this.progress?.setBusy(true);
        this.progress?.update(1, "Sesión lista. Abriendo el portal de PerfectFlow…");
        this.frame.addEventListener("load", () => {
            if (this.closed || this.url !== url || this.confirmed) return;
            this.progress?.setBusy(false);
            this.status.hidden = true;
            this.frame.hidden = false;
            this.element.classList.add("bank-session--portal");
            this.element.setAttribute("data-pf-session-external", "true");
        }, { once: true });
        this.frame.src = url;
        this.element.append(this.frame);
    }

    /** Solo la ventana de esta sesión puede solicitar el cierre del diálogo. */
    onMessage = (event) => {
        if (this.closed || event.source !== this.frame.contentWindow || event.origin !== this.origin) return;
        const isStructuredResult =
            event.data &&
            typeof event.data === "object" &&
            ["perfect-flow-liveness", "perfect-flow-identity-session"].includes(event.data.source);
        if (event.data === "perfectflow:session-result" || isStructuredResult) this.onResult?.();
        if (event.data === "perfectflow:close-session" && !this.confirmed) this.close();
    };

    /** La confirmación procede del GET autenticado del comercio, nunca del postMessage. */
    confirmResult({ title, message }) {
        if (this.closed || this.confirmed) return;
        this.confirmed = true;
        this.progress?.setBusy(false);
        this.progress = null;
        this.frame.hidden = true;
        this.status.hidden = false;
        this.element.classList.remove("bank-session--portal");
        this.element.removeAttribute("data-pf-session-external");
        const result = document.createElement("section");
        result.className = "session-complete";
        result.setAttribute("role", "status");
        const mark = document.createElement("span");
        mark.className = "session-complete__mark";
        mark.textContent = "✓";
        mark.setAttribute("aria-hidden", "true");
        const heading = document.createElement("strong");
        heading.className = "session-complete__title";
        heading.textContent = describeProviderMessage(title);
        const detail = document.createElement("p");
        detail.className = "session-complete__message";
        detail.textContent = describeProviderMessage(message);
        result.append(mark, heading, detail);
        this.status.replaceChildren(result);
        this.resultTimer = window.setTimeout(this.closeSlow, 3000);
    }

    closeSlow = () => {
        if (this.closed || this.closeTimer != null) return;
        this.element.classList.add("is-closing");
        this.element.inert = true;
        const duration = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : 1500;
        this.closeTimer = window.setTimeout(this.close, duration);
    };

    focus() {
        if (!this.closed) this.closeButton.focus();
    }

    close = () => {
        window.clearTimeout?.(this.resultTimer);
        window.clearTimeout?.(this.closeTimer);
        this.resultTimer = null;
        this.closeTimer = null;
        if (!this.closed) {
            this.element.close();
            this.element.removeAttribute("data-pf-session-external");
        }
    };

    dispose = () => {
        window.clearTimeout?.(this.resultTimer);
        window.clearTimeout?.(this.closeTimer);
        window.removeEventListener("message", this.onMessage);
        this.progress?.setBusy(false);
        this.element.removeAttribute("data-pf-session-external");
        this.element.remove();
        this.onDismiss?.();
    };
}
