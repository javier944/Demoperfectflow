import { element } from "../components/element.js";

/** Catálogo de lectura: el estado local no es una comprobación de conectividad. */
export default class ProviderServicesView {
    constructor() {
        this.container = element("section", "providers__panel providers__catalog");
        this.container.setAttribute("aria-labelledby", "providerCatalogTitle");
        const title = element("h2", "", "Catálogo de proveedores");
        title.id = "providerCatalogTitle";
        this.status = element("p", "infoText", "Selecciona el comercio para consultar sus servicios.");
        this.status.setAttribute("role", "status");
        this.status.setAttribute("aria-live", "polite");
        this.catalogRows = element("tbody");
        this.catalogRows.id = "providerCatalogRows";
        this.serviceRows = element("tbody");
        this.serviceRows.id = "providerServiceRows";
        this.warnings = element("ul", "providers__warnings");
        this.warnings.id = "providerWarnings";
        this.catalogHeaders = ["Proveedor", "Estado", "Capacidades"];
        this.serviceHeaders = ["Servicio", "Cobertura", "Principal", "Complemento", "Respaldo", "Estado / gestión"];
        this.catalogTable = this.table(this.catalogHeaders, this.catalogRows, "Catálogo de proveedores");
        this.serviceTable = this.table(this.serviceHeaders, this.serviceRows, "Servicios y cobertura", "providers__table--services");
        this.servicesTitle = element("h3", "", "Servicios y cobertura");
        this.servicesNote = element("p", "providers__note", "La cobertura refleja la política consultada. Un respaldo nunca sustituye evidencia requerida ni una validación rechazada.");
        this.warningsTitle = element("h3", "", "Advertencias de configuración");
        this.container.append(
            title,
            element("p", "providers__note", "Los estados distinguen integración y configuración local. La conectividad y disponibilidad real no se han comprobado."),
            this.status,
            this.catalogTable,
            this.servicesTitle,
            this.servicesNote,
            this.serviceTable,
            this.warningsTitle,
            this.warnings
        );
        this.clear();
    }

    table(headers, body, label, extraClass = "") {
        const wrapper = element("div", "providers__table-container");
        wrapper.setAttribute("role", "region");
        wrapper.setAttribute("aria-label", label);
        wrapper.setAttribute("tabindex", "0");
        const table = element("table", "providers__table " + extraClass);
        table.setAttribute("role", "table");
        const head = element("thead");
        const row = element("tr");
        for (const label of headers) {
            const cell = element("th", "", label);
            cell.setAttribute("scope", "col");
            row.appendChild(cell);
        }
        head.appendChild(row);
        table.append(head, body);
        wrapper.appendChild(table);
        return wrapper;
    }

    render(parent) {
        parent.appendChild(this.container);
    }

    clear(message = "Consulta el despliegue seleccionado.") {
        this.catalogRows.replaceChildren();
        this.serviceRows.replaceChildren();
        this.warnings.replaceChildren();
        this.catalogTable.hidden = true;
        this.serviceTable.hidden = true;
        this.servicesTitle.hidden = true;
        this.servicesNote.hidden = true;
        this.warningsTitle.hidden = true;
        this.warnings.hidden = true;
        this.status.textContent = message;
    }

    providerStatus(provider) {
        if (provider.status === "candidate") return "Pendiente de integración";
        if (provider.environmentSupported === false) return "No compatible en este entorno";
        if (provider.active === true && provider.configured === true) return "Activo · configuración local";
        if ((provider.captureIntegrated === false || (provider.id === "aws" && provider.activatable === false)) && !provider.configured) return "Adaptadores instalados · captura pendiente";
        if (provider.configured === true) return "Configurado · no activo";
        return "Configuración pendiente";
    }

    serviceStatus(service) {
        if (!service.enabled) return service.primaryProvider ? "No habilitado" : "Sin integración disponible";
        if (!service.configured) return "Configuración pendiente";
        if (service.coverage?.uncoveredServices?.length || service.coverage?.completeCoverage === false || service.coverage?.services?.some(item => item.covered === false)) return "Cobertura parcial";
        return "Habilitado · configuración local";
    }

