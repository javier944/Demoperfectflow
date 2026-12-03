import QRCode from "../shared/vendor/qrcode-1.5.4.js";

/** Ofrece la captura del proveedor dentro del portal, sin abrir otras ventanas. */
export default class IdentityDeviceChoice {
    static validProviderUrl(value) {
        if (typeof value !== "string" || value !== value.trim()) return null;
        try {
            const url = new URL(value);
            if (url.protocol === "https:" && ["kyc.verificamex.com", "validacionidentidad.com"].includes(url.hostname) &&
                !url.username && !url.password && !url.port && !url.hash &&
                /^\/verify\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(url.pathname) &&
                Boolean(url.searchParams.get("t"))) return value;
        } catch {}
        return null;
    }

    constructor({ verificationUrl, createQr = value => QRCode.toDataURL(value, {
        width: 320, margin: 4, errorCorrectionLevel: "M", color: { dark: "#151822", light: "#FFFFFF" }
    }) }) {
        this.verificationUrl = IdentityDeviceChoice.validProviderUrl(verificationUrl);
        this.createQr = createQr;
    }

    element(tag, text, className) {
        const node = document.createElement(tag);
        if (text) node.textContent = text;
        if (className) node.className = className;
        return node;
    }

    button(text, secondary = false) {
        const button = this.element("button", text, secondary ? "secondary-button" : "");
        button.type = "button";
        return button;
    }

    render(container) {
        if (!this.verificationUrl) return null;
        if (!this.panel) this.prepare();
        if (this.panel.parentNode !== container) container.append(this.panel);
        return this.panel;
    }

    prepare() {
        this.panel = this.element("section", "", "identity-device-choice");
        const heading = this.element("h2", "¿Dónde quieres verificar tu identidad?");
        const description = this.element("p", "Completa la captura aquí o utiliza la cámara de tu celular. El seguimiento continúa en esta misma sesión de retiro.", "help");
        this.options = this.element("div", "", "identity-device-choice__options");
        this.here = this.button("Continuar aquí");
        this.phone = this.button("Continuar en mi teléfono", true);
        this.here.setAttribute("aria-expanded", "false");
        this.phone.setAttribute("aria-expanded", "false");
        this.here.onclick = () => this.showDesktop();
        this.phone.onclick = () => this.showMobile();
        this.options.append(this.here, this.phone);

        this.desktop = this.element("section", "", "identity-device-choice__desktop");
        this.desktop.hidden = true;
        this.desktopStatus = this.element("p", "", "help");
        this.desktopStatus.setAttribute("role", "status");
        const back = this.button("Volver a elegir dispositivo", true);
        back.onclick = () => this.resetDevice();
        this.frameSlot = this.element("div", "", "identity-device-choice__capture");
        const desktopHelp = this.element("p", "Si no se carga la cámara o el navegador no permite el acceso, vuelve y escanea el código con tu teléfono.", "help");
        this.desktop.append(back, this.desktopStatus, this.frameSlot, desktopHelp);

        this.mobile = this.element("section", "", "identity-device-choice__mobile");
        this.mobile.hidden = true;
        const mobileHeading = this.element("strong", "Escanea desde tu celular");
        const instructions = this.element("p", "Abre la cámara de tu celular y apunta al código. No se creará otra sesión.", "help");
        this.image = this.element("img", "", "identity-device-choice__qr");
        this.image.alt = "Código QR de tu sesión de verificación";
        this.image.hidden = true;
        this.image.width = 320;
        this.image.height = 320;
        this.status = this.element("p", "", "help");
        this.status.setAttribute("role", "status");
        this.copyButton = this.button("Copiar enlace", true);
        this.copyButton.onclick = () => this.copyLink();
        this.copyField = this.element("input");
        this.copyField.type = "text";
        this.copyField.readOnly = true;
        this.copyField.hidden = true;
        this.copyField.setAttribute("aria-label", "Enlace de verificación para copiar manualmente");
        const mobileBack = this.button("Volver a elegir dispositivo", true);
        mobileBack.onclick = () => this.resetDevice();
        this.mobile.append(mobileHeading, instructions, this.image, this.copyButton, this.copyField, this.status, mobileBack);
        this.panel.append(heading, description, this.options, this.desktop, this.mobile);
    }

    showDesktop() {
        if (!this.verificationUrl) return;
        this.mobile.hidden = true;
        this.desktop.hidden = false;
        this.options.hidden = true;
        this.here.setAttribute("aria-expanded", "true");
        this.phone.setAttribute("aria-expanded", "false");
        if (this.frame) return;
        this.desktopStatus.textContent = "Cargando la captura de identidad...";
        const frame = this.element("iframe");
        frame.title = "Captura de INE y prueba de vida de Verificamex";
        frame.src = this.verificationUrl;
        frame.allow = "camera; microphone";
        frame.referrerPolicy = "no-referrer";
        frame.addEventListener("load", () => {
            if (this.frame === frame) {
                this.desktopStatus.textContent = "Completa los pasos indicados por Verificamex.";
                frame.setAttribute("data-pf-session-external", "true");
            }
        });
        this.frame = frame;
        this.frameSlot.append(frame);
    }

    async showMobile() {
        this.resetDevice();
        this.mobile.hidden = false;
        this.options.hidden = true;
        this.phone.setAttribute("aria-expanded", "true");
        await this.showQr();
    }

    resetDevice() {
        this.frameSlot.replaceChildren();
        this.frame = null;
        this.desktop.hidden = this.mobile.hidden = true;
        this.options.hidden = false;
        this.here.setAttribute("aria-expanded", "false");
        this.phone.setAttribute("aria-expanded", "false");
    }

    async showQr() {
        if (this.image.src || this.generating) return;
        this.generating = true;
        this.status.textContent = "Preparando el código QR...";
        try {
            const dataUrl = await this.createQr(this.verificationUrl);
            if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/png;base64,")) throw new Error();
            this.image.src = dataUrl;
            this.image.hidden = false;
            this.status.textContent = "Usa este código solamente en tu propio dispositivo.";
        } catch {
            this.status.textContent = "No se pudo generar el código. Copia el enlace y ábrelo en tu celular.";
        } finally {
            this.generating = false;
        }
    }

    async copyLink() {
        try {
            if (!globalThis.navigator?.clipboard?.writeText) throw new Error();
            await globalThis.navigator.clipboard.writeText(this.verificationUrl);
            this.copyField.hidden = true;
            this.copyField.value = "";
            this.status.textContent = "Enlace copiado. Ábrelo desde tu celular.";
        } catch {
            this.copyField.value = this.verificationUrl;
            this.copyField.hidden = false;
            this.copyField.focus?.();
            this.copyField.select?.();
            this.status.textContent = "Copia el enlace seleccionado y ábrelo desde tu celular.";
        }
    }
}
