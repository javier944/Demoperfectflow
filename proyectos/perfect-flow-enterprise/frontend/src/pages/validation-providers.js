import "../styles/index.css";
import "../styles/validation-providers.css";
import { API_URL } from "../config.js";
import { startPage } from "../application/startPage.js";
import { Title } from "../components/Title.js";
import { Inputs } from "../components/Inputs.js";
import { Headers } from "../components/Headers.js";
import { formatProviderText } from "../utils/ReportFields.js";
import { MexicoDateFormatter } from "../utils/MexicoDateFormatter.js";
import ProviderServicesView from "../application/ProviderServicesView.js";
import ProviderCostsView from "../application/ProviderCostsView.js";

const monterreyDates = new MexicoDateFormatter("America/Monterrey");

/** Pantalla con consultas, validaciones y renderizado explícitos. No calcula ni modifica costos. */
export const renderPage = async ({
    session,
    showError
}) => {
    document.querySelector("#topbarTitle").textContent = "Proveedores";
    const form = document.querySelector("#providersForm");
    const settings = document.querySelector("#providerSettings");
    const feedback = document.querySelector("#providerFeedback");
    const loadState = document.querySelector("#providerLoadState");
    const fallback = document.querySelector("#providerFallback");
    const stpEnabled = document.querySelector("#stpEnabled");
    const verificamexEnabled = document.querySelector("#verificamexEnabled");
    const saveButton = document.querySelector("#saveProviders");
    const reloadButton = document.querySelector("#reloadProviders");
    const previousButton = document.querySelector("#previousProviderChanges");
    const nextButton = document.querySelector("#nextProviderChanges");
    const canEdit = session.currentUser.role === "admin";
    let currentPolicy = null;
    let currentConfigured = null;
    let historyPage = 1;
    let pendingChange = null;
    let saving = false;
    const titleClass = new Title({
        text: "Proveedores",
        id: "providersTitle"
    });
    titleClass.render(document.querySelector("#providersHeading"));
    titleClass.title.id = "providersTitle";
    const deploymentClient = new Inputs({ id: "providerClientId", labelTextContent: "Comercio / despliegue" });
    deploymentClient.render(document.querySelector("#providersHeading"));
    deploymentClient.input.value = new URLSearchParams(window.location.search).get("clientId") || "";
    const servicesView = new ProviderServicesView();
    servicesView.render(document.querySelector("#providerCatalog"));
    const canReadCosts = ["admin", "auditor"].includes(session.currentUser.role);
    const costsView = canReadCosts ? new ProviderCostsView({ canEdit, showError }) : null;
    if (costsView) {
        const costsContainer = document.querySelector("#providerCosts");
        costsContainer.hidden = false;
        document.querySelector("#providerCostsLink").hidden = false;
        costsView.render(costsContainer);
    }
    let loadedClient = null;
    let selectionVersion = 0;
    const clientQuery = () => "clientId=" + encodeURIComponent(deploymentClient.input.value.trim());
    const currentSelection = (target, version) => target === deploymentClient.input.value.trim() && version === selectionVersion;
    const updateLinks = () => {
        for (const [id, page] of [["providerIncidentsLink", "api-errors.html"], ["providerBillingLink", "billing-summary.html"]]) {
            const link = document.querySelector("#" + id);
            link.hidden = !canReadCosts;
            link.href = page + "?" + clientQuery();
        }
    };
    updateLinks();
    deploymentClient.input.addEventListener("input", () => {
        selectionVersion += 1;
        currentPolicy = null;
        currentConfigured = null;
        loadedClient = null;
        pendingChange = null;
        settings.disabled = true;
        feedback.textContent = "";
        loadState.textContent = "Consulta el despliegue seleccionado antes de modificarlo.";
        servicesView.clear();
        costsView?.clear();
        document.querySelector("#providerAuditRows").replaceChildren();
        document.querySelector("#providerAuditPage").textContent = "Consulta el historial del comercio seleccionado.";
        previousButton.disabled = true;
        nextButton.disabled = true;
        updateLinks();
    });
    const primaryClass = new Inputs({
        id: "primaryProvider",
        labelTextContent: "Proveedor principal",
        options: [{
            value: "stp",
            text: formatProviderText("stp")
        }, {
            value: "verificamex",
            text: formatProviderText("verificamex")
        }]
    });
    primaryClass.render(document.querySelector("#providerPriorityInputs"));
    const stpTimeout = new Inputs({
        id: "stpTimeout",
        type: "number",
        labelTextContent: "Espera de comunicación (segundos)"
    });
    const stpInterval = new Inputs({
        id: "stpInterval",
        type: "number",
        labelTextContent: "Intervalo mínimo entre consultas (segundos)"
    });
    const stpWindow = new Inputs({
        id: "stpWindow",
        type: "number",
        labelTextContent: "Ventana de seguimiento activo (minutos)"
    });
    stpTimeout.render(document.querySelector("#stpProviderInputs"));
    stpInterval.render(document.querySelector("#stpProviderInputs"));
    stpWindow.render(document.querySelector("#stpProviderInputs"));
    const verTimeout = new Inputs({
        id: "verificamexTimeout",
        type: "number",
        labelTextContent: "Espera de comunicación (segundos)"
    });
    const verInterval = new Inputs({
        id: "verificamexInterval",
        type: "number",
        labelTextContent: "Intervalo mínimo entre consultas (segundos)"
    });
    const verWindow = new Inputs({
        id: "verificamexWindow",
        type: "number",
        labelTextContent: "Ventana de seguimiento activo (minutos)"
    });
    verTimeout.render(document.querySelector("#verificamexProviderInputs"));
    verInterval.render(document.querySelector("#verificamexProviderInputs"));
    verWindow.render(document.querySelector("#verificamexProviderInputs"));
    const reasonClass = new Inputs({
        id: "providerChangeReason",
        labelTextContent: "Motivo del cambio",
        placeholder: "Describe el motivo con al menos 10 caracteres"
    });
    reasonClass.render(document.querySelector("#providerReasonInput"));
    reasonClass.input.maxLength = 500;
    for (const item of [stpTimeout, verTimeout]) {
        item.input.min = 1;
        item.input.max = 45;
        item.input.step = 1;
    }
    stpInterval.input.min = 37;
    verInterval.input.min = 5;
    for (const item of [stpInterval, verInterval]) {
        item.input.max = 3600;
        item.input.step = 1;
    }
    for (const item of [stpWindow, verWindow]) {
        item.input.min = 1;
        item.input.max = 41760;
        item.input.step = 1;
    }
    for (const label of ["Versión", "Usuario / rol", "Fecha y hora", "Motivo", "Cambios y referencia"]) new Headers(label).render(document.querySelector("#providerAuditHeaders"));

    const providerEligible = id => currentConfigured?.[id] === true &&
        (id !== "stp" || currentConfigured.stpEnvironmentEnabled === true && currentConfigured.stpEnvironmentSupported !== false);

    /** Refleja la política guardada sin hacer apto un conector incompleto o incompatible con el entorno. */
    const renderOrder = () => {
        const active = [stpEnabled.checked ? "stp" : null, verificamexEnabled.checked ? "verificamex" : null].filter(Boolean);
        for (const option of primaryClass.input.querySelectorAll("option")) option.disabled = !active.includes(option.value) || !providerEligible(option.value);
        if (!active.includes(primaryClass.input.value) && active.length) primaryClass.input.value = active.find(providerEligible) || active[0];
        if (active.length < 2) fallback.checked = false;
        for (const [id, checkbox] of [["stp", stpEnabled], ["verificamex", verificamexEnabled]]) {
            checkbox.disabled = !canEdit || saving || (!checkbox.checked && !providerEligible(id));
        }
        const allEligible = active.every(providerEligible);
        fallback.disabled = !canEdit || active.length < 2 || saving || !allEligible;
        const primary = primaryClass.input.value;
        const primaryName = formatProviderText(primary, "Sin conector");
        const second = active.find(provider => provider !== primary);
        document.querySelector("#providerOrderSummary").textContent = !allEligible
            ? "La política contiene un conector no apto en este despliegue; habilita una alternativa configurada y desactiva el conector incompatible antes de guardar."
            : fallback.checked && second
                ? `${primaryName} → ${formatProviderText(second)} · respaldo seguro habilitado`
                : `${primaryName} · sin respaldo`;
    };

    /** Carga valores recibidos; no interpreta activo como credenciales comprobadas. */
    const renderPolicy = data => {
        const policy = data.policy;
        currentPolicy = policy;
        currentConfigured = data.configured;
        stpEnabled.checked = policy.providers.stp.enabled;
        verificamexEnabled.checked = policy.providers.verificamex.enabled;
        primaryClass.input.value = policy.primaryProvider;
        fallback.checked = policy.fallbackEnabled;
        stpTimeout.input.value = policy.providers.stp.timeoutSeconds;
        stpInterval.input.value = policy.providers.stp.intervalSeconds;
        stpWindow.input.value = policy.providers.stp.observationMinutes;
        verTimeout.input.value = policy.providers.verificamex.timeoutSeconds;
        verInterval.input.value = policy.providers.verificamex.intervalSeconds;
        verWindow.input.value = policy.providers.verificamex.observationMinutes;
        document.querySelector("#stpConfiguration").textContent = data.configured.stpEnvironmentSupported === false ? "No disponible en este entorno: el conector STP no tiene integración de producción habilitada. No puede seleccionarse para nuevas verificaciones." : !data.configured.stpEnvironmentEnabled ? "El conector está deshabilitado en el entorno del servicio." : data.configured.stp ? "La configuración está presente y se comprueba al operar." : "Faltan datos de configuración en el entorno.";
        document.querySelector("#verificamexConfiguration").textContent = data.configured.verificamex ? "La credencial está configurada en el entorno." : "Falta la credencial del conector en el entorno del servicio.";
        const stamp = policy.changedAt ? monterreyDates.format(policy.changedAt) : null;
        loadState.textContent = `Versión ${policy.version}${stamp ? ` · ${policy.updatedBy.username} (${policy.updatedBy.role}) · ${stamp} · Monterrey` : " · configuración inicial"}${canEdit ? "" : " · solo lectura"}`;
        settings.disabled = !canEdit;
        saveButton.hidden = !canEdit;
        renderOrder();
    };

    /** Cada catálogo corresponde a la selección vigente; descarta respuestas tardías de otro comercio. */
    const loadServices = async () => {
        const target = deploymentClient.input.value.trim();
        const version = selectionVersion;
        if (!target) {
            servicesView.clear("Selecciona el comercio para consultar su catálogo.");
            return;
        }
        servicesView.clear("Consultando servicios del despliegue…");
        try {
            const response = await fetch(API_URL + "/api/provider-services?" + clientQuery(), {
                headers: { Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}` },
                signal: AbortSignal.timeout(20000)
            });
            const data = await response.json();
            if (!response.ok || data.success !== true) {
                const error = new Error(data.message || "No fue posible consultar servicios.");
                error.status = response.status;
                throw error;
            }
            if (currentSelection(target, version)) servicesView.update(data.data);
        } catch (error) {
            if (currentSelection(target, version)) {
                servicesView.clear(error.message || "No fue posible consultar el catálogo.");
                if (error.status === 401) showError(error);
            }
        }
    };

    /** Consulta configuración vigente y conserva el formulario bloqueado si el servidor falla. */
    const loadPolicy = async () => {
        const target = deploymentClient.input.value.trim();
        const version = selectionVersion;
        loadedClient = null;
        currentPolicy = null;
        currentConfigured = null;
        settings.disabled = true;
        if (!target) {
            loadState.textContent = "Selecciona un comercio para consultar su configuración de proveedores.";
            return;
        }
        try {
            const response = await fetch(API_URL + "/api/validation-providers?" + clientQuery(), {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`
                },
                signal: AbortSignal.timeout(20000)
            });
            const data = await response.json();
            if (!response.ok || data.success !== true) {
                const error = new Error(formatProviderText(data.message, "No fue posible consultar los conectores."));
                error.status = response.status;
                throw error;
            }
            if (!currentSelection(target, version)) return;
            loadedClient = target;
            renderPolicy(data.data);
        } catch (error) {
            if (!currentSelection(target, version)) return;
            loadState.textContent = "No se cargó la configuración. No es seguro guardar sobre datos desconocidos.";
            showError(error);
        }
    };

    /** Inserta texto, no HTML del servidor; el historial no ofrece edición ni borrado. */
    const renderChanges = data => {
        const container = document.querySelector("#providerAuditRows");
        container.replaceChildren();
        for (const entry of data.rows) {
            const row = document.createElement("tr");
            const values = [`${entry.previousVersion} → ${entry.version}`, `${entry.operatorName} · ${entry.operatorRole}\nID: ${entry.operatorId}`, `${monterreyDates.format(entry.date)} ${entry.time}\n${entry.timeZone}`, entry.reason];
            for (const value of values) {
                const cell = document.createElement("td");
                cell.textContent = value;
                cell.style.whiteSpace = "pre-line";
                row.appendChild(cell);
            }
            const cell = document.createElement("td");
            const details = document.createElement("details");
            const summary = document.createElement("summary");
            summary.textContent = `Ver ${entry.changes.length} cambios`;
            const pre = document.createElement("pre");
            pre.textContent = formatProviderText(JSON.stringify({
                cambios: entry.changes,
                antes: entry.before,
                despues: entry.after,
                changeId: entry.changeId,
                fechaUTC: entry.changedAt,
                requestId: entry.requestId,
                enterpriseRequestId: entry.enterpriseRequestId,
                ip: entry.ip,
                navegador: entry.userAgent
            }, null, 2));
            details.append(summary, pre);
            cell.appendChild(details);
            row.appendChild(cell);
            container.appendChild(row);
        }
        if (!data.rows.length) {
            const row = document.createElement("tr");
            const cell = document.createElement("td");
            cell.colSpan = 5;
            cell.textContent = "Todavía no hay cambios guardados.";
            row.appendChild(cell);
            container.appendChild(row);
        }
        historyPage = data.page;
        previousButton.disabled = data.page <= 1;
        nextButton.disabled = data.page * data.pageSize >= data.total;
        document.querySelector("#providerAuditPage").textContent = `Página ${data.page} · ${data.total} cambios`;
    };

    /** Consulta una página de auditoría sin modificar la configuración. */
    const loadChanges = async (page = 1) => {
        const target = deploymentClient.input.value.trim();
        const version = selectionVersion;
        previousButton.disabled = true;
        nextButton.disabled = true;
        if (!target) {
            document.querySelector("#providerAuditRows").replaceChildren();
            document.querySelector("#providerAuditPage").textContent = "Selecciona un comercio para consultar su historial.";
            return;
        }
        try {
            const response = await fetch(API_URL + "/api/validation-providers/history?page=" + page + "&" + clientQuery(), {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`
                },
                signal: AbortSignal.timeout(20000)
            });
            const data = await response.json();
            if (!response.ok || data.success !== true) {
                const error = new Error(formatProviderText(data.message, "No fue posible consultar el historial."));
                error.status = response.status;
                throw error;
            }
            if (currentSelection(target, version)) renderChanges(data.data);
        } catch (error) {
            if (currentSelection(target, version)) showError(error);
        }
    };

    /** Recoge exclusivamente los campos administrativos permitidos. El servidor obtiene el operador del JWT. */
    const readSettings = () => ({
        expectedVersion: currentPolicy?.version,
        reason: reasonClass.input.value.trim(),
        primaryProvider: primaryClass.input.value,
        fallbackEnabled: fallback.checked,
        providers: {
            stp: {
                enabled: stpEnabled.checked,
                timeoutSeconds: Number(stpTimeout.input.value),
                intervalSeconds: Number(stpInterval.input.value),
                observationMinutes: Number(stpWindow.input.value)
            },
            verificamex: {
                enabled: verificamexEnabled.checked,
                timeoutSeconds: Number(verTimeout.input.value),
                intervalSeconds: Number(verInterval.input.value),
                observationMinutes: Number(verWindow.input.value)
            }
        }
    });

    /** Validación visible en la pantalla; el backend repite las reglas para impedir peticiones manipuladas. */
    const validateSettings = values => {
        const errors = [];
        if (!currentPolicy) errors.push("Primero carga una configuración válida.");
        if (!values.providers.stp.enabled && !values.providers.verificamex.enabled) errors.push("Debe quedar al menos un proveedor activo.");
        if (!values.providers[values.primaryProvider]?.enabled) errors.push("El proveedor principal debe estar activo.");
        if (Object.keys(values.providers).some(id => values.providers[id].enabled && !providerEligible(id))) errors.push("No se puede activar un conector sin configuración suficiente o incompatible con este entorno.");
        if (values.fallbackEnabled && (!values.providers.stp.enabled || !values.providers.verificamex.enabled)) errors.push("Se requieren dos proveedores activos para el respaldo.");
        for (const provider of ["stp", "verificamex"]) {
            const item = values.providers[provider];
            if (!Number.isInteger(item.timeoutSeconds) || item.timeoutSeconds < 1 || item.timeoutSeconds > 45) errors.push(`La espera de ${provider} debe estar entre 1 y 45 segundos.`);
            const minimum = provider === "stp" ? 37 : 5;
            if (!Number.isInteger(item.intervalSeconds) || item.intervalSeconds < minimum || item.intervalSeconds > 3600) errors.push(`El intervalo de ${provider} debe estar entre ${minimum} y 3600 segundos.`);
            if (!Number.isInteger(item.observationMinutes) || item.observationMinutes < 1 || item.observationMinutes > 41760) errors.push(`La ventana de ${provider} debe estar entre 1 y 41760 minutos.`);
            if (item.intervalSeconds > item.observationMinutes * 60) errors.push(`El intervalo de ${provider} supera su ventana.`);
        }
        if (values.reason.length < 10 || values.reason.length > 500) errors.push("Escribe un motivo de 10 a 500 caracteres.");
        return errors;
    };
    for (const checkbox of [stpEnabled, verificamexEnabled]) checkbox.addEventListener("change", () => {
        if (!stpEnabled.checked && !verificamexEnabled.checked) {
            checkbox.checked = true;
            feedback.textContent = "No puedes desactivar el último proveedor activo.";
        } else feedback.textContent = "Cambio preparado. Revisa la prioridad y guarda para aplicarlo.";
        renderOrder();
    });
    primaryClass.input.addEventListener("change", renderOrder);
    fallback.addEventListener("change", renderOrder);
    const loadAll = async () => {
        const target = deploymentClient.input.value.trim();
        selectionVersion += 1;
        if (costsView && !target) costsView.clear();
        await Promise.all([loadPolicy(), loadChanges(1), loadServices(), costsView && target ? costsView.load(target) : Promise.resolve()]);
    };
    reloadButton.addEventListener("click", async () => {
        if (saving) return;
        pendingChange = null;
        await loadAll();
    });
    previousButton.addEventListener("click", () => loadChanges(Math.max(1, historyPage - 1)));
    nextButton.addEventListener("click", () => loadChanges(historyPage + 1));
    form.addEventListener("submit", async event => {
        event.preventDefault();
        if (!canEdit || saving || !loadedClient || loadedClient !== deploymentClient.input.value.trim()) return;
        const values = readSettings();
        const errors = validateSettings(values);
        if (errors.length) {
            feedback.textContent = errors[0];
            return;
        }
        // Un reintento tras timeout conserva la misma referencia y no genera otra revisión.
        const fingerprint = JSON.stringify(values);
        if (!pendingChange || pendingChange.fingerprint !== fingerprint) pendingChange = {
            fingerprint,
            changeId: crypto.randomUUID()
        };
        saving = true;
        deploymentClient.input.disabled = true;
        settings.disabled = true;
        reloadButton.disabled = true;
        form.setAttribute("aria-busy", "true");
        try {
            const response = await fetch(API_URL + "/api/validation-providers?" + clientQuery(), {
                method: "PUT",
                headers: {
                    Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    ...values,
                    clientId: loadedClient,
                    changeId: pendingChange.changeId
                }),
                signal: AbortSignal.timeout(20000)
            });
            const data = await response.json();
            if (!response.ok || data.success !== true) {
                const error = new Error(formatProviderText(data.message, "No se pudo confirmar el cambio."));
                error.status = response.status;
                feedback.textContent = error.message;
                if (response.status === 409) {
                    pendingChange = null;
                    settings.disabled = true;
                    currentPolicy = null;
                }
                throw error;
            }
            feedback.textContent = formatProviderText(data.message, "Cambio confirmado.") + ` Versión ${data.data.version}.`;
            pendingChange = null;
            reasonClass.input.value = "";
            await loadAll();
        } catch (error) {
            if (pendingChange) feedback.textContent = `No se confirmó el guardado. Referencia ${pendingChange.changeId}. Consulta el historial o reintenta sin cambiar los datos.`;
            showError(error);
        } finally {
            saving = false;
            deploymentClient.input.disabled = false;
            reloadButton.disabled = false;
            settings.disabled = !canEdit || !currentPolicy;
            form.removeAttribute("aria-busy");
            renderOrder();
        }
    });
    await loadAll();
};
startPage("validation-providers", renderPage);
