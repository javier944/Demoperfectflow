import { API_URL } from "../config.js";
import { element } from "../components/element.js";
import { Inputs } from "../components/Inputs.js";
import { confirmReportAction } from "../components/ReportDialog.js";

/** Pantalla de preparación del paquete Demo exclusivamente para el cliente 1. */
export default class DemoInstallationView {
    constructor({ mainContent, setTitle, showError, navigate }) {
        this.mainContent = mainContent;
        this.setTitle = setTitle;
        this.showError = showError;
        this.navigate = navigate;
    }

    render = async () => {
        this.mainContent.replaceChildren();
        this.setTitle("Demo", "Instalación independiente de demostración, exclusiva del cliente 1.");

        const section = element("section", "users__card");
        const status = element("p", "infoText", "Consultando cliente 1...");
        section.append(element("h3", "users__card-title", "Demo · Cliente 1"), status);
        this.mainContent.appendChild(section);

        let current;
        try {
            const response = await fetch(API_URL + "/api/enterprise/demo/installation", {
                method: "GET",
                headers: {
                    Authorization: "Bearer " + (sessionStorage.getItem("backoffice_token") || "")
                },
                cache: "no-store",
                signal: AbortSignal.timeout(45000)
            });
            const result = await response.json();
            if (!response.ok || result.success !== true) {
                throw new Error(result.message || "No fue posible preparar Demo.");
            }
            current = result.data;
        } catch (error) {
            status.textContent = error.message;
            return;
        }

        if (!current.registered || !current.configured) {
            status.textContent = current.registered
                ? "Registra primero el despliegue de Perfect Flow API del cliente 1 en Aprovisionamiento."
                : "Registra primero el cliente 1 en Empresas. El cliente 2 no se utilizará para Demo.";
            const next = element(
                "button",
                "button button--primary",
                current.registered ? "Ir a Aprovisionamiento" : "Ir a Empresas"
            );
            next.addEventListener("click", () => this.navigate(current.registered ? "provisioning" : "companies"));
            section.appendChild(next);
            return;
        }

        status.textContent =
            "API del cliente 1: " +
            current.apiUrl +
            " · " +
            (current.environment === "production" ? "Producción" : "Desarrollo local");

        const local = current.environment === "development";
        const form = element("form", "adminForm installationForm");
        const group = element("fieldset", "installationGroup");
        group.append(element("legend", "installationGroup__title", "Configuración del Demo"));

        const fields = {};
        const addField = (name, label, type, value = "", required = true) => {
            const input = new Inputs({ id: "demo-install-" + name, labelTextContent: label, type });
            input.input.value = value;
            input.input.required = required;
            if (type === "password") {
                input.input.autocomplete = "off";
            }
            input.render(group);
            fields[name] = input.input;
        };

        addField("apiPublicUrl", "URL pública de API del cliente 1", "url", current.apiUrl);
        addField("demoOrigin", "URL pública de Demo Frontend", "url", local ? "http://localhost:5501" : "");
        addField("demoBackendUrl", "URL privada de Demo Backend", "url", local ? "http://127.0.0.1:3000" : "");
        addField("demoPaymentProcessor", "Procesador autorizado del Demo", "text", "test");

        const active = current.credentialStatus === "active";
        let mode;
        if (active) {
            mode = new Inputs({
                id: "demo-install-key-mode",
                labelTextContent: "API Key del cliente 1",
                options: [
                    { value: "existing", text: "Usar clave vigente" },
                    { value: "rotate", text: "Generar nueva clave (rotar)" }
                ]
            });
            mode.render(group);
            addField("existingApiKey", "API Key pfm_ vigente del cliente 1", "password");
            mode.input.addEventListener("change", () => {
                const useExisting = mode.input.value === "existing";
                fields.existingApiKey.required = useExisting;
                fields.existingApiKey.closest("label").hidden = !useExisting;
            });
        }

        const generate = element("button", "button button--primary", "Generar archivos de Demo");
        generate.type = "submit";
        const clear = element("button", "button button--secondary", "Limpiar archivos");
        clear.type = "button";

        const actions = element("div", "installationForm__actions");
        actions.append(generate, clear);
        form.append(group, actions);

        const output = element("div", "installationForm__actions");
        section.append(form, output);

        clear.addEventListener("click", () => {
            output.replaceChildren();
            if (fields.existingApiKey) {
                fields.existingApiKey.value = "";
            }
        });

        form.addEventListener("submit", async event => {
            event.preventDefault();
            if (!form.reportValidity()) {
                return;
            }
            const rotate = mode?.input.value === "rotate";
            if (
                rotate &&
                !(await confirmReportAction(
                    "Rotar API Key del cliente 1",
                    "La clave anterior del cliente 1 dejará de funcionar. ¿Continuar?"
                ))
            ) {
                return;
            }

            generate.disabled = true;
            try {
                const body = {
                    ...Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.value.trim()])),
                    rotate
                };
                const response = await fetch(API_URL + "/api/enterprise/demo/installation", {
                    method: "POST",
                    headers: {
                        Authorization: "Bearer " + (sessionStorage.getItem("backoffice_token") || ""),
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify(body),
                    cache: "no-store",
                    signal: AbortSignal.timeout(45000)
                });
                const payload = await response.json();
                if (!response.ok || payload.success !== true) {
                    throw new Error(payload.message || "No fue posible preparar Demo.");
                }
                const result = payload.data;

                output.replaceChildren();
                const labels = {
                    "client-demo-backend": "Descargar Demo Backend .env",
                    "client-demo-frontend": "Descargar Demo Frontend .env",
                    "demo-api-config": "Descargar configuración adicional API cliente 1"
                };
                for (const [project, content] of Object.entries(result.files)) {
                    const button = element("button", "button button--secondary", labels[project]);
                    button.type = "button";
                    button.addEventListener("click", () => {
                        const href = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
                        const link = element("a");
                        link.href = href;
                        link.download = project + "-1.env";
                        document.body.appendChild(link);
                        link.click();
                        link.remove();
                        setTimeout(() => URL.revokeObjectURL(href), 1000);
                    });
                    output.appendChild(button);
                }

                status.textContent =
                    "Archivos generados. Instala los .env del Demo y agrega las variables adicionales a la API del cliente 1 sin sustituir sus URI ni secretos. Reinicia esa API y Demo.";
                if (fields.existingApiKey) {
                    fields.existingApiKey.value = "";
                }
                generate.disabled = true;
                return;
            } catch (error) {
                this.showError(error);
            }
            generate.disabled = false;
        });
    };
}
