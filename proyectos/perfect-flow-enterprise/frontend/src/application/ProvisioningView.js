import { API_URL } from "../config.js";
import { chart, chartGrid } from "../utils/ChartPresentation.js";
import { element } from "../components/element.js";
import { Inputs } from "../components/Inputs.js";
import { confirmReportAction } from "../components/ReportDialog.js";

/** Gráfica límites de reporte de la pantalla administrativa. */
function LimitesDeReporteChart(series, note = "") { return chart("Límites de reporte", series, note); }

/** Gráfica módulos configurados de la pantalla administrativa. */
function ModulosConfiguradosChart(series, note = "") { return chart("Módulos configurados", series, note); }

/**
    * Organiza el aprovisionamiento y sus resultados por comercio.
    * Las funciones de evento son campos flecha para conservar la instancia al pasarlas al DOM.
    * @param {Object} options Contenedor, sesión y acciones explícitas que necesita esta pantalla.
    */
export default class ProvisioningView {
    constructor({
        mainContent,
        setTitle,
        alertModal,
        showError,
        session
    }) {
        this.mainContent = mainContent;
        this.setTitle = setTitle;
        this.alertModal = alertModal;
        this.showError = showError;
        this.session = session;
    }
    /**
        * Presenta la configuración de aprovisionamiento del Backoffice por empresa.
        */
    /** Una instalación completa por comercio, con una sola configuración y archivos descargables. */
    renderInstallation = async (clientId, output) => {
        const section = element("section", "users__card");
        section.appendChild(element("h3", "users__card-title", "Instalación del comercio"));
        const status = element("p", "infoText", "Consultando configuración...");
        const files = element("div", "adminForm");
        section.append(status);
        output.appendChild(section);
        const url = API_URL + "/api/companies/" + encodeURIComponent(clientId);
        const request = async (method, suffix, body) => {
            const response = await fetch(url + suffix, {
                method, headers: { Authorization: "Bearer " + (sessionStorage.getItem("backoffice_token") || ""), "Content-Type": "application/json" },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(45000)
            });
            const result = await response.json();
            if (!response.ok || result.success !== true) throw new Error(result.message || "No fue posible completar la instalación.");
            return result.data;
        };
        let deployment, credentials, suggestions;
        try {
            [deployment, credentials, suggestions] = await Promise.all([request("GET", "/deployment"), request("GET", "/backoffice-secrets"), request("GET", "/deployment/suggestions")]);
        } catch (error) { status.textContent = error.message; return; }
        const environment = deployment.environment;
        const assertionStatusLabel = value => ({
            active: "Activa",
            pending_activation: "Pendiente de activación",
            revoked: "Revocada",
            not_configured: "No configurada"
        }[value] || "No configurada");
        const credentialsSummary = element("p", "infoText", "");
        const refreshCredentialsSummary = () => {
            credentialsSummary.textContent = `Puente Backoffice: ${assertionStatusLabel(credentials.bridgeStatus)} · Aserción de operador (correcciones de identidad): ${assertionStatusLabel(credentials.operatorAssertionStatus)} · API Key: ${assertionStatusLabel(credentials.apiCredentialStatus)}`;
        };
        refreshCredentialsSummary();
        section.append(credentialsSummary);
        status.textContent = (deployment.configured ? "Instalación registrada" : "Instalación nueva") + " · " + (environment === "production" ? "Producción" : "Desarrollo local");
        const form = element("form", "adminForm installationForm");
        const local = environment === "development";
        const addresses = suggestions.addresses;
        const fields = {};
        let group;
        const createGroup = (title, description, className = "") => {
            group = element("fieldset", "installationGroup " + className);
            group.appendChild(element("legend", "installationGroup__title", title));
            if (description) group.appendChild(element("p", "installationGroup__description", description));
            form.appendChild(group);
        };
        const add = (name, label, type = "text", value = "", required = true, details = {}) => {
            const field = new Inputs({ id: "install-" + name, labelTextContent: label, type, placeholder: details.placeholder || "" });
            field.input.value = value;
            field.input.required = required;
            if (type === "password") field.input.autocomplete = "off";
            if (details.variable) {
                const variable = element("code", "installationGroup__variable", details.variable);
                field.container.insertBefore(variable, field.input);
            }
            if (details.hint) {
                const hint = element("span", "installationGroup__hint", details.hint);
                hint.id = "install-" + name + "-help";
                field.input.setAttribute("aria-describedby", hint.id);
                field.container.appendChild(hint);
            }
            field.render(group);
            fields[name] = field.input;
        };

        createGroup("1. Direcciones de los servicios", "Enterprise consulta los despliegues existentes y sugiere direcciones locales disponibles. En producción utiliza tus URLs reales.");
        add("apiUrl", "URL privada de Perfect Flow API", "url", addresses.apiUrl || "");
        add("apiPublicUrl", "URL pública de Perfect Flow API", "url", addresses.apiPublicUrl || "");
        add("backofficeUrl", "URL privada de Backoffice", "url", addresses.backofficeUrl || "");
        add("backofficeOrigin", "URL pública de Backoffice", "url", addresses.backofficeOrigin || "");
        add("enterpriseUrl", "URL privada de Enterprise", "url", addresses.enterpriseUrl || "");

        const refreshAddresses = element("button", "button button--secondary", "Actualizar direcciones disponibles");
        refreshAddresses.type = "button";
        group.append(refreshAddresses);

        createGroup("2. Conexiones MongoDB del comercio", "Pega únicamente cada URI completa, sin el nombre de la variable ni las comillas. Usa las dos bases independientes del cliente.", "installationGroup--mongo");
        add("apiMongoUri", "Perfect Flow API — conexión operativa", "password", "", true, {
            variable: "MONGO_URI",
            placeholder: "mongodb+srv://usuario:...@cluster/perfectflow",
            hint: "Archivo: perfect-flow-api/.env · Base sugerida: perfectflow · Usuario: perfectflow_api_rw · Permiso: readWrite (lectura y escritura)."
        });
        add("reportingUri", "Reportes de Perfect Flow — solo lectura", "password", "", true, {
            variable: "PERFECT_FLOW_READONLY_MONGO_URI",
            placeholder: "mongodb+srv://usuario:...@cluster/perfectflow",
            hint: "Archivo: perfect-flow-backoffice/backend/.env · Base: la misma de Perfect Flow API · Usuario: perfectflow_backoffice_ro · Permiso: read (solo lectura). Enterprise también usa esta URI para consultar reportes."
        });
        add("backofficeMongoUri", "Backoffice — conexión administrativa", "password", "", true, {
            variable: "BACKOFFICE_MONGO_URI",
            placeholder: "mongodb+srv://usuario:...@cluster/perfectflow_backoffice",
            hint: "Archivo: perfect-flow-backoffice/backend/.env · Base sugerida: perfectflow_backoffice · Usuario: perfectflow_backoffice_rw · Permiso: readWrite (lectura y escritura)."
        });

        createGroup("3. Verificamex", "Credenciales de tu cuenta del proveedor. En local puedes guardar la clave de firma y dejar la URL vacía; se utilizará la consulta al proveedor hasta configurar el webhook HTTPS.");
        add("verificamexApiKey", "API Key de Verificamex", "password", "", false, { variable: "VERIFICAMEX_API_KEY" });
        add("webhookUrl", "URL HTTPS del webhook", "url", local ? "" : fields.apiPublicUrl.value + "/webhooks/verificamex", false, { variable: "VERIFICAMEX_WEBHOOK_URL", hint: local ? "Opcional en local. Déjalo vacío si no tienes una dirección pública HTTPS." : "URL pública de tu Perfect Flow API seguida de /webhooks/verificamex." });
        add("webhookSecret", "Clave de firma de webhooks", "password", "", false, { variable: "VERIFICAMEX_WEBHOOK_SECRET", hint: "Copia la clave de firma whsec_ del panel de Verificamex." });
        if (credentials.configured) add("backofficeMfaKey", "Clave MFA actual de Backoffice (conservar autenticadores)", "password", "", true, { variable: "MFA_ENCRYPTION_KEY" });

        const aws = deployment.awsLiveness || {};
        createGroup("4. Amazon AWS — preparación de identidad", "Región autorizada: Virginia. Estos datos no son credenciales y se conservan por comercio y entorno. El archivo se genera con la captura deshabilitada hasta realizar las verificaciones. No pegues claves de acceso ni tokens.");
        add("awsRegion", "Región de OCR y comparación facial", "text", "us-east-1", true, { variable: "AWS_REGION" });
        add("awsLivenessRegion", "Región de prueba de vida", "text", "us-east-1", true, { variable: "AWS_REKOGNITION_LIVENESS_REGION" });
        fields.awsRegion.readOnly = true;
        fields.awsLivenessRegion.readOnly = true;
        add("awsLivenessStreamRoleArn", "ARN del rol de captura temporal", "text", aws.awsLivenessStreamRoleArn || "", false, {
            variable: "AWS_LIVENESS_STREAM_ROLE_ARN",
            placeholder: "arn:aws:iam::123456789012:role/...",
            hint: "Opcional. Identifica el rol dedicado a la transmisión de Face Liveness de este comercio; no entrega permisos ni activa el servicio por sí solo."
        });
        if (local) add("awsProfile", "Nombre del perfil AWS local", "text", aws.awsProfile || "", false, {
            variable: "AWS_PROFILE",
            placeholder: "perfectflow",
            hint: "Opcional y exclusivo de desarrollo. Usa el perfil existente en tu computadora; no se copian credenciales."
        });

        const internalServices = deployment.internalServices || {};
        createGroup("5. Motores internos Perfect Flow (OCR y Prueba de vida)", "Genera automáticamente los secretos de 64 caracteres hexadecimales y los archivos .env de perfect-flow-ocr y perfect-flow-liveness junto con perfect-flow-api. Si ya tienes un microservicio compartido en ejecución, puedes pegar su secreto actual para conservarlo.");
        add("internalOcrUrl", "URL del microservicio OCR interno", "url", internalServices.internalOcrUrl ?? (local ? "http://127.0.0.1:4020" : ""), false, {
            variable: "PERFECT_FLOW_OCR_URL",
            placeholder: local ? "http://127.0.0.1:4020" : "https://ocr.tu-dominio.com",
            hint: "Déjalo vacío si este comercio no usará el motor OCR interno. En producción exige HTTPS."
        });
        add("internalOcrSecret", "Secreto OCR interno (opcional)", "password", "", false, {
            variable: "PERFECT_FLOW_OCR_SECRET",
            placeholder: "Déjalo vacío para generar uno nuevo automáticamente",
            hint: "Opcional: 64 caracteres hexadecimales. Si lo dejas vacío, Enterprise genera un secreto único al preparar la instalación."
        });
        add("internalLivenessUrl", "URL del microservicio de prueba de vida", "url", internalServices.internalLivenessUrl ?? (local ? "http://127.0.0.1:4022" : ""), false, {
            variable: "PERFECT_FLOW_LIVENESS_URL",
            placeholder: local ? "http://127.0.0.1:4022" : "https://liveness.tu-dominio.com",
            hint: "Déjalo vacío si este comercio no usará el motor propio de prueba de vida ONNX. En producción exige HTTPS."
        });
        add("internalLivenessSecret", "Secreto de prueba de vida (opcional)", "password", "", false, {
            variable: "PERFECT_FLOW_LIVENESS_SECRET",
            placeholder: "Déjalo vacío para generar uno nuevo automáticamente",
            hint: "Opcional: 64 caracteres hexadecimales. Si lo dejas vacío, Enterprise genera un secreto único y lo incluye en perfect-flow-api y perfect-flow-liveness."
        });

        fields.apiPublicUrl.addEventListener("change", () => {
            if (!local && fields.apiPublicUrl.value && (!fields.webhookUrl.value || fields.webhookUrl.value === "/webhooks/verificamex")) {
                fields.webhookUrl.value = fields.apiPublicUrl.value.replace(/\/$/, "") + "/webhooks/verificamex";
            }
        });
        createGroup("Módulos de Perfect Flow", "La clave de evidencia se conserva al rotar. Habilitar identidad no equivale a completar PLD.");
        const moduleLabel = element("label", "", "Identidad INE + prueba de vida");
        const moduleSelect = element("select");
        for (const [value, label] of [["true", "Habilitada"], ["false", "Deshabilitada"]]) { const option = element("option", "", label); option.value = value; moduleSelect.append(option); }
        moduleLabel.append(moduleSelect); group.append(moduleLabel); fields.pldIdentityEnabled = moduleSelect;
        const configuration = () => ({
            ...Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, field.value.trim()])),
            awsLivenessCaptureEnabled: false
        });
        const prepare = element("button", "button button--primary", deployment.configured ? "Preparar / rotar instalación" : "Generar instalación");
        prepare.type = "submit";
        const activate = element("button", "button button--primary", "Comprobar y activar instalación");
        activate.type = "button"; activate.disabled = true;
        const retry = element("button", "button button--secondary", "Reintentar activación del puente");
        retry.type = "button"; retry.hidden = true;
        const clear = element("button", "button button--secondary", "Limpiar datos visibles");
        clear.type = "button";
        const revoke = element("button", "button button--secondary", "Revocar acceso del comercio");
        revoke.type = "button"; revoke.hidden = !credentials.configured;
        const operatorAssertionBtn = element(
            "button",
            "button button--secondary",
            credentials.operatorAssertionSecretConfigured ? "Rotar clave de operador" : "Aprovisionar clave de operador"
        );
        operatorAssertionBtn.type = "button";
        operatorAssertionBtn.hidden = !credentials.configured || credentials.bridgeStatus === "revoked";
        const retryOperatorAssertionBtn = element(
            "button",
            "button button--secondary",
            "Reintentar activación de clave de operador"
        );
        retryOperatorAssertionBtn.type = "button";
        retryOperatorAssertionBtn.hidden = !credentials.configured || credentials.operatorAssertionStatus !== "pending_activation";
        const actions = element("div", "installationForm__actions");
        actions.append(prepare, activate, retry, operatorAssertionBtn, retryOperatorAssertionBtn, clear, revoke);
        form.append(actions);
        section.append(form, files);
        let draft, config, issued;
        refreshAddresses.addEventListener("click", async () => {
            refreshAddresses.disabled = true;
            try {
                const result = await request("GET", "/deployment/suggestions");
                for (const [name, value] of Object.entries(result.addresses)) if (fields[name]) fields[name].value = value || "";
                draft = null; config = null;
                activate.disabled = true; files.replaceChildren();
                status.textContent = "Direcciones actualizadas. Genera la instalación para continuar.";
            } catch (error) { this.showError(error); }
            finally { refreshAddresses.disabled = false; }
        });
        const addFiles = generated => {
            for (const [project, content] of Object.entries(generated || {})) {
                const button = element("button", "button button--secondary", "Descargar " + project + " .env");
                button.type = "button";
                button.addEventListener("click", () => {
                    const objectUrl = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
                    const link = element("a", "");
                    link.href = objectUrl; link.download = project + "-" + clientId + ".env";
                    document.body.appendChild(link); link.click(); link.remove();
                    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
                });
                files.appendChild(button);
            }
        };
        form.addEventListener("submit", async event => {
            event.preventDefault();
            if (!form.reportValidity()) return;
            if (deployment.configured && !await confirmReportAction("Preparar nuevas claves", "Instala la nueva API antes de activar. Las credenciales actuales se rotarán únicamente al confirmar la activación.")) return;
            prepare.disabled = true; activate.disabled = true;
            try {
                config = configuration();
                draft = await request("POST", "/installation/prepare", { environment, configuration: config });
                files.replaceChildren(); addFiles(draft.files);
                status.textContent = "Paso 1: descarga e instala el .env de Perfect Flow API (y los .env de OCR / Prueba de vida si los habilitaste). Inicia sus servidores y después comprueba y activa.";
                activate.disabled = false;
            } catch (error) { this.showError(error); }
            finally { prepare.disabled = false; }
        });
        activate.addEventListener("click", async () => {
            if (!draft || !config) return;
            if (credentials.configured && !await confirmReportAction("Rotar credenciales", "Se reemplazarán las claves de Backoffice y API de este comercio. ¿Continuar?")) return;
            activate.disabled = true; prepare.disabled = true;
            try {
                deployment = await request("PUT", "/deployment", { environment, apiUrl: config.apiUrl, apiPublicUrl: config.apiPublicUrl, backofficeUrl: config.backofficeUrl, backofficeOrigin: config.backofficeOrigin, reportingUri: config.reportingUri, backofficeMongoUri: config.backofficeMongoUri, infrastructureSecret: draft.infrastructureSecret, ...draft.awsLiveness, ...(draft.internalServices || {}) });
                issued = await request("POST", "/backoffice-secrets", {
                    rotate: credentials.configured, includeApiKey: true,
                    rotateApiKey: credentials.apiCredentialStatus === "active", installation: config
                });
                credentials.configured = true;
                credentials.bridgeStatus = issued.bridgeStatus;
                credentials.operatorAssertionStatus = issued.operatorAssertionStatus;
                credentials.operatorAssertionSecretConfigured = Boolean(issued.operatorAssertionSecretConfigured || issued.operatorAssertionStatus === "active");
                credentials.apiCredentialStatus = issued.apiCredentialStatus;
                refreshCredentialsSummary();
                operatorAssertionBtn.textContent = "Rotar clave de operador";
                operatorAssertionBtn.hidden = false;
                addFiles(issued.files);
                status.textContent = issued.bridgeStatus === "active" && issued.apiCredentialStatus === "active" ?
                    "Instalación activa. Descarga los archivos de Backoffice y de integración del comercio, instálalos y reinicia." :
                    "La instalación fue registrada; conserva los archivos descargados y reintenta la activación si está pendiente.";
                retry.hidden = issued.bridgeStatus === "active" && issued.apiCredentialStatus === "active";
                revoke.hidden = false;
                // Evita repetir una emisión de credenciales que ya se confirmó.
                draft = null;
            } catch (error) { this.showError(error); activate.disabled = false; }
            finally { prepare.disabled = false; }
        });
        retry.addEventListener("click", async () => {
            retry.disabled = true;
            try {
                if (!issued || !config) throw new Error("Consulta nuevamente la instalación.");
                if (issued.bridgeStatus !== "active") {
                    await request("POST", "/backoffice-secrets/activate", {});
                    issued.bridgeStatus = "active";
                }
                if (issued.apiCredentialStatus !== "active") {
                    const current = await request("GET", "/backoffice-secrets");
                    const rotate = current.apiCredentialStatus === "active";
                    if (rotate && !await confirmReportAction("Completar API Key", "La clave de API anterior sigue activa. ¿Renovarla ahora?")) return;
                    const result = await request("POST", "/credentials", { rotate, installation: config });
                    addFiles(result.files);
                    issued.apiCredentialStatus = result.credentialStatus;
                }
                status.textContent = "Instalación activa. Descarga los archivos pendientes.";
                retry.hidden = true;
            } catch (error) { this.showError(error); }
            finally { retry.disabled = false; }
        });
        clear.addEventListener("click", () => {
            draft = null; config = null; issued = null; files.replaceChildren(); activate.disabled = true;
            for (const field of Object.values(fields)) if (field.type === "password") field.value = "";
        });
        operatorAssertionBtn.addEventListener("click", async () => {
            const isRotate = Boolean(credentials.operatorAssertionSecretConfigured && credentials.operatorAssertionStatus === "active");
            if (isRotate && !await confirmReportAction("Rotar clave de operador", "Se reemplazará únicamente la clave independiente de aserción de operador (PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET). La API Key, el puente y el JWT actuales no cambiarán. ¿Continuar?")) return;
            operatorAssertionBtn.disabled = true;
            try {
                const res = await request("POST", "/backoffice-secrets/operator-assertion", { rotate: isRotate });
                credentials.operatorAssertionStatus = res.operatorAssertionStatus;
                credentials.operatorAssertionSecretConfigured = true;
                operatorAssertionBtn.textContent = "Rotar clave de operador";
                retryOperatorAssertionBtn.hidden = res.operatorAssertionStatus !== "pending_activation";
                refreshCredentialsSummary();
                if (res.envSnippet) {
                    addFiles({ "perfect-flow-backoffice-operator-assertion": res.envSnippet });
                }
                status.textContent = res.operatorAssertionStatus === "active"
                    ? "Clave independiente de operador activada sin modificar API Key, puente ni JWT. Descarga el fragmento .env ahora (entrega única) y añádelo al Backoffice."
                    : "Clave de operador guardada como pendiente. Usa 'Reintentar activación de clave de operador' sin rotarla cuando API responda.";
            } catch (error) { this.showError(error); }
            finally { operatorAssertionBtn.disabled = false; }
        });
        retryOperatorAssertionBtn.addEventListener("click", async () => {
            retryOperatorAssertionBtn.disabled = true;
            try {
                const res = await request("POST", "/backoffice-secrets/operator-assertion/activate", {});
                credentials.operatorAssertionStatus = res.operatorAssertionStatus || "active";
                retryOperatorAssertionBtn.hidden = true;
                refreshCredentialsSummary();
                status.textContent = "Clave independiente de operador activada sin rotar credenciales.";
            } catch (error) { this.showError(error); }
            finally { retryOperatorAssertionBtn.disabled = false; }
        });
        revoke.addEventListener("click", async () => {
            if (!await confirmReportAction("Revocar acceso", "El puente y la clave de aserción de operador dejarán de estar disponibles para este comercio. ¿Continuar?")) return;
            try {
                await request("POST", "/backoffice-secrets/revoke", {});
                credentials.bridgeStatus = "revoked";
                credentials.operatorAssertionStatus = "revoked";
                operatorAssertionBtn.hidden = true;
                refreshCredentialsSummary();
                status.textContent = "Puente y clave de aserción de operador revocados.";
            }
            catch (error) { this.showError(error); }
        });
    };
    renderProvisioning = async () => {
        this.mainContent.replaceChildren();
        this.setTitle("Aprovisionamiento del cliente", "Genera la instalación completa de cada comercio y administra sus módulos y límites.");

        const form = element("form", "adminForm");
        const client = new Inputs({
            id: "provisionClientId",
            labelTextContent: "clientId del comercio"
        });
        client.render(form);
        const load = element("button", "button button--primary", "Consultar configuración");
        load.type = "submit";
        form.appendChild(load);
        this.mainContent.appendChild(form);
        const output = element("section", "users__card");
        this.mainContent.appendChild(output);
        form.addEventListener("submit", async event => {
            event.preventDefault();
            output.replaceChildren();
            const clientId = client.input.value.trim();
            if (!clientId) {
                return this.alertModal.open("Indica el clientId.");
            }
            if (this.session.currentUser?.role === "admin") await this.renderInstallation(clientId, output);
            try {
                const _httpResponse = await fetch(API_URL + `/api/companies/${encodeURIComponent(clientId)}/provisioning`, {
                    method: "GET",
                    headers: {
                        Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`
                    },
                    signal: AbortSignal.timeout(20000)
                });
                const _responseData = await _httpResponse.json();
                if (!_httpResponse.ok) {
                    const error = new Error(_responseData.message || "No fue posible completar la operación.");
                    error.status = _httpResponse.status;
                    error.code = _responseData.code;
                    error.requestId = _responseData.requestId || _httpResponse.headers.get("x-request-id");
                    error.upstreamRequestId = _responseData.upstreamRequestId;
                    throw error;
                }
                if (!_responseData || _responseData.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
                const response = _responseData;
                const config = response.data;
                output.appendChild(element("h3", "users__card-title", `Comercio ${clientId}`));
                output.appendChild(element("p", "infoText", "Este JSON solo contiene parámetros no secretos. Para que el Backoffice lo consuma se requiere conectar su backend con Enterprise."));
                output.appendChild(chartGrid(ModulosConfiguradosChart((config.modules || []).map(module => ({
                    label: module,
                    total: 1
                })), "Se presenta únicamente la configuración consultada."), LimitesDeReporteChart([{
                    label: "Días máximos por reporte",
                    total: config.limits.maxReportDays
                }, {
                    label: "Registros máximos por página",
                    total: config.limits.pageSize
                }], "Los valores tienen unidades distintas; no representan volumen de operaciones.")));
                const status = new Inputs({
                    id: "provisionEnabled",
                    labelTextContent: "Estado",
                    options: [{
                        value: "true",
                        text: "Habilitado"
                    }, {
                        value: "false",
                        text: "Suspendido"
                    }]
                });
                status.render(output);
                status.input.value = String(config.enabled);
                const modules = new Inputs({
                    id: "provisionModules",
                    labelTextContent: "Módulos separados por coma"
                });
                modules.render(output);
                modules.input.value = config.modules.join(", ");
                const days = new Inputs({
                    id: "provisionMaxDays",
                    type: "number",
                    labelTextContent: "Máximo de días por reporte"
                });
                days.render(output);
                days.input.value = config.limits.maxReportDays;
                const size = new Inputs({
                    id: "provisionPageSize",
                    type: "number",
                    labelTextContent: "Filas por página"
                });
                size.render(output);
                size.input.value = config.limits.pageSize;
                const view = element("pre", "companies__preview");
                view.textContent = JSON.stringify(config, null, 2);
                output.appendChild(view);
                const copy = element("button", "button button--secondary", "Copiar JSON sin secretos");
                copy.addEventListener("click", () => navigator.clipboard.writeText(view.textContent).then(() => this.alertModal.open("Configuración copiada.")).catch(this.showError));
                output.appendChild(copy);
                if (this.session.currentUser.role === "admin") {
                    // El superadmin pertenece al Backoffice del comercio, no a la base Enterprise.
                    const superadminSection = element("section", "users__card");
                    superadminSection.appendChild(element("h3", "users__card-title", "Superadmin del Backoffice"));
                    superadminSection.appendChild(element("p", "infoText", "Crea aquí al responsable principal del Backoffice. Podrá iniciar sesión y administrar usuarios " + "de este comercio. No podrá crear otros superadmins."));
                    const superadminStatus = element("p", "infoText", "Consulta el estado para crear la cuenta.");
                    const checkSuperadmin = element("button", "button button--secondary", "Consultar superadmin");
                    checkSuperadmin.type = "button";
                    superadminSection.append(superadminStatus, checkSuperadmin);
                    const superadminForm = element("form", "adminForm");
                    const superadminUsername = new Inputs({
                        id: "superadminUsername",
                        labelTextContent: "Usuario superadmin (3 a 60 caracteres)"
                    });
                    const superadminPassword = new Inputs({
                        id: "superadminPassword",
                        type: "password",
                        labelTextContent: "Contraseña inicial (mínimo 14 caracteres)"
                    });
                    superadminUsername.render(superadminForm);
                    superadminPassword.render(superadminForm);
                    superadminUsername.input.required = true;
                    superadminUsername.input.minLength = 3;
                    superadminUsername.input.maxLength = 60;
                    superadminPassword.input.required = true;
                    superadminPassword.input.minLength = 14;
                    superadminPassword.input.maxLength = 128;
                    superadminPassword.input.autocomplete = "new-password";
                    const createSuperadmin = element("button", "button button--primary", "Crear superadmin");
                    createSuperadmin.type = "submit";
                    superadminForm.appendChild(createSuperadmin);
                    superadminForm.classList.add("hidden");
                    superadminForm.querySelectorAll("input, button").forEach(input => {
                        input.disabled = true;
                    });
                    superadminSection.appendChild(superadminForm);
                    output.appendChild(superadminSection);
                    /**
                        * Actualiza el estado del administrador principal en la pantalla de aprovisionamiento.
                        */
                    const refreshSuperadmin = async () => {
                        const _httpResponse6 = await fetch(API_URL + `/api/companies/${encodeURIComponent(clientId)}/backoffice-superadmin`, {
                            method: "GET",
                            headers: {
                                Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`
                            },
                            signal: AbortSignal.timeout(20000)
                        });
                        const _responseData6 = await _httpResponse6.json();
                        if (!_httpResponse6.ok) {
                            const error = new Error(_responseData6.message || "No fue posible completar la operación.");
                            error.status = _httpResponse6.status;
                            error.code = _responseData6.code;
                            error.requestId = _responseData6.requestId || _httpResponse6.headers.get("x-request-id");
                            error.upstreamRequestId = _responseData6.upstreamRequestId;
                            throw error;
                        }
                        if (!_responseData6 || _responseData6.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
                        const result = _responseData6;
                        const data = result.data;
                        if (data.configured) {
                            superadminStatus.textContent = `Cuenta existente: ${data.user.username} · ${data.user.active ? "Activa" : "Inactiva"}`;
                            superadminForm.classList.add("hidden");
                            superadminForm.querySelectorAll("input, button").forEach(input => {
                                input.disabled = true;
                            });
                        } else {
                            superadminStatus.textContent = "Este comercio todavía no tiene superadmin.";
                            superadminForm.classList.remove("hidden");
                            superadminForm.querySelectorAll("input, button").forEach(input => {
                                input.disabled = false;
                            });
                        }
                    };
                    checkSuperadmin.addEventListener("click", async () => {
                        checkSuperadmin.disabled = true;
                        try {
                            await refreshSuperadmin();
                        } catch (error) {
                            superadminStatus.textContent = error.message;
                            this.showError(error);
                        } finally {
                            checkSuperadmin.disabled = false;
                        }
                    });
                    superadminForm.addEventListener("submit", async event => {
                        event.preventDefault();
                        if (createSuperadmin.disabled) return;
                        try {
                            if (!await confirmReportAction("Crear superadmin", `¿Crear superadmin para el comercio ${clientId}?`)) {
                                return;
                            }
                            createSuperadmin.disabled = true;
                            const _httpResponse7 = await fetch(API_URL + `/api/companies/${encodeURIComponent(clientId)}/backoffice-superadmin`, {
                                method: "POST",
                                headers: {
                                    Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`,
                                    "Content-Type": "application/json"
                                },
                                body: JSON.stringify({
                                    username: superadminUsername.input.value.trim(),
                                    password: superadminPassword.input.value
                                }),
                                signal: AbortSignal.timeout(20000)
                            });
                            const _responseData7 = await _httpResponse7.json();
                            if (!_httpResponse7.ok) {
                                const error = new Error(_responseData7.message || "No fue posible completar la operación.");
                                error.status = _httpResponse7.status;
                                error.code = _responseData7.code;
                                error.requestId = _responseData7.requestId || _httpResponse7.headers.get("x-request-id");
                                error.upstreamRequestId = _responseData7.upstreamRequestId;
                                throw error;
                            }
                            if (!_responseData7 || _responseData7.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
                            superadminPassword.input.value = "";
                            await refreshSuperadmin();
                            this.alertModal.open("Superadmin creado en Backoffice. Ya puede iniciar sesión y administrar usuarios.");
                        } catch (error) {
                            this.showError(error);
                        } finally {
                            superadminPassword.input.value = "";
                            createSuperadmin.disabled = false;
                        }
                    });
                    // Consulta inicial solamente tras pulsar «Consultar configuración».
                    checkSuperadmin.click();
                }
                if (this.session.currentUser.role === "admin") {
                    const save = element("button", "button button--primary", "Guardar aprovisionamiento");
                    save.addEventListener("click", async () => {
                        try {
                            const _httpResponse8 = await fetch(API_URL + `/api/companies/${encodeURIComponent(clientId)}/provisioning`, {
                                method: "PUT",
                                headers: {
                                    Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`,
                                    "Content-Type": "application/json"
                                },
                                body: JSON.stringify({
                                    enabled: status.input.value === "true",
                                    modules: modules.input.value.split(",").map(item => item.trim()).filter(Boolean),
                                    maxReportDays: Number(days.input.value),
                                    pageSize: Number(size.input.value)
                                }),
                                signal: AbortSignal.timeout(20000)
                            });
                            const _responseData8 = await _httpResponse8.json();
                            if (!_httpResponse8.ok) {
                                const error = new Error(_responseData8.message || "No fue posible completar la operación.");
                                error.status = _httpResponse8.status;
                                error.code = _responseData8.code;
                                error.requestId = _responseData8.requestId || _httpResponse8.headers.get("x-request-id");
                                error.upstreamRequestId = _responseData8.upstreamRequestId;
                                throw error;
                            }
                            if (!_responseData8 || _responseData8.success !== true) throw new Error("El servidor devolvió una respuesta no válida.");
                            const result = _responseData8;
                            view.textContent = JSON.stringify(result.data, null, 2);
                            this.alertModal.open("Aprovisionamiento guardado en Enterprise.");
                        } catch (error) {
                            this.showError(error);
                        }
                    });
                    output.appendChild(save);
                }
            } catch (error) {
                this.showError(error);
            }
        });
    };
}
