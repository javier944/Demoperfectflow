import { describeProviderMessage } from "../utils/describeProviderMessage.js";

// El servidor decide cuándo aceptar otra solicitud; este tiempo solo informa al usuario.
function retryAfterMs(value) {
    if (value && /^\d+$/.test(value)) {
        const seconds = Number(value);
        if (Number.isSafeInteger(seconds * 1000)) return seconds * 1000;
    }
    const retryAt = value && /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)/.test(value) ? Date.parse(value) : NaN;
    return Number.isFinite(retryAt) ? Math.max(0, retryAt - Date.now()) : 60_000;
}

/** Comprueba la sesión del portal antes de abrir el centro de operaciones. */
export default class DemoPortalAccess {
    constructor(origin) {
        this.origin = origin;
    }

    send = async (input, options = {}) => {
        const headers = new Headers(options.headers);
        headers.set("X-Demo-Portal", "1");
        const response = await fetch(input, { ...options, headers, credentials: "same-origin" });
        if (response.headers.get("X-Demo-Session") === "required") window.location.reload();
        return response;
    };

    async request(action, body) {
        const response = await fetch(this.origin + "/client-api/demo-lab/public/" + action, {
            cache: "no-store",
            credentials: "same-origin",
            signal: AbortSignal.timeout(25000),
            ...(body !== undefined && {
                method: "POST",
                headers: { "Content-Type": "application/json", "X-Demo-Portal": "1" },
                body: JSON.stringify(body)
            })
        });
        const result = await response.json().catch(() => null);
        if (action === "me" && response.status === 401) return false;
        if (!response.ok || result?.success !== true) {
            const error = new Error(result?.message || (response.status === 429
                ? "Demasiadas solicitudes. Intenta más tarde."
                : "No se pudo comprobar el acceso al portal."));
            error.httpStatus = response.status;
            error.requestId = response.headers.get("X-Request-Id") || result?.requestId;
            if (response.status === 429) error.retryAfterMs = retryAfterMs(response.headers.get("Retry-After"));
            throw error;
        }
        return true;
    }

    showAccessError(error, status, submit) {
        if (error.httpStatus !== 429) {
            status.textContent = describeProviderMessage(error.message);
            submit.disabled = false;
            return;
        }
        const retryUntil = Date.now() + error.retryAfterMs;
        const update = () => {
            const seconds = Math.max(0, Math.ceil((retryUntil - Date.now()) / 1000));
            submit.disabled = seconds > 0;
            if (!seconds) {
                status.textContent = "Ya puedes intentar iniciar sesión nuevamente.";
                return;
            }
            const minutes = Math.floor(seconds / 60);
            const remainingSeconds = seconds % 60;
            const remaining = minutes ? minutes + " min " + remainingSeconds + " s" : seconds + " s";
            status.textContent = "Demasiadas solicitudes. Espera " + remaining + " antes de volver a intentarlo.";
            window.setTimeout(update, 1000);
        };
        update();
    }

    async render(container) {
        const form = container.querySelector("#demoAccessForm");
        const status = container.querySelector("#demoAccessStatus");
        const submit = form.querySelector("[type='submit']");
        const password = form.elements.password;
        const toggle = container.querySelector("#demoAccessTogglePassword");
        toggle.addEventListener("click", () => {
            const visible = password.type === "password";
            password.type = visible ? "text" : "password";
            toggle.textContent = visible ? "Ocultar" : "Mostrar";
            toggle.setAttribute("aria-pressed", String(visible));
        });

        try {
            if (await this.request("me")) return;
            status.textContent = "";
            submit.disabled = false;
        } catch (error) {
            this.showAccessError(error, status, submit);
        }

        await new Promise(resolve => {
            form.addEventListener("submit", async event => {
                event.preventDefault();
                if (submit.disabled) return;
                submit.disabled = true;
                status.textContent = "Comprobando el acceso…";
                try {
                    await this.request("login", { email: form.elements.email.value.trim(), password: password.value });
                    if (!await this.request("me")) throw new Error("El portal no confirmó el acceso.");
                    status.textContent = "";
                    resolve();
                } catch (error) {
                    this.showAccessError(error, status, submit);
                } finally {
                    password.value = "";
                }
            });
        });
    }
}
