import QRCode from "./vendor/qrcode-1.5.4.js";

/** Determina si el navegador actual corresponde a un teléfono o tableta táctil. */
export function isLikelyMobileDevice(win = globalThis) {
    const ua = String(win?.navigator?.userAgent || "");
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
    if (
        typeof win?.matchMedia === "function" &&
        win.matchMedia("(pointer: coarse)").matches &&
        Number(win.innerWidth || 0) > 0 &&
        Number(win.innerWidth) <= 900
    ) {
        return true;
    }
    return false;
}

/** Valida que el enlace de continuación use HTTPS o HTTP loopback sin credenciales embebidas. */
export function normalizeHandoffUrl(value) {
    if (typeof value !== "string" || !value.trim()) return null;
    try {
        const parsed = new URL(value.trim());
        const isLoopback = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
        const allowedProtocol = parsed.protocol === "https:" || (parsed.protocol === "http:" && isLoopback);
        if (!allowedProtocol || parsed.username || parsed.password) return null;
        return parsed.href;
    } catch {
        return null;
    }
}

/**
 * Componente reutilizable para enviar la prueba de vida al celular mediante código QR
 * o permitir continuar directamente en la laptop.
 * Ciclo explícito: constructor -> render(container) -> updateStatus(...) -> destroy().
 */
export default class LivenessDeviceChoice {
    constructor({
        handoffUrl,
        onContinueLaptop,
        laptopLabel = "Continuar en mi laptop",
        heading = "Continúa en tu celular",
        description = "Escanea este código QR con la cámara de tu celular para realizar la prueba de vida. Esta pantalla se actualizará automáticamente al terminar.",
        createQr = (value) =>
            QRCode.toDataURL(value, {
                width: 280,
                margin: 3,
                errorCorrectionLevel: "M",
                color: { dark: "#141d30", light: "#FFFFFF" },
            }),
    }) {
        this.handoffUrl = normalizeHandoffUrl(handoffUrl);
        this.onContinueLaptop = onContinueLaptop;
        this.laptopLabel = laptopLabel;
        this.headingText = heading;
        this.descriptionText = description;
        this.createQr = createQr;
        this.root = null;
        this.image = null;
        this.status = null;
        this.copyField = null;
        this.generating = false;
        this.destroyed = false;
    }

    element(tag, text = "", className = "") {
        const node = document.createElement(tag);
        if (text) node.textContent = text;
        if (className) node.className = className;
        return node;
    }

    render(container) {
        if (!this.handoffUrl || !container) return null;
        this.destroyed = false;
        const root = this.element("section", "", "liveness-device-choice");
        const eyebrow = this.element("span", "RECOMENDADO EN CELULAR", "liveness-device-choice__eyebrow");
        const title = this.element("h2", this.headingText, "liveness-device-choice__title");
        const desc = this.element("p", this.descriptionText, "liveness-device-choice__desc");

        const qrWrap = this.element("div", "", "liveness-device-choice__qr-wrap");
        const image = this.element("img", "", "liveness-device-choice__qr");
        image.alt = "Código QR para continuar la prueba de vida en tu celular";
        image.width = 280;
        image.height = 280;
        image.hidden = true;
        qrWrap.append(image);
        this.image = image;

        const status = this.element("p", "Preparando el código QR...", "liveness-device-choice__status");
        status.setAttribute("role", "status");
        status.setAttribute("aria-live", "polite");
        this.status = status;

        const copyButton = this.element("button", "Copiar enlace para celular", "secondary-button liveness-device-choice__copy");
        copyButton.type = "button";
        copyButton.dataset.action = "copy-mobile-link";
        copyButton.onclick = () => this.copyLink();

        const copyField = this.element("input", "", "liveness-device-choice__link-input");
        copyField.type = "text";
        copyField.readOnly = true;
        copyField.hidden = true;
        copyField.setAttribute("aria-label", "Enlace para abrir la prueba de vida en tu celular");
        this.copyField = copyField;

        const divider = this.element("div", "", "liveness-device-choice__divider");
        divider.append(this.element("span", "o si prefieres usar la cámara de este equipo"));

        const laptopButton = this.element("button", this.laptopLabel, "liveness-device-choice__laptop");
        laptopButton.type = "button";
        laptopButton.dataset.action = "continue-laptop";
        laptopButton.onclick = () => this.onContinueLaptop?.();

        root.append(eyebrow, title, desc, qrWrap, status, copyButton, copyField);

        try {
            const parsed = new URL(this.handoffUrl);
            if (["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)) {
                root.append(
                    this.element(
                        "p",
                        "Esta sesión usa una dirección local. Para escanear desde tu celular se requiere una URL HTTPS accesible en tu red, o puedes continuar en tu laptop.",
                        "liveness-device-choice__hint",
                    ),
                );
            }
        } catch {
            // Ya validado en normalizeHandoffUrl.
        }

        root.append(divider, laptopButton);
        this.root = root;
        container.replaceChildren(root);
        void this.generateQr();
        return root;
    }

    updateStatus(message) {
        if (this.status && !this.destroyed) {
            this.status.textContent = String(message || "");
        }
    }

    async generateQr() {
        if (!this.handoffUrl || this.generating || this.destroyed || !this.image) return;
        this.generating = true;
        this.updateStatus("Preparando el código QR...");
        try {
            const dataUrl = await this.createQr(this.handoffUrl);
            if (this.destroyed) return;
            if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/png;base64,")) {
                throw new Error("QR inválido");
            }
            this.image.src = dataUrl;
            this.image.hidden = false;
            this.updateStatus("Esperando a que completes la prueba de vida en tu celular...");
        } catch {
            if (!this.destroyed) {
                this.updateStatus("No se pudo generar el código QR. Copia el enlace en tu celular o continúa en tu laptop.");
            }
        } finally {
            this.generating = false;
        }
    }

    async copyLink() {
        if (!this.handoffUrl || this.destroyed) return;
        try {
            if (!globalThis.navigator?.clipboard?.writeText) throw new Error("Sin portapapeles");
            await globalThis.navigator.clipboard.writeText(this.handoffUrl);
            if (this.copyField) {
                this.copyField.hidden = true;
                this.copyField.value = "";
            }
            this.updateStatus("Enlace copiado. Ábrelo desde tu celular y completa la prueba.");
        } catch {
            if (this.copyField) {
                this.copyField.value = this.handoffUrl;
                this.copyField.hidden = false;
                this.copyField.focus?.();
                this.copyField.select?.();
            }
            this.updateStatus("Copia el enlace seleccionado y ábrelo en tu celular.");
        }
    }

    destroy() {
        this.destroyed = true;
        this.root?.remove?.();
        this.root = null;
        this.image = null;
        this.status = null;
        this.copyField = null;
    }
}