    update(data) {
        if (!Array.isArray(data?.catalog) || !Array.isArray(data?.services) || !Array.isArray(data?.warnings)) {
            throw new Error("La API no confirmó el catálogo de proveedores.");
        }
        const versions = "Configuración bancaria: versión " + (data.configurationVersion ?? "no registrada") + ".";
        this.clear(versions + (data.identityConfigurationVersion != null ? " Identidad PLD: versión " + data.identityConfigurationVersion + "." : ""));
        const names = new Map(data.catalog.map(provider => [provider.id, provider.name]));
        const providerName = id => id ? names.get(id) || id : "Sin proveedor";
        for (const provider of data.catalog) {
            const row = element("tr");
            const status = element("td");
            const providerState = this.providerStatus(provider);
            status.appendChild(element("strong", "providers__status " + (providerState === "Activo · configuración local" ? "providers__status--local" : providerState === "Configurado · no activo" ? "" : "providers__status--warn"), providerState));
            const capabilities = element("td");
            const list = element("ul", "providers__capabilities");
            for (const item of provider.capabilities || []) {
                const detail = element("li", "", item.label + " — " + (item.integrated ? "Adaptador integrado" : "Pendiente"));
                if (item.notes) detail.appendChild(element("span", "providers__capability-note", item.notes));
                list.appendChild(detail);
            }
            if (!list.children.length) list.appendChild(element("li", "", "Sin capacidades declaradas"));
            capabilities.appendChild(list);
            row.append(element("td", "", provider.name), status, capabilities);
            [...row.children].forEach((cell, index) => cell.dataset.label = this.catalogHeaders[index]);
            this.catalogRows.appendChild(row);
        }
        for (const service of data.services) {
            const row = element("tr");
            const status = element("td");
            const serviceState = this.serviceStatus(service);
            status.appendChild(element("strong", "providers__status " + (serviceState === "Habilitado · configuración local" ? "providers__status--local" : "providers__status--warn"), serviceState));
            for (const item of service.coverage?.uncoveredServices || []) {
                status.appendChild(element("p", "providers__note providers__item--critical", "Pendiente de cubrir: " + item.label));
            }
            for (const item of service.coverage?.services || []) {
                if (item.advisoryOnly && item.covered === false) status.appendChild(element("p", "providers__note", "Evidencia no disponible: " + item.label));
            }
            if (service.reason) status.appendChild(element("p", "providers__note", service.reason));
            if (service.editable === true) {
                const editHint = service.id === "identity_pld"
                    ? "Editable en la pestaña Identidad PLD."
                    : service.id.startsWith("standalone_") ? "Editable en la pestaña Servicios independientes." : "Editable en la pestaña Configuración bancaria.";
                status.appendChild(element("p", "providers__note", editHint));
            }
            row.append(
                element("td", "", service.label),
                element("td", "", service.required ? "Requerido" : "Según configuración"),
                element("td", "", providerName(service.primaryProvider)),
                element("td", "", service.complementaryProviders?.length ? service.complementaryProviders.map(providerName).join(", ") : "Sin complemento"),
                element("td", "", service.fallbackProvider ? providerName(service.fallbackProvider) : "Sin respaldo"),
                status
            );
            [...row.children].forEach((cell, index) => cell.dataset.label = this.serviceHeaders[index]);
            this.serviceRows.appendChild(row);
        }
        this.catalogTable.hidden = !data.catalog.length;
        this.serviceTable.hidden = !data.services.length;
        this.servicesTitle.hidden = !data.services.length;
        this.servicesNote.hidden = !data.services.length;
        this.warningsTitle.hidden = false;
        this.warnings.hidden = false;
        if (!data.catalog.length || !data.services.length) this.status.textContent = "El despliegue no devolvió un catálogo completo.";
        for (const warning of data.warnings) this.warnings.appendChild(element("li", "", warning.message));
        if (!data.warnings.length) this.warnings.appendChild(element("li", "providers__note", "La configuración consultada no reporta advertencias."));
    }
}
