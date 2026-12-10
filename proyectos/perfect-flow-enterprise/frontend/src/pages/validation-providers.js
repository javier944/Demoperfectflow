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
import IndependentIdentityServicesView from "../application/IndependentIdentityServicesView.js";
import MerchantSessionsView from "../application/MerchantSessionsView.js";

const monterreyDates = new MexicoDateFormatter("America/Monterrey");

const identityProviderLabel = id => {
    if (id === "aws") return "Amazon AWS";
    if (id === "verificamex") return "Verificamex";
    if (id === "apimarket") return "API Market";
    return "Sin proveedor";
};

const identityServices = [
    { id: "ine_ocr_front", label: "OCR frontal del INE", official: false },
    { id: "ine_ocr_back", label: "OCR reverso del INE", official: false },
    { id: "face_comparison", label: "Comparación facial", official: false },
    { id: "face_liveness", label: "Prueba de vida", official: false },
    { id: "ine_nominal", label: "Validación oficial INE (Lista Nominal)", official: true },
    { id: "curp_renapo", label: "Validación oficial CURP (RENAPO)", official: true }
];

/** Prepara el borrador para uno de los dos flujos que realmente ejecuta el backend. */
const assignmentsForMode = (primary, complement) => Object.fromEntries(identityServices.map(service => [
    service.id,
    service.official ? (primary === "verificamex" || complement === "verificamex" ? "verificamex" : "none") : primary
]));

/** Previsualiza cobertura del borrador; no sustituye el estado del proveedor ni el expediente. */
const computeIdentityCoverage = ({ awsEnabled, verEnabled, primary, serviceAssignments, fallbackEnabled, eligible }) => {
    const critical = [];
    const advisory = [];
    const evidence = [];
    const covered = [];
    const active = [awsEnabled ? "aws" : null, verEnabled ? "verificamex" : null].filter(Boolean);
    const primaryEligible = active.includes(primary) && eligible(primary);
    if (!primaryEligible) critical.push("Proveedor principal no disponible para nuevas validaciones");
    const rows = identityServices.map(service => {
        const selected = serviceAssignments[service.id];
        const required = service.official ? "verificamex" : primary;
        let consequence = "";
        if (!["aws", "verificamex"].includes(selected)) {
            consequence = "Sin proveedor. No se ejecutaría este control requerido.";
        } else if (service.official && selected !== "verificamex") {
            consequence = "Amazon AWS no realiza esta comprobación oficial. Requiere Verificamex.";
        } else if (selected !== required) {
            consequence = primary === "verificamex"
                ? "Verificamex integral es indivisible. Este control debe usar el paquete Verificamex."
                : "El modo híbrido ejecuta OCR, comparación y prueba de vida con AWS; no admite dividir estas etapas actualmente.";
        } else if (!active.includes(selected)) {
            consequence = identityProviderLabel(selected) + " está desactivado. Habilítalo o selecciona un flujo compatible.";
        } else if (!eligible(selected)) {
            consequence = identityProviderLabel(selected) + " no está apto para nuevas validaciones en este despliegue.";
        }
        if (consequence) critical.push(service.label + ": " + consequence);
        return {
            ...service,
            provider: selected,
            role: selected === "none" || !selected ? "Sin asignación" : selected !== required ? "No compatible" : service.official && primary === "aws" && selected === "verificamex"
                ? "Complemento oficial" : selected === primary ? "Principal" : "No compatible",
            available: !consequence,
            consequence: consequence || "Previsto en el flujo; configuración local, no prueba de conectividad."
        };
    });
    const count = rows.filter(row => row.available).length;
    if (count) covered.push(count + " de 6 controles requeridos previstos con configuración local.");
    const hasOfficial = rows.filter(row => row.official).every(row => row.available);
    if (primary === "aws") evidence.push("Video completo de prueba de vida: AWS no lo entrega; solo imágenes de referencia y auditoría.");
    const bothReady = active.length === 2 && active.every(eligible);
    if (fallbackEnabled && primary === "verificamex") {
        critical.push("AWS no sustituye a Verificamex como respaldo integral: no aporta comprobaciones oficiales INE/CURP.");
    } else if (fallbackEnabled && !bothReady) {
        critical.push("El respaldo integral requiere ambos conectores activos y aptos.");
    } else if (fallbackEnabled && bothReady && primary === "aws") {
        covered.push("Respaldo integral hacia Verificamex ante falla de comunicación confirmada sin envío.");
    } else {
        advisory.push("Respaldo automático no disponible o no habilitado (opcional).");
    }
    return {
        mode: primary === "aws" ? (hasOfficial ? "aws_verificamex_hybrid" : "aws_only") : "verificamex_v3",
        rows, critical, evidence, advisory, covered
    };
};

