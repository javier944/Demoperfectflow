import { element } from "../components/element.js";

/** Catálogo de lectura. Las capacidades pendientes se muestran, pero nunca se activan desde esta vista. */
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
        this.catalogTable = this.table(["Proveedor", "Estado", "Capacidades"], this.catalogRows);
        this.serviceTable = this.table(["Servicio", "Cobertura", "Principal", "Complemento", "Respaldo", "Estado / gestión"], this.serviceRows);
        this.container.append(
            title,
            element("p", "providers__note", "Los estados reflejan la integración y configuración de este despliegue. No constituyen una prueba de conectividad ni de disponibilidad en tiempo real."),
            this.status,
            this.catalogTable,
            element("h3", "", "Servicios y cobertura"),
            element("p", "providers__note", "La configuración editable se limita al servicio bancario. La identidad PLD permanece como un servicio completo hasta integrar alternativas ejecutables; el respaldo no sustituye una evidencia requerida ni una validación rechazada."),
            this.serviceTable,
            element("h3", "", "Advertencias de configuración"),
            this.warnings
        );
        this.clear();
    }

    table(headers, body) {
        const wrapper = element("div", "providers__table-container");
        const table = element("table", "providers__table");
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
        this.status.textContent = message;
    }

    providerStatus(provider) {
        if (provider.status === "candidate") return "Pendiente de integración";
        if (provider.environmentSupported === false) return "No compatible en este entorno";
        if (provider.active === true && provider.configured === true) return "Activo / configurado";
        if (provider.configured === true) return "Configurado / no activo";
        return "Configuración pendiente";
    }

    serviceStatus(service) {
        if (service.enabled && service.configured) return "Habilitado / configurado";
        if (service.enabled) return "Configuración pendiente";
        return service.primaryProvider ? "No habilitado" : "Sin integración disponible";
    }

    update(data) {
        if (!Array.isArray(data?.catalog) || !Array.isArray(data?.services) || !Array.isArray(data?.warnings)) {
            throw new Error("La API no confirmó el catálogo de proveedores.");
        }
        this.clear(`Configuración bancaria: versión ${data.configurationVersion ?? "no registrada"}.`);
        const names = new Map(data.catalog.map(provider => [provider.id, provider.name]));
        const providerName = id => id ? names.get(id) || id : "Sin proveedor";
        for (const provider of data.catalog) {
            const row = element("tr");
            const status = element("td");
            status.appendChild(element("strong", "providers__status", this.providerStatus(provider)));
            const capabilities = element("td");
            const list = element("ul", "providers__capabilities");
            for (const item of provider.capabilities || []) {
                const detail = `${item.label} — ${item.integrated ? "Integrada" : "Pendiente"}${item.notes ? ` · ${item.notes}` : ""}`;
                list.appendChild(element("li", "", detail));
            }
            if (!list.children.length) list.appendChild(element("li", "", "Sin capacidades declaradas"));
            capabilities.appendChild(list);
            row.append(element("td", "", provider.name), status, capabilities);
            this.catalogRows.appendChild(row);
        }
        for (const service of data.services) {
            const row = element("tr");
            const status = element("td");
            status.appendChild(element("strong", "providers__status", this.serviceStatus(service)));
            if (service.reason) status.appendChild(element("p", "providers__note", service.reason));
            if (service.editable === true) status.appendChild(element("p", "providers__note", "Consulta el formulario bancario de esta pantalla."));
            row.append(
                element("td", "", service.label),
                element("td", "", service.required ? "Dependencia requerida" : "Según configuración"),
                element("td", "", providerName(service.primaryProvider)),
                element("td", "", service.complementaryProviders?.length ? service.complementaryProviders.map(providerName).join(", ") : "Sin complemento"),
                element("td", "", service.fallbackProvider ? providerName(service.fallbackProvider) : "Sin respaldo"),
                status
            );
            this.serviceRows.appendChild(row);
        }
        if (!data.catalog.length || !data.services.length) this.status.textContent = "El despliegue no devolvió un catálogo completo.";
        for (const warning of data.warnings) this.warnings.appendChild(element("li", "", warning.message));
        if (!data.warnings.length) this.warnings.appendChild(element("li", "providers__note", "La configuración consultada no reporta advertencias."));
    }
}
