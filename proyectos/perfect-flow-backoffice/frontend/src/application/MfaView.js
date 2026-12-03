import { API_URL } from "../config.js";
import "../styles/mfa.css";

/**
  * Presenta vinculación y segundo paso del login sin guardar QR, códigos ni retos en storage.
  * @param {Object} options onEnabled cierra la sesión antigua al completar la vinculación.
  * Las respuestas tardías se descartan al cerrar o cambiar de diálogo.
  */
export default class MfaView {
    constructor({
        onEnabled = () => {},
        onSessionExpired = () => {}
    } = {}) {
        this.onEnabled = onEnabled;
        this.onSessionExpired = onSessionExpired;
        this.generation = 0;
        this.dialog = null;
        this.timer = null;
        this.loginReject = null;
        window.addEventListener("pagehide", this.close);
    }

    /** Libera el diálogo y su listener cuando se elimina la instancia. */
    destroy = () => {
        this.close();
        window.removeEventListener("pagehide", this.close);
    };

    /** Crea elementos con texto seguro; nunca interpreta respuestas del servidor como HTML. */
    element = (tag, text = "", className = "") => {
        const node = document.createElement(tag);
        node.textContent = text;
        node.className = className;
        return node;
    };

    /** Construye un diálogo nativo con foco contenido, cierre por Escape y devolución del foco. */
    openDialog = title => {
        this.close();
        this.previousFocus = document.activeElement;
        const dialog = this.element("dialog", "", "pf-mfa");
        const heading = this.element("h2", title);
        heading.id = "pfMfaTitle";
        dialog.setAttribute("aria-labelledby", heading.id);
        this.message = this.element("p", "", "pf-mfa__message");
        this.message.setAttribute("role", "status");
        this.message.setAttribute("aria-live", "polite");
        this.content = this.element("div");
        const close = this.element("button", "Cerrar", "pf-mfa__secondary");
        close.type = "button";
        close.addEventListener("click", this.close);
        dialog.addEventListener("cancel", event => {
            event.preventDefault();
            this.close();
        });
        // Conserva Tab/Shift+Tab dentro de los controles disponibles del diálogo.
        dialog.addEventListener("keydown", event => {
            if (event.key !== "Tab") return;
            const controls = Array.from(dialog.querySelectorAll("input:not([disabled]), button:not([disabled])"));
            const first = controls[0],
                last = controls.at(-1);
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last?.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first?.focus();
            }
        });
        dialog.append(heading, this.content, this.message, close);
        document.body.append(dialog);
        this.dialog = dialog;
        dialog.showModal();
        return this.generation;
    };

    /** Destruye material sensible de la interfaz e invalida las peticiones todavía pendientes. */
    close = () => {
        this.generation += 1;
        clearTimeout(this.timer);
        this.timer = null;
        this.enrollmentId = null;
        this.challengeToken = null;
        if (this.dialog) {
            this.dialog.querySelectorAll("input").forEach(input => {
                input.value = "";
            });
            this.dialog.querySelectorAll("img").forEach(img => img.removeAttribute("src"));
            this.dialog.close();
            this.dialog.remove();
            this.dialog = null;
            this.previousFocus?.focus();
        }
        if (this.loginReject) {
            const reject = this.loginReject;
            this.loginReject = null;
            const error = new Error("Autenticación cancelada. Inicia sesión nuevamente.");
            error.code = "MFA_CANCELLED";
            reject(error);
        }
    };

    /** Crea un formulario etiquetado, con botón y validación nativa del campo. */
    form = (labelText, buttonText, password = false) => {
        const form = this.element("form", "", "pf-mfa__form");
        const label = this.element("label", labelText);
        const input = this.element("input");
        input.required = true;
        input.type = password ? "password" : "text";
        input.autocomplete = password ? "current-password" : "one-time-code";
        input.maxLength = password ? 128 : 6;
        if (!password) {
            input.inputMode = "numeric";
            input.pattern = "[0-9]{6}";
        }
        label.append(input);
        const button = this.element("button", buttonText);
        button.type = "submit";
        form.append(label, button);
        return {
            form,
            input,
            button
        };
    };

    /** Programa la caducidad visual; la autorización y el tiempo válido los decide el backend. */
    expireAt = (expiresAt, action) => {
        clearTimeout(this.timer);
        const remaining = new Date(expiresAt).getTime() - Date.now();
        if (!Number.isFinite(remaining) || remaining <= 0) {
            action();
            return;
        }
        this.timer = setTimeout(action, Math.min(remaining, 10 * 60_000));
    };

    /** Muestra errores de vinculación. Una sesión revocada conduce al login sin repetir POST. */
    setupError = error => {
        if (error.status === 401) {
            this.close();
            this.onSessionExpired();
            return;
        }
        this.message.textContent = error.message || "No se confirmó la respuesta. Consulta el estado antes de repetir.";
    };

    /** Consulta primero el estado; solicita contraseña únicamente para una cuenta sin MFA activo. */
    openSetup = async () => {
        const generation = this.openDialog("Vincular autenticador");
        this.message.textContent = "Consultando el estado…";
        try {
            const httpResponse1 = await fetch(API_URL + "/api/auth/mfa/status", {
                method: 'GET',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer ' + (sessionStorage.getItem('backoffice_token') || '')
                },
                signal: AbortSignal.timeout(20000)
            });
            let responseData1;
            try {
                responseData1 = await httpResponse1.json();
                if (!responseData1 || typeof responseData1 !== 'object' || Array.isArray(responseData1) || httpResponse1.ok && responseData1.success !== true) {
                    throw new Error('Contrato no válido');
                }
            } catch {
                const error = new Error('El servidor devolvió una respuesta no válida. Consulta el estado de la operación antes de repetirla.');
                error.status = 502;
                error.code = 'INVALID_SERVER_RESPONSE';
                error.requestId = httpResponse1.headers.get('x-request-id') || null;
                throw error;
            }
            if (!httpResponse1.ok) {
                const error = new Error(responseData1.message || 'La solicitud no pudo completarse.');
                error.status = httpResponse1.status;
                error.code = responseData1.code;
                error.requestId = responseData1.requestId || httpResponse1.headers.get('x-request-id') || null;
                error.upstreamRequestId = responseData1.upstreamRequestId || null;
                throw error;
            }
            const result = responseData1;
            if (generation !== this.generation) return;
            if (typeof result.data?.mfaEnabled !== "boolean") throw new Error("Estado MFA no válido.");
            if (result.data.mfaEnabled) {
                this.message.textContent = "Tu autenticador ya está activo.";
                return;
            }
            this.message.textContent = result.data.pending ? "Existe una vinculación pendiente. Generar otro QR reemplazará ese intento." : "Confirma tu contraseña para generar el QR.";
            this.renderSetup(generation);
        } catch (error) {
            if (generation === this.generation) this.setupError(error);
        }
    };

    /** Envía una sola creación por clic y limpia la contraseña antes de esperar la respuesta. */
    renderSetup = generation => {
        const entry = this.form("Contraseña actual", "Generar QR", true);
        this.content.replaceChildren(entry.form);
        entry.input.focus();
        let busy = false;
        entry.form.addEventListener("submit", async event => {
            event.preventDefault();
            if (busy || !entry.form.reportValidity()) return;
            busy = true;
            entry.button.disabled = true;
            const password = entry.input.value;
            entry.input.value = "";
            this.message.textContent = "Preparando vinculación…";
            try {
                const httpResponse2 = await fetch(API_URL + "/api/auth/mfa/setup", {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: 'Bearer ' + (sessionStorage.getItem('backoffice_token') || '')
                    },
                    body: JSON.stringify({
                        password
                    }),
                    signal: AbortSignal.timeout(20000)
                });
                let responseData2;
                try {
                    responseData2 = await httpResponse2.json();
                    if (!responseData2 || typeof responseData2 !== 'object' || Array.isArray(responseData2) || httpResponse2.ok && responseData2.success !== true) {
                        throw new Error('Contrato no válido');
                    }
                } catch {
                    const error = new Error('El servidor devolvió una respuesta no válida. Consulta el estado de la operación antes de repetirla.');
                    error.status = 502;
                    error.code = 'INVALID_SERVER_RESPONSE';
                    error.requestId = httpResponse2.headers.get('x-request-id') || null;
                    throw error;
                }
                if (!httpResponse2.ok) {
                    const error = new Error(responseData2.message || 'La solicitud no pudo completarse.');
                    error.status = httpResponse2.status;
                    error.code = responseData2.code;
                    error.requestId = responseData2.requestId || httpResponse2.headers.get('x-request-id') || null;
                    error.upstreamRequestId = responseData2.upstreamRequestId || null;
                    throw error;
                }
                const result = responseData2;
                if (generation !== this.generation) return;
                const data = result.data;
                if (!data?.enrollmentId || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(data.qrCodeDataUrl || "")) {
                    throw new Error("La respuesta no contiene una vinculación válida. Cierra y consulta su estado.");
                }
                this.renderConfirmation(data, generation);
            } catch (error) {
                if (generation === this.generation) this.setupError(error);
            } finally {
                busy = false;
                entry.button.disabled = false;
            }
        });
    };

    /** Muestra el PNG recibido y confirma el código contra el identificador exacto de ese QR. */
    renderConfirmation = (data, generation) => {
        this.enrollmentId = data.enrollmentId;
        const image = this.element("img");
        image.src = data.qrCodeDataUrl;
        image.alt = "QR para vincular tu autenticador";
        image.width = 280;
        image.height = 280;
        const entry = this.form("Código del autenticador", "Confirmar activación");
        const instructions = this.element("p", "Escanea el QR con tu autenticador e ingresa sus seis dígitos.");
        this.content.replaceChildren(instructions, image, entry.form);
        this.message.textContent = "El QR solo se muestra durante esta vinculación.";
        entry.input.focus();
        this.expireAt(data.expiresAt, () => {
            if (generation !== this.generation) return;
            image.removeAttribute("src");
            entry.input.value = "";
            entry.button.disabled = true;
            this.enrollmentId = null;
            this.message.textContent = "La vinculación venció. Cierra y vuelve a comenzar.";
        });
        let busy = false;
        entry.form.addEventListener("submit", async event => {
            event.preventDefault();
            if (busy || !this.enrollmentId || !entry.form.reportValidity()) return;
            busy = true;
            entry.button.disabled = true;
            const code = entry.input.value;
            entry.input.value = "";
            try {
                const httpResponse3 = await fetch(API_URL + "/api/auth/mfa/confirm", {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: 'Bearer ' + (sessionStorage.getItem('backoffice_token') || '')
                    },
                    body: JSON.stringify({
                        enrollmentId: this.enrollmentId,
                        code
                    }),
                    signal: AbortSignal.timeout(20000)
                });
                let responseData3;
                try {
                    responseData3 = await httpResponse3.json();
                    if (!responseData3 || typeof responseData3 !== 'object' || Array.isArray(responseData3) || httpResponse3.ok && responseData3.success !== true) {
                        throw new Error('Contrato no válido');
                    }
                } catch {
                    const error = new Error('El servidor devolvió una respuesta no válida. Consulta el estado de la operación antes de repetirla.');
                    error.status = 502;
                    error.code = 'INVALID_SERVER_RESPONSE';
                    error.requestId = httpResponse3.headers.get('x-request-id') || null;
                    throw error;
                }
                if (!httpResponse3.ok) {
                    const error = new Error(responseData3.message || 'La solicitud no pudo completarse.');
                    error.status = httpResponse3.status;
                    error.code = responseData3.code;
                    error.requestId = responseData3.requestId || httpResponse3.headers.get('x-request-id') || null;
                    error.upstreamRequestId = responseData3.upstreamRequestId || null;
                    throw error;
                }
                const result = responseData3;
                if (generation !== this.generation) return;
                if (result.code !== "MFA_ENABLED" || result.data?.mfaEnabled !== true || result.data?.signInRequired !== true) {
                    throw new Error("No se confirmó la activación. Cierra y consulta el estado.");
                }
                this.close();
                this.onEnabled(result.message);
            } catch (error) {
                if (generation !== this.generation) return;
                if (error.code === "MFA_ENROLLMENT_INVALID") this.enrollmentId = null;
                this.setupError(error);
            } finally {
                busy = false;
                entry.button.disabled = !this.enrollmentId;
            }
        });
    };

    /** Devuelve el SIGNED_IN original o solicita el código cuando el login devuelve MFA_REQUIRED.
      * El llamador guarda el JWT únicamente después de que esta promesa termine correctamente.
      */
    completeSignIn = async result => {
        if (result?.code !== "MFA_REQUIRED") return this.validateSignIn(result);
        if (typeof result.data?.challengeToken !== "string" || !/^[a-f0-9]{64}$/i.test(result.data.challengeToken)) {
            throw new Error("El servidor no entregó un reto MFA válido.");
        }
        const generation = this.openDialog("Código de autenticación");
        this.challengeToken = result.data.challengeToken;
        const entry = this.form("Código de seis dígitos", "Iniciar sesión");
        this.content.append(entry.form);
        entry.input.focus();
        return new Promise((resolve, reject) => {
            this.loginReject = reject;
            this.expireAt(result.data.expiresAt, () => {
                if (generation !== this.generation) return;
                this.loginReject = null;
                this.close();
                reject(new Error("El reto venció. Inicia sesión nuevamente."));
            });
            let busy = false;
            entry.form.addEventListener("submit", async event => {
                event.preventDefault();
                if (busy || generation !== this.generation || !entry.form.reportValidity()) return;
                busy = true;
                entry.button.disabled = true;
                const code = entry.input.value;
                entry.input.value = "";
                try {
                    const httpResponse4 = await fetch(API_URL + "/api/auth/login/mfa", {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            Authorization: 'Bearer ' + (sessionStorage.getItem('backoffice_token') || '')
                        },
                        body: JSON.stringify({
                            challengeToken: this.challengeToken,
                            code
                        }),
                        signal: AbortSignal.timeout(20000)
                    });
                    let responseData4;
                    try {
                        responseData4 = await httpResponse4.json();
                        if (!responseData4 || typeof responseData4 !== 'object' || Array.isArray(responseData4) || httpResponse4.ok && responseData4.success !== true) {
                            throw new Error('Contrato no válido');
                        }
                    } catch {
                        const error = new Error('El servidor devolvió una respuesta no válida. Consulta el estado de la operación antes de repetirla.');
                        error.status = 502;
                        error.code = 'INVALID_SERVER_RESPONSE';
                        error.requestId = httpResponse4.headers.get('x-request-id') || null;
                        throw error;
                    }
                    if (!httpResponse4.ok) {
                        const error = new Error(responseData4.message || 'La solicitud no pudo completarse.');
                        error.status = httpResponse4.status;
                        error.code = responseData4.code;
                        error.requestId = responseData4.requestId || httpResponse4.headers.get('x-request-id') || null;
                        error.upstreamRequestId = responseData4.upstreamRequestId || null;
                        throw error;
                    }
                    const response = responseData4;
                    if (generation !== this.generation) return;
                    const signedIn = this.validateSignIn(response);
                    this.loginReject = null;
                    this.close();
                    resolve(signedIn);
                } catch (error) {
                    if (generation !== this.generation) return;
                    const uncertainResponse = (!error.status && ["TypeError", "TimeoutError", "AbortError"].includes(error.name)) || error.code === "INVALID_SERVER_RESPONSE";
                    if (uncertainResponse) {
                        this.loginReject = null;
                        this.close();
                        const accessError = new Error("Se perdió la respuesta del autenticador. Por seguridad inicia sesión de nuevo y utiliza un código nuevo; no se reenvió el código anterior.");
                        accessError.code = "MFA_RESPONSE_UNCONFIRMED";
                        reject(accessError);
                        return;
                    }
                    this.message.textContent = error.message;
                } finally {
                    busy = false;
                    entry.button.disabled = false;
                }
            });
        });
    };

    /** Impide guardar undefined o un token de reto como si fueran una sesión de acceso. */
    validateSignIn = result => {
        if (result?.code !== "SIGNED_IN" && !(result?.code === "MFA_ENROLLMENT_REQUIRED" && result.data?.user?.mfaEnrollmentRequired === true) || typeof result.data?.token !== "string" || !result.data.token || !result.data?.user?.id) {
            throw new Error("No se confirmó la sesión de acceso.");
        }
        return result;
    };
}