/** Pantalla con consultas, validaciones y renderizado explícitos para identidad PLD y verificación bancaria. */
export const renderPage = async ({
    session,
    showError
}) => {
    document.querySelector("#topbarTitle").textContent = "Proveedores";
    const canEdit = session.currentUser.role === "admin";
    const canReadFinanceLinks = ["admin", "auditor"].includes(session.currentUser.role);
    document.querySelector("#identitySavePanel").hidden = !canEdit;
    document.querySelector("#bankSavePanel").hidden = !canEdit;
    document.querySelector("#providerBillingNote").hidden = !canReadFinanceLinks;

    // Controles de cabecera y despliegue
    const reloadButton = document.querySelector("#reloadProviders");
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
    const independentView = new IndependentIdentityServicesView({ canEdit, currentClient: () => deploymentClient.input.value.trim(), onSaved: () => loadServices() });
    independentView.render(document.querySelector("#providerIndependentPanel"));
    const sessionsPanel = document.querySelector("#providerSessionsPanel");
    const sessionsView = sessionsPanel ? new MerchantSessionsView({ canEdit, currentClient: () => deploymentClient.input.value.trim(), onSaved: () => loadServices() }) : null;
    if (sessionsView) {
        sessionsView.render(sessionsPanel);
        deploymentClient.input.addEventListener("input", () => sessionsView.onClientInputChanged());
        deploymentClient.input.addEventListener("change", () => sessionsView.onClientInputChanged());
    }

    // Pestañas y enlaces directos: los formularios permanecen montados para conservar borradores.
    const tabs = [...document.querySelectorAll(".providers__section-nav [role=tab]")];
    const tabForHash = hash => {
        if (hash === "#identityAuditTitle" || hash === "#providerAuditPanel") return tabs.find(tab => tab.id === "providerAuditTab");
        return tabs.find(tab => tab.getAttribute("href") === hash || "#" + tab.getAttribute("aria-controls") === hash) || tabs[0];
    };
    const selectTab = (active, updateHash = false) => {
        for (const tab of tabs) {
            const selected = tab === active;
            tab.setAttribute("aria-selected", String(selected));
            tab.setAttribute("tabindex", selected ? "0" : "-1");
            document.querySelector("#" + tab.getAttribute("aria-controls")).hidden = !selected;
        }
        if (active?.id === "providerSessionsTab" && sessionsView) {
            const target = deploymentClient.input.value.trim();
            if (target) void sessionsView.load(target);
        }
        if (updateHash) {
            const url = new URL(window.location.href);
            const hash = active.getAttribute("href");
            if (url.hash !== hash) {
                url.hash = hash;
                if (window.history.pushState) window.history.pushState(null, "", url.href);
                else window.history.replaceState(null, "", url.href);
            }
        }
    };
    for (const [index, tab] of tabs.entries()) {
        tab.addEventListener("click", event => { event.preventDefault(); selectTab(tab, true); });
        tab.addEventListener("keydown", event => {
            let next = index;
            if (event.key === "ArrowLeft") next = (index + tabs.length - 1) % tabs.length;
            else if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
            else if (event.key === "Home") next = 0;
            else if (event.key === "End") next = tabs.length - 1;
            else if (event.key !== " " && event.key !== "Enter") return;
            event.preventDefault();
            selectTab(tabs[next], true);
            tabs[next].focus();
        });
    }
    const restoreTab = () => selectTab(tabForHash(new URL(window.location.href).hash));
    restoreTab();
    window.addEventListener("popstate", restoreTab);
    window.addEventListener("hashchange", restoreTab);

    const selectionState = document.querySelector("#providerSelectionState");

    // Controles de Identidad PLD (3 columnas)
    const identityForm = document.querySelector("#identityProvidersForm");
    const identitySettings = document.querySelector("#identityProviderSettings");
    const identityLoadState = document.querySelector("#identityLoadState");
    const identityTab = document.querySelector("#providerIdentityTab");
    const identityPldNotice = document.querySelector("#identityPldNotice");
    const identityPldNoticeText = document.querySelector("#identityPldNoticeText");
    const identityFeedback = document.querySelector("#identityProviderFeedback");
    const awsIdentityEnabled = document.querySelector("#awsIdentityEnabled");
    const verIdentityEnabled = document.querySelector("#verificamexIdentityEnabled");
    const identityFallback = document.querySelector("#identityFallback");
    const saveIdentityButton = document.querySelector("#saveIdentityProviders");
    const prevIdentityChangesButton = document.querySelector("#previousIdentityChanges");
    const nextIdentityChangesButton = document.querySelector("#nextIdentityChanges");

    const identityPrimaryClass = new Inputs({
        id: "identityPrimaryProvider",
        labelTextContent: "Proveedor principal de identidad",
        options: [
            { value: "aws", text: "Amazon AWS" },
            { value: "verificamex", text: "Verificamex" }
        ]
    });
    identityPrimaryClass.render(document.querySelector("#identityPriorityInputs"));

    // Matriz de asignaciones: cada selector modifica solamente el borrador del comercio.
    const matrixRows = new Map();
    for (const service of identityServices) {
        const row = document.createElement("tr");
        const label = document.createElement("th");
        label.scope = "row";
        label.textContent = service.label;
        const provider = document.createElement("td");
        provider.dataset.label = "Proveedor asignado";
        const select = document.createElement("select");
        select.id = "identityAssignment_" + service.id;
        select.name = service.id;
        select.className = "filter__input";
        select.setAttribute("aria-label", "Proveedor de " + service.label);
        for (const [value, text] of [["", "Sin datos"], ["aws", "Amazon AWS"], ["verificamex", "Verificamex"], ["none", "Deshabilitado"]]) {
            const option = document.createElement("option");
            option.value = value;
            option.textContent = text;
            option.disabled = value === "";
            select.appendChild(option);
        }
        provider.appendChild(select);
        const role = document.createElement("td");
        role.dataset.label = "Función";
        const status = document.createElement("td");
        status.dataset.label = "Disponibilidad y consecuencia";
        const badge = document.createElement("span");
        const note = document.createElement("p");
        note.className = "providers__note providers__assignment-note";
        status.append(badge, note);
        row.append(label, provider, role, status);
        document.querySelector("#identityAssignmentRows").appendChild(row);
        matrixRows.set(service.id, { select, role, badge, note });
    }
    const readAssignments = () => Object.fromEntries([...matrixRows].map(([id, row]) => [id, row.select.value || "none"]));
    const setAssignments = values => {
        for (const [id, row] of matrixRows) {
            row.select.value = ["aws", "verificamex", "none"].includes(values?.[id]) ? values[id] : "";
        }
    };

    const awsIdentityTimeout = new Inputs({
        id: "awsIdentityTimeout",
        type: "number",
        labelTextContent: "Espera de comunicación (segundos)"
    });
    awsIdentityTimeout.render(document.querySelector("#awsIdentityInputs"));

    const verIdentityTimeout = new Inputs({
        id: "verificamexIdentityTimeout",
        type: "number",
        labelTextContent: "Espera de comunicación (segundos)"
    });
    verIdentityTimeout.render(document.querySelector("#verificamexIdentityInputs"));

    for (const item of [awsIdentityTimeout, verIdentityTimeout]) {
        item.input.min = 1;
        item.input.max = 45;
        item.input.step = 1;
    }

    const identityReasonClass = new Inputs({
        id: "identityChangeReason",
        labelTextContent: "Motivo del cambio de identidad",
        placeholder: "Describe el motivo con al menos 10 caracteres"
    });
    identityReasonClass.render(document.querySelector("#identityReasonInput"));
    identityReasonClass.input.maxLength = 500;

    const auditLabels = ["Versión", "Usuario / rol", "Fecha y hora", "Motivo", "Cambios y referencia"];
    for (const label of auditLabels) {
        new Headers(label).render(document.querySelector("#identityAuditHeaders"));
    }

    // Controles de Configuración bancaria (3 columnas)
    const form = document.querySelector("#providersForm");
    const settings = document.querySelector("#providerSettings");
    const feedback = document.querySelector("#providerFeedback");
    const loadState = document.querySelector("#providerLoadState");
    const fallback = document.querySelector("#providerFallback");
    const stpEnabled = document.querySelector("#stpEnabled");
    const verificamexEnabled = document.querySelector("#verificamexEnabled");
    const saveButton = document.querySelector("#saveProviders");
    const previousButton = document.querySelector("#previousProviderChanges");
    const nextButton = document.querySelector("#nextProviderChanges");

    const primaryClass = new Inputs({
        id: "primaryProvider",
        labelTextContent: "Proveedor principal",
        options: [{
            value: "stp",
            text: "STP"
        }, {
            value: "verificamex",
            text: "Verificamex"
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
    for (const label of auditLabels) {
        new Headers(label).render(document.querySelector("#providerAuditHeaders"));
    }

    // Estado de ejecución aislado por comercio seleccionado
    let currentPolicy = null;
    let currentConfigured = null;
    let historyPage = 1;
    let pendingChange = null;
    let saving = false;

    let currentIdentityPolicy = null;
    let currentIdentityConfigured = null;
    let currentPldEnabled = null;
    let identityHistoryPage = 1;
    let pendingIdentityChange = null;
    let savingIdentity = false;

    let loadedClient = null;
    let loadedIdentityClient = null;
    let selectionVersion = 0;
    let loadingClient = false;

    const clientQuery = () => "clientId=" + encodeURIComponent(deploymentClient.input.value.trim());
    const currentSelection = (target, version) => target === deploymentClient.input.value.trim() && version === selectionVersion;

    const updateLinks = () => {
        for (const [id, page] of [["providerIncidentsLink", "api-errors.html"], ["providerBillingLink", "billing-summary.html"]]) {
            const link = document.querySelector("#" + id);
            link.hidden = !canReadFinanceLinks;
            link.href = page + "?" + clientQuery();
        }
    };
    updateLinks();

    const clearIdentityCoverage = (message = "Selecciona un comercio para evaluar la cobertura de identidad.") => {
        const box = document.querySelector("#identityCoverageBox");
        box.classList.remove("providers__coverage--warn", "providers__coverage--ok", "providers__coverage--notice");
        document.querySelector("#identityCoverageTitle").textContent = "Cobertura de servicios";
        const list = document.querySelector("#identityCoverageList");
        list.replaceChildren();
        const item = document.createElement("li");
        item.textContent = message;
        list.appendChild(item);
        document.querySelector("#identityBillingHint").textContent = "";
        document.querySelector("#identityOrderSummary").textContent = "";
    };
    clearIdentityCoverage();

    const clearBankFields = () => {
        stpEnabled.checked = false;
        verificamexEnabled.checked = false;
        fallback.checked = false;
        primaryClass.input.value = "";
        for (const control of [stpTimeout, stpInterval, stpWindow, verTimeout, verInterval, verWindow]) control.input.value = "";
        document.querySelector("#stpConfiguration").textContent = "Sin datos del despliegue.";
        document.querySelector("#verificamexConfiguration").textContent = "Sin datos del despliegue.";
        document.querySelector("#providerOrderSummary").textContent = "";
        for (const checkbox of [stpEnabled, verificamexEnabled]) document.querySelector("#" + checkbox.id + "Label").textContent = "Sin datos";
    };
    const setIdentityPldState = (value, confirmed = false) => {
        currentPldEnabled = typeof value === "boolean" ? value : null;
        const disabled = currentPldEnabled === false;
        identityTab.textContent = disabled ? "Identidad PLD · desactivado" : "Identidad PLD";
        identityTab.dataset.pldDisabled = String(disabled);
        identityPldNotice.hidden = !disabled && !(confirmed && currentPldEnabled === null);
        identityPldNoticeText.textContent = disabled
            ? "PLD está desactivado para esta empresa. La configuración anterior se conserva en solo lectura; los servicios independientes y la configuración bancaria no se modifican."
            : "No se pudo confirmar el estado PLD de esta empresa. Recarga el comercio antes de modificar la configuración.";
        if (currentPldEnabled !== true) identitySettings.disabled = true;
    };
    const canEditIdentitySettings = () => canEdit && currentPldEnabled === true && Boolean(currentIdentityPolicy) &&
        loadedIdentityClient === deploymentClient.input.value.trim() && !savingIdentity && !saving;

    const clearIdentityFields = () => {
        setIdentityPldState(null);
        awsIdentityEnabled.checked = false;
        verIdentityEnabled.checked = false;
        identityFallback.checked = false;
        identityPrimaryClass.input.value = "";
        setAssignments({});
        for (const row of matrixRows.values()) {
            row.select.disabled = true;
            row.role.textContent = "Sin datos";
            row.badge.className = "providers__status";
            row.badge.textContent = "Sin datos";
            row.note.textContent = "Consulta el comercio.";
        }
        awsIdentityTimeout.input.value = "";
        verIdentityTimeout.input.value = "";
        for (const checkbox of [awsIdentityEnabled, verIdentityEnabled]) document.querySelector("#" + checkbox.id + "Label").textContent = "Sin datos";
        document.querySelector("#awsIdentityConfiguration").textContent = "Sin datos del despliegue.";
        document.querySelector("#verificamexIdentityConfiguration").textContent = "Sin datos del despliegue.";
        clearIdentityCoverage();
    };
    clearBankFields();
    clearIdentityFields();

    deploymentClient.input.addEventListener("input", () => {
        independentView.clear();
        loadingClient = false;
        reloadButton.disabled = false;
        selectionState.textContent = "Consulta el comercio seleccionado para actualizar los datos.";
        clearBankFields();
        clearIdentityFields();
        reasonClass.input.value = "";
        identityReasonClass.input.value = "";
        selectionVersion += 1;
        currentPolicy = null;
        currentConfigured = null;
        loadedClient = null;
        pendingChange = null;
        settings.disabled = true;
        feedback.textContent = "";
        loadState.textContent = "Consulta el despliegue seleccionado antes de modificarlo.";

        currentIdentityPolicy = null;
        currentIdentityConfigured = null;
        loadedIdentityClient = null;
        pendingIdentityChange = null;
        identitySettings.disabled = true;
        identityFeedback.textContent = "";
        identityLoadState.textContent = "Consulta el despliegue seleccionado antes de modificar su política de identidad.";
        clearIdentityCoverage();

        servicesView.clear();
        document.querySelector("#providerAuditRows").replaceChildren();
        document.querySelector("#providerAuditPage").textContent = "Consulta el historial del comercio seleccionado.";
        previousButton.disabled = true;
        nextButton.disabled = true;

        document.querySelector("#identityAuditRows").replaceChildren();
        document.querySelector("#identityAuditPage").textContent = "Consulta el historial del comercio seleccionado.";
        prevIdentityChangesButton.disabled = true;
        nextIdentityChangesButton.disabled = true;
        updateLinks();
    });

    // --- Lógica de Identidad PLD ---
    const identityProviderEligible = id => {
        if (!currentIdentityConfigured) return false;
        if (id === "aws") return currentIdentityConfigured.aws === true && currentIdentityConfigured.awsCaptureReady === true && currentIdentityConfigured.awsLivenessRegionSupported === true;
        if (id === "verificamex") return currentIdentityConfigured.verificamex === true;
        return false;
    };

    const renderIdentityOrder = ({ resetAssignments = false } = {}) => {
        if (currentPldEnabled !== true) {
            identitySettings.disabled = true;
            saveIdentityButton.disabled = true;
            const disabled = currentPldEnabled === false;
            for (const checkbox of [awsIdentityEnabled, verIdentityEnabled]) {
                checkbox.disabled = true;
                document.querySelector("#" + checkbox.id + "Label").textContent = checkbox.checked
                    ? "Configuración conservada" : "No seleccionado";
            }
            identityFallback.disabled = true;
            for (const row of matrixRows.values()) {
                row.select.disabled = true;
                row.role.textContent = disabled ? "Configuración conservada" : "Sin confirmar";
                row.badge.className = "providers__status";
                row.badge.textContent = disabled ? "PLD desactivado" : "Sin confirmar";
                row.note.textContent = disabled ? "Este control PLD no está habilitado para la empresa." : "Recarga la empresa para confirmar el estado.";
            }
            clearIdentityCoverage(disabled ? "La política PLD de esta empresa está desactivada." : "Estado PLD no confirmado.");
            document.querySelector("#identityCoverageTitle").textContent = disabled ? "Identidad PLD desactivada" : "Estado PLD no confirmado";
            return;
        }
        const active = [awsIdentityEnabled.checked ? "aws" : null, verIdentityEnabled.checked ? "verificamex" : null].filter(Boolean);
        for (const option of identityPrimaryClass.input.querySelectorAll("option")) {
            option.disabled = !active.includes(option.value) || !identityProviderEligible(option.value);
        }
        if (!active.includes(identityPrimaryClass.input.value) && active.length) {
            identityPrimaryClass.input.value = active.find(identityProviderEligible) || active[0];
            resetAssignments = true;
        }
        const primary = identityPrimaryClass.input.value;
        if (resetAssignments) setAssignments(assignmentsForMode(primary, verIdentityEnabled.checked ? "verificamex" : "none"));

        if (active.length < 2) identityFallback.checked = false;
        for (const [id, checkbox] of [["aws", awsIdentityEnabled], ["verificamex", verIdentityEnabled]]) {
            checkbox.disabled = !canEdit || savingIdentity || (!checkbox.checked && !identityProviderEligible(id));
            document.querySelector("#" + checkbox.id + "Label").textContent = identityProviderEligible(id)
                ? "Habilitar nuevas validaciones"
                : checkbox.checked ? "Registrado en política · no apto" : "No habilitable";
        }
        const allEligible = active.every(identityProviderEligible);
        // Un respaldo histórico puede retirarse aunque el conector esté indisponible.
        identityFallback.disabled = !canEdit || savingIdentity || (!identityFallback.checked && (active.length < 2 || !allEligible));

        const coverage = computeIdentityCoverage({
            awsEnabled: awsIdentityEnabled.checked,
            verEnabled: verIdentityEnabled.checked,
            primary,
            serviceAssignments: readAssignments(),
            fallbackEnabled: identityFallback.checked,
            eligible: identityProviderEligible
        });

        for (const service of coverage.rows) {
            const row = matrixRows.get(service.id);
            row.select.disabled = !canEdit || savingIdentity || !currentIdentityPolicy;
            row.role.textContent = service.role;
            row.badge.className = "providers__status " + (service.available ? "providers__status--local" : "providers__status--warn");
            row.badge.textContent = service.available ? "Previsto" : "Sin cobertura";
            row.note.textContent = service.consequence;
        }

        saveIdentityButton.disabled = !canEdit || savingIdentity || !allEligible || !active.includes(primary) ||
            !identityProviderEligible(primary) || coverage.critical.length > 0;

        const second = active.find(p => p !== primary);
        const modeLabel = coverage.mode === "aws_verificamex_hybrid"
            ? "Modo híbrido: Amazon AWS + Verificamex oficial"
            : coverage.mode === "aws_only"
                ? (verIdentityEnabled.checked ? "Amazon AWS · complemento oficial incompleto" : "Solo un proveedor: Amazon AWS")
                : "Solo un proveedor: Verificamex integral";

        document.querySelector("#identityOrderSummary").textContent = !allEligible
            ? "Hay un conector no apto para nuevas validaciones. Selecciona una alternativa configurada y desactiva el conector pendiente antes de guardar."
            : identityFallback.checked && second
                ? (primary === "verificamex"
                    ? modeLabel + " · respaldo AWS no compatible como sustituto integral."
                    : modeLabel + " · respaldo integral hacia " + identityProviderLabel(second))
                : modeLabel + " · sin respaldo automático";

        const box = document.querySelector("#identityCoverageBox");
        box.classList.remove("providers__coverage--warn", "providers__coverage--ok", "providers__coverage--notice");
        const list = document.querySelector("#identityCoverageList");
        list.replaceChildren();
        list.classList.add("providers__coverage-list");
        const heading = document.querySelector("#identityCoverageTitle");
        if (coverage.critical.length || !allEligible) {
            box.classList.add("providers__coverage--warn");
            heading.textContent = "Cobertura incompleta";
        } else if (coverage.evidence.length || coverage.advisory.length) {
            box.classList.add("providers__coverage--notice");
            heading.textContent = coverage.evidence.length ? "Controles previstos · evidencia pendiente" : "Controles previstos · advertencias";
        } else {
            box.classList.add("providers__coverage--ok");
            heading.textContent = "Controles previstos cubiertos";
        }
        for (const [items, prefix, style] of [
            [coverage.critical, "Requerido sin cubrir: ", "providers__item--critical"],
            [coverage.evidence, "Evidencia no disponible: ", "providers__item--notice"],
            [coverage.advisory, "Aviso: ", "providers__item--notice"],
            [coverage.covered, "Previsto: ", "providers__item--covered"]
        ]) {
            for (const value of items) {
                const li = document.createElement("li");
                li.className = style;
                li.textContent = prefix + value;
                list.appendChild(li);
            }
        }
        const hint = document.querySelector("#identityBillingHint");
        if (!allEligible || coverage.critical.length) hint.textContent = "No se puede guardar: revisa los controles requeridos, conectores y respaldo integral.";
        else hint.textContent = "Evento si ejecuta el proveedor principal: " + (primary === "aws" ? "pld_identity_verification_aws" : "pld_identity_verification") + ". La facturación corresponde a la validación ejecutada, no al guardado de la política.";
    };

    const renderIdentityPolicy = data => {
        const policy = data.policy;
        currentIdentityPolicy = policy;
        currentIdentityConfigured = data.configured;
        setIdentityPldState(data.pldEnabled, true);
        awsIdentityEnabled.checked = policy.providers.aws.enabled;
        verIdentityEnabled.checked = policy.providers.verificamex.enabled;
        identityPrimaryClass.input.value = policy.primaryProvider;
        setAssignments(policy.serviceAssignments || assignmentsForMode(policy.primaryProvider, policy.officialComplement));
        identityFallback.checked = policy.fallbackEnabled;
        awsIdentityTimeout.input.value = policy.providers.aws.timeoutSeconds;
        verIdentityTimeout.input.value = policy.providers.verificamex.timeoutSeconds;

        const awsCfg = data.configured;
        let awsText = "Falta configurar AWS_REGION y AWS_REKOGNITION_LIVENESS_REGION en el entorno.";
        if (awsCfg.awsLivenessCaptureIntegrated !== true && awsCfg.awsCaptureReady !== true) {
            awsText = "No habilitable para nuevas validaciones. Captura oficial de Face Liveness pendiente de integración.";
        } else if (awsCfg.awsLivenessRegionSupported === false && awsCfg.awsLivenessRegion) {
            awsText = `Región de Face Liveness no compatible (${awsCfg.awsLivenessRegion}). Usa us-east-1 u otra región soportada para habilitar AWS.`;
        } else if (awsCfg.aws === true && awsCfg.awsCaptureReady === true) {
            awsText = `Configurado: Textract/CompareFaces en ${awsCfg.awsRegion || "región no informada"} y Face Liveness en ${awsCfg.awsLivenessRegion || "región no informada"}.`;
        }
        document.querySelector("#awsIdentityConfiguration").textContent = awsText;
        document.querySelector("#verificamexIdentityConfiguration").textContent = awsCfg.verificamex
            ? "Credencial de Verificamex configurada en el entorno."
            : "Falta la credencial de Verificamex en el entorno del servicio.";

        const stamp = policy.changedAt ? monterreyDates.format(policy.changedAt) : null;
        identityLoadState.textContent = `Versión ${policy.version}${stamp ? ` · ${policy.updatedBy.username} (${policy.updatedBy.role}) · ${stamp} · Monterrey` : " · configuración inicial"}${canEdit ? "" : " · solo lectura"}`;
        identitySettings.disabled = !canEditIdentitySettings();
        saveIdentityButton.hidden = !canEdit;
        renderIdentityOrder();
    };

    const loadIdentityPolicy = async () => {
        const target = deploymentClient.input.value.trim();
        const version = selectionVersion;
        loadedIdentityClient = null;
        currentIdentityPolicy = null;
        currentIdentityConfigured = null;
        identitySettings.disabled = true;
        clearIdentityFields();
        identityLoadState.textContent = "Consultando política de identidad PLD…";
        if (!target) {
            identityLoadState.textContent = "Selecciona un comercio para consultar su política de identidad PLD.";
            clearIdentityCoverage();
            return;
        }
        try {
            const response = await fetch(API_URL + "/api/identity-providers?" + clientQuery(), {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`
                },
                signal: AbortSignal.timeout(20000)
            });
            const data = await response.json();
            if (!response.ok || data.success !== true) {
                const error = new Error(data.message || "No fue posible consultar la política de identidad PLD.");
                error.status = response.status;
                throw error;
            }
            if (!currentSelection(target, version)) return;
            loadedIdentityClient = target;
            renderIdentityPolicy(data.data);
        } catch (error) {
            if (!currentSelection(target, version)) return;
            loadedIdentityClient = null;
            currentIdentityPolicy = null;
            currentIdentityConfigured = null;
            clearIdentityFields();
            setIdentityPldState(null, true);
            identitySettings.disabled = true;
            identityLoadState.textContent = "No se cargó la política de identidad PLD. No se pueden guardar cambios.";
            clearIdentityCoverage("No se pudo confirmar la cobertura del despliegue.");
            showError(error);
        }
    };

    const renderIdentityChanges = data => {
        const container = document.querySelector("#identityAuditRows");
        container.replaceChildren();
        for (const entry of data.rows || []) {
            const row = document.createElement("tr");
            const values = [
                `${entry.previousVersion} → ${entry.version}`,
                `${entry.operatorName} · ${entry.operatorRole}\nID: ${entry.operatorId}`,
                `${monterreyDates.format(entry.date)} ${entry.time}\n${entry.timeZone}`,
                entry.reason
            ];
            for (const value of values) {
                const cell = document.createElement("td");
                cell.textContent = value;
                cell.style.whiteSpace = "pre-line";
                row.appendChild(cell);
            }
            const cell = document.createElement("td");
            const details = document.createElement("details");
            const summary = document.createElement("summary");
            summary.textContent = `Ver ${(entry.changes || []).length} cambios`;
            const pre = document.createElement("pre");
            pre.textContent = JSON.stringify({
                cambios: entry.changes,
                antes: entry.before,
                despues: entry.after,
                changeId: entry.changeId,
                fechaUTC: entry.changedAt,
                requestId: entry.requestId,
                enterpriseRequestId: entry.enterpriseRequestId
            }, null, 2);
            details.append(summary, pre);
            cell.appendChild(details);
            row.appendChild(cell);
            [...row.children].forEach((item, index) => item.dataset.label = auditLabels[index]);
            container.appendChild(row);
        }
        if (!data.rows || !data.rows.length) {
            const row = document.createElement("tr");
            const cell = document.createElement("td");
            cell.colSpan = 5;
            cell.textContent = "Todavía no hay cambios guardados en identidad PLD.";
            row.appendChild(cell);
            [...row.children].forEach((item, index) => item.dataset.label = auditLabels[index]);
            container.appendChild(row);
        }
        identityHistoryPage = data.page || 1;
        prevIdentityChangesButton.disabled = identityHistoryPage <= 1;
        nextIdentityChangesButton.disabled = identityHistoryPage * (data.pageSize || 20) >= (data.total || 0);
        document.querySelector("#identityAuditPage").textContent = `Página ${identityHistoryPage} · ${data.total || 0} cambios`;
    };

    const loadIdentityChanges = async (page = 1) => {
        const target = deploymentClient.input.value.trim();
        const version = selectionVersion;
        prevIdentityChangesButton.disabled = true;
        nextIdentityChangesButton.disabled = true;
        document.querySelector("#identityAuditRows").replaceChildren();
        document.querySelector("#identityAuditPage").textContent = "Consultando historial…";
        if (!target) {
            document.querySelector("#identityAuditRows").replaceChildren();
            document.querySelector("#identityAuditPage").textContent = "Selecciona un comercio para consultar su historial.";
            return;
        }
        try {
            const response = await fetch(API_URL + "/api/identity-providers/history?page=" + page + "&" + clientQuery(), {
                method: "GET",
                headers: {
                    Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`
                },
                signal: AbortSignal.timeout(20000)
            });
            const data = await response.json();
            if (!response.ok || data.success !== true) {
                const error = new Error(data.message || "No fue posible consultar el historial de identidad.");
                error.status = response.status;
                throw error;
            }
            if (currentSelection(target, version)) renderIdentityChanges(data.data);
        } catch (error) {
            if (currentSelection(target, version)) {
                document.querySelector("#identityAuditPage").textContent = "No se pudo consultar el historial.";
                showError(error);
            }
        }
    };

    const readIdentitySettings = () => {
        const primaryProvider = identityPrimaryClass.input.value;
        const serviceAssignments = readAssignments();
        const officialComplement = primaryProvider === "verificamex" ||
            (serviceAssignments.ine_nominal === "verificamex" && serviceAssignments.curp_renapo === "verificamex")
            ? "verificamex" : "none";
        return {
            expectedVersion: currentIdentityPolicy?.version,
            reason: identityReasonClass.input.value.trim(),
            primaryProvider,
            officialComplement,
            serviceAssignments,
            fallbackEnabled: identityFallback.checked,
            providers: {
                aws: {
                    enabled: awsIdentityEnabled.checked,
                    timeoutSeconds: Number(awsIdentityTimeout.input.value)
                },
                verificamex: {
                    enabled: verIdentityEnabled.checked,
                    timeoutSeconds: Number(verIdentityTimeout.input.value)
                }
            }
        };
    };

    const validateIdentitySettings = values => {
        const errors = [];
        if (!currentIdentityPolicy) errors.push("Primero carga una política de identidad válida.");
        if (!values.providers.aws.enabled && !values.providers.verificamex.enabled) errors.push("Debe quedar al menos un proveedor de identidad activo.");
        if (!values.providers[values.primaryProvider]?.enabled) errors.push("El proveedor principal de identidad debe estar activo.");
        if (Object.keys(values.providers).some(id => values.providers[id].enabled && !identityProviderEligible(id))) {
            errors.push("No se puede activar un conector de identidad sin configuración suficiente o con región incompatible.");
        }
        if (values.fallbackEnabled && (!values.providers.aws.enabled || !values.providers.verificamex.enabled)) {
            errors.push("Se requieren dos proveedores de identidad activos para habilitar el respaldo.");
        }
        const coverage = computeIdentityCoverage({
            awsEnabled: values.providers.aws.enabled,
            verEnabled: values.providers.verificamex.enabled,
            primary: values.primaryProvider,
            serviceAssignments: values.serviceAssignments,
            fallbackEnabled: values.fallbackEnabled,
            eligible: identityProviderEligible
        });
        if (coverage.critical.length) errors.push(coverage.critical[0]);
        for (const provider of ["aws", "verificamex"]) {
            const item = values.providers[provider];
            if (!Number.isInteger(item.timeoutSeconds) || item.timeoutSeconds < 1 || item.timeoutSeconds > 45) {
                errors.push(`La espera de comunicación de ${identityProviderLabel(provider)} debe estar entre 1 y 45 segundos.`);
            }
        }
        if (values.reason.length < 10 || values.reason.length > 500) {
            errors.push("Escribe un motivo de 10 a 500 caracteres.");
        }
        return errors;
    };

    for (const checkbox of [awsIdentityEnabled, verIdentityEnabled]) {
        checkbox.addEventListener("change", () => {
            if (!awsIdentityEnabled.checked && !verIdentityEnabled.checked) {
                checkbox.checked = true;
                identityFeedback.textContent = "No puedes desactivar el último proveedor de identidad activo.";
            } else {
                identityFeedback.textContent = "Cambio preparado. Revisa la columna de respaldo y cobertura antes de guardar.";
            }
            renderIdentityOrder();
        });
    }
    identityPrimaryClass.input.addEventListener("change", () => renderIdentityOrder({ resetAssignments: true }));
    for (const row of matrixRows.values()) {
        row.select.addEventListener("change", () => {
            identityFeedback.textContent = "Asignación preparada. Revisa las consecuencias de este borrador antes de guardar.";
            renderIdentityOrder();
        });
    }
    identityFallback.addEventListener("change", renderIdentityOrder);
    prevIdentityChangesButton.addEventListener("click", () => loadIdentityChanges(Math.max(1, identityHistoryPage - 1)));
    nextIdentityChangesButton.addEventListener("click", () => loadIdentityChanges(identityHistoryPage + 1));

    identityForm.addEventListener("submit", async event => {
        event.preventDefault();
        if (!canEditIdentitySettings()) return;
        const values = readIdentitySettings();
        const errors = validateIdentitySettings(values);
        if (errors.length) {
            identityFeedback.textContent = errors[0];
            return;
        }
        const fingerprint = JSON.stringify(values);
        if (!pendingIdentityChange || pendingIdentityChange.fingerprint !== fingerprint) {
            pendingIdentityChange = {
                fingerprint,
                changeId: crypto.randomUUID()
            };
        }
        savingIdentity = true;
        deploymentClient.input.disabled = true;
        identitySettings.disabled = true;
        settings.disabled = true;
        reloadButton.disabled = true;
        identityFeedback.textContent = "Guardando política de identidad…";
        identityForm.setAttribute("aria-busy", "true");
        try {
            const response = await fetch(API_URL + "/api/identity-providers?" + clientQuery(), {
                method: "PUT",
                headers: {
                    Authorization: `Bearer ${sessionStorage.getItem("backoffice_token") || ""}`,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    ...values,
                    clientId: loadedIdentityClient,
                    changeId: pendingIdentityChange.changeId
                }),
                signal: AbortSignal.timeout(20000)
            });
            const data = await response.json();
            if (!response.ok || data.success !== true) {
                const error = new Error(data.message || "No se pudo confirmar el cambio de identidad.");
                error.status = response.status;
                identityFeedback.textContent = error.message;
                if (data.code === "PLD_CONFIGURATION_DISABLED") {
                    pendingIdentityChange = null;
                    setIdentityPldState(false, true);
                    renderIdentityOrder();
                    await Promise.all([loadIdentityPolicy(), loadServices()]);
                } else if (response.status === 409) {
                    pendingIdentityChange = null;
                    identitySettings.disabled = true;
                    currentIdentityPolicy = null;
                }
                throw error;
            }
            identityFeedback.textContent = (data.message || "Política de identidad actualizada.") + ` Versión ${data.data.version}.`;
            pendingIdentityChange = null;
            identityReasonClass.input.value = "";
            await Promise.all([loadIdentityPolicy(), loadIdentityChanges(1), loadServices()]);
        } catch (error) {
            if (pendingIdentityChange) {
                identityFeedback.textContent = `No se confirmó el guardado de identidad. Referencia ${pendingIdentityChange.changeId}. Consulta el historial o reintenta sin cambiar los datos.`;
            }
            showError(error);
        } finally {
            savingIdentity = false;
            deploymentClient.input.disabled = false;
            reloadButton.disabled = false;
            identitySettings.disabled = !canEditIdentitySettings();
            settings.disabled = !canEdit || !currentPolicy;
            identityForm.removeAttribute("aria-busy");
            if (currentIdentityPolicy) renderIdentityOrder();
        }
    });

    // --- Lógica de Configuración Bancaria ---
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
            document.querySelector("#" + checkbox.id + "Label").textContent = providerEligible(id)
                ? "Habilitar nuevas verificaciones"
                : checkbox.checked ? "Registrado en política · no apto" : "No habilitable";
        }
        const allEligible = active.every(providerEligible);
        fallback.disabled = !canEdit || active.length < 2 || saving || !allEligible;
        const primary = primaryClass.input.value;
        const bankName = id => id === "stp" ? "STP" : id === "verificamex" ? "Verificamex" : "Sin conector";
        saveButton.disabled = !canEdit || saving || !allEligible || !active.includes(primary) || !providerEligible(primary);
        const primaryName = bankName(primary);
        const second = active.find(provider => provider !== primary);
        document.querySelector("#providerOrderSummary").textContent = !allEligible
            ? "La política contiene un conector no apto en este despliegue; habilita una alternativa configurada y desactiva el conector incompatible antes de guardar."
            : fallback.checked && second
                ? `${primaryName} → ${bankName(second)} · respaldo seguro habilitado`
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
        settings.disabled = !canEdit || saving || savingIdentity;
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
        clearBankFields();
        loadState.textContent = "Consultando configuración bancaria…";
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
            [...row.children].forEach((item, index) => item.dataset.label = auditLabels[index]);
            container.appendChild(row);
        }
        if (!data.rows.length) {
            const row = document.createElement("tr");
            const cell = document.createElement("td");
            cell.colSpan = 5;
            cell.textContent = "Todavía no hay cambios guardados.";
            row.appendChild(cell);
            [...row.children].forEach((item, index) => item.dataset.label = auditLabels[index]);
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
        document.querySelector("#providerAuditRows").replaceChildren();
        document.querySelector("#providerAuditPage").textContent = "Consultando historial…";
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
            if (currentSelection(target, version)) {
                document.querySelector("#providerAuditPage").textContent = "No se pudo consultar el historial.";
                showError(error);
            }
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

    for (const checkbox of [stpEnabled, verificamexEnabled]) {
        checkbox.addEventListener("change", () => {
            if (!stpEnabled.checked && !verificamexEnabled.checked) {
                checkbox.checked = true;
                feedback.textContent = "No puedes desactivar el último proveedor activo.";
            } else feedback.textContent = "Cambio preparado. Revisa la prioridad y guarda para aplicarlo.";
            renderOrder();
        });
    }
    primaryClass.input.addEventListener("change", renderOrder);
    fallback.addEventListener("change", renderOrder);

    const loadAll = async () => {
        const version = ++selectionVersion;
        const target = deploymentClient.input.value.trim();
        loadingClient = Boolean(target);
        reloadButton.disabled = loadingClient;
        reasonClass.input.value = "";
        identityReasonClass.input.value = "";
        feedback.textContent = "";
        identityFeedback.textContent = "";
        selectionState.textContent = target ? "Consultando comercio " + target + "…" : "Selecciona un comercio para comenzar.";
        try {
            const sessionsTabActive = document.querySelector("#providerSessionsTab")?.getAttribute("aria-selected") === "true";
            await Promise.all([
                loadPolicy(), loadChanges(1), loadIdentityPolicy(), loadIdentityChanges(1), loadServices(), independentView.load(target),
                ...(sessionsView && sessionsTabActive ? [sessionsView.load(target)] : [])
            ]);
            if (sessionsView && !sessionsTabActive && !target) sessionsView.clear();
        } finally {
            if (currentSelection(target, version)) {
                loadingClient = false;
                reloadButton.disabled = false;
                if (target) selectionState.textContent = loadedClient === target && loadedIdentityClient === target
                    ? "Comercio consultado: " + target + (canEdit ? "" : " · solo lectura")
                    : "Consulta parcial o fallida de " + target + ". Revisa los estados de cada sección.";
            }
        }
    };

    reloadButton.addEventListener("click", async () => {
        if (saving || savingIdentity || loadingClient) return;
        pendingChange = null;
        pendingIdentityChange = null;
        await loadAll();
    });
    previousButton.addEventListener("click", () => loadChanges(Math.max(1, historyPage - 1)));
    nextButton.addEventListener("click", () => loadChanges(historyPage + 1));

    form.addEventListener("submit", async event => {
        event.preventDefault();
        if (!canEdit || saving || savingIdentity || !loadedClient || loadedClient !== deploymentClient.input.value.trim()) return;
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
        identitySettings.disabled = true;
        reloadButton.disabled = true;
        feedback.textContent = "Guardando configuración bancaria…";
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
            await Promise.all([loadPolicy(), loadChanges(1), loadServices()]);
        } catch (error) {
            if (pendingChange) feedback.textContent = `No se confirmó el guardado. Referencia ${pendingChange.changeId}. Consulta el historial o reintenta sin cambiar los datos.`;
            showError(error);
        } finally {
            saving = false;
            deploymentClient.input.disabled = false;
            reloadButton.disabled = false;
            settings.disabled = !canEdit || !currentPolicy;
            identitySettings.disabled = !canEditIdentitySettings();
            form.removeAttribute("aria-busy");
            if (currentPolicy) renderOrder();
        }
    });
    await loadAll();
};
startPage("validation-providers", renderPage);
