import { guide } from "../guide-data.js";
import { GuideExamples } from "../GuideExamples.js";
import { transportExample } from "../transport-code.js";
import { describeEndpointFields } from "../guides/fieldCatalog.js";
import {
    buildCurlSnippet,
    buildNodeSnippet,
    buildJsClientSnippet,
    SESSION_WINDOW_SNIPPETS,
} from "../guides/codeSnippets.js";
import GuideQuickstart from "../components/GuideQuickstart.js";

/**
 * Obtiene el elemento de la página mediante el selector recibido.
 */
const $ = (selector) => {
    return document.querySelector(selector);
};

/**
 * Serializa el valor para mostrarlo como JSON legible.
 */
const stringify = (value) => {
    return value === null ? "// GET: sin body JSON" : JSON.stringify(value, null, 2);
};

const sample = {
    clientId: "1",
    websiteUsernameId: "demo-1001",
    customerName: "ANA MARIA GARCIA LOPEZ",
    beneficiaryName: "ANA MARIA GARCIA LOPEZ",
    clabe: "002010000000000001",
    amount: 1000,
    email: "ana@example.test",
    transactionId: "deposito-demo-001",
    kycRfc: null,
    bankRfc: null,
    confirmedData: false,
};

const examples = new GuideExamples();
const hydrate = (value) => examples.inject(value, sample);

const addText = (tag, content, className = "") => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.textContent = content;
    return node;
};

/** Muestra los contratos publicados, ejemplos multi-lenguaje, tabla de campos y guía de popup. */
export default class DocumentationView {
    constructor() {
        this.endpoints = new Map(guide.endpoints.map((endpoint) => [endpoint.id, endpoint]));
        const endpointId = new URLSearchParams(location.search).get("endpoint");
        this.chosenId = this.endpoints.has(endpointId) ? endpointId : "sesion-kyc-crear";
        this.activeLang = "curl";
        this.activePopupTab = "popup";
        this.activeGroupFilter = "all";
        this.rendered = {};
        this.snippets = {};
        this.toastTimer = null;
        this.quickstart = new GuideQuickstart({
            onSelectEndpoint: (id) => this.selectEndpoint(id, true),
        });
    }

    /** Muestra aviso breve al copiar código o rutas. */
    showToast(message) {
        const toast = $("#copyToast");
        if (!toast) return;
        toast.textContent = message;
        toast.classList.add("is-visible");
        if (this.toastTimer) clearTimeout(this.toastTimer);
        this.toastTimer = setTimeout(() => {
            toast.classList.remove("is-visible");
        }, 2200);
    }

    /** Copia texto al portapapeles con confirmación visual. */
    async copyText(content, label = "Copiado al portapapeles") {
        try {
            await navigator.clipboard.writeText(content);
            this.showToast(label);
        } catch {
            this.showToast("Selecciona el bloque para copiar manualmente.");
        }
    }

    /** Selecciona un endpoint desde accesos rápidos o buscador. */
    selectEndpoint(endpointId, scrollToExplorer = false) {
        if (!this.endpoints.has(endpointId)) return;
        this.chosenId = endpointId;
        this.activeGroupFilter = "all";
        const search = $("#routeSearch");
        if (search) search.value = "";
        this.updateFilterButtons();
        this.renderMenu();
        this.renderEndpoint();
        if (scrollToExplorer) {
            $("#rutas")?.scrollIntoView({ behavior: "smooth", block: "start" });
        }
    }

    /** Clasifica el endpoint en una categoría de filtro rápida. */
    matchesGroupFilter(endpoint) {
        if (this.activeGroupFilter === "all") return true;
        const g = String(endpoint.group || "").toLowerCase();
        if (this.activeGroupFilter === "sesiones") return g.includes("sesiones");
        if (this.activeGroupFilter === "bancario") {
            return g.includes("depósitos") || g.includes("cuentas") || g.includes("identidad") || g.includes("integración") || g.includes("instalación");
        }
        return true;
    }

    updateFilterButtons() {
        document.querySelectorAll("[data-route-filter]").forEach((button) => {
            const active = button.dataset.routeFilter === this.activeGroupFilter;
            button.classList.toggle("is-active", active);
            button.setAttribute("aria-pressed", String(active));
        });
    }

    /** Actualiza las notas o errores del endpoint seleccionado sin interpretar HTML del catálogo. */
    renderList(selector, tag, items) {
        const container = $(selector);
        if (!container) return;
        container.replaceChildren();
        for (const item of items) container.append(addText(tag, item));
    }

    /** Construye el menú con búsqueda y filtro por bloque funcional. */
    renderMenu() {
        const term = ($("#routeSearch")?.value || "").trim().toLowerCase();
        const menu = $("#routeMenu");
        if (!menu) return;
        menu.replaceChildren();
        for (const endpoint of guide.endpoints) {
            if (!this.matchesGroupFilter(endpoint)) continue;
            if (
                term &&
                ![endpoint.title, endpoint.group, endpoint.path, ...(endpoint.errors || [])]
                    .join(" ")
                    .toLowerCase()
                    .includes(term)
            ) {
                continue;
            }
            const button = addText("button", `${endpoint.title} · ${endpoint.method}`);
            button.type = "button";
            button.className = endpoint.id === this.chosenId ? "active" : "";
            button.addEventListener("click", () => {
                this.chosenId = endpoint.id;
                this.renderMenu();
                this.renderEndpoint();
            });
            button.setAttribute("aria-pressed", String(endpoint.id === this.chosenId));
            menu.append(button);
        }
    }

    /** Renderiza la tabla de campos (tipo, obligatoriedad, limitaciones) del endpoint activo. */
    renderFieldsTable(endpoint, hydratedRequest) {
        const tbody = $("#endpointFieldsBody");
        const emptyNote = $("#endpointFieldsEmpty");
        if (!tbody) return;
        tbody.replaceChildren();
        const rows = describeEndpointFields(endpoint, hydratedRequest);

        if (rows.length === 0) {
            if (emptyNote) emptyNote.hidden = false;
            return;
        }
        if (emptyNote) emptyNote.hidden = true;

        for (const row of rows) {
            const tr = document.createElement("tr");

            const tdName = document.createElement("td");
            tdName.append(addText("code", row.name, "pf-field-name"));

            const tdType = document.createElement("td");
            tdType.append(addText("span", row.type, "pf-type-badge"));

            const tdReq = document.createElement("td");
            const reqKind =
                row.required === "Obligatorio"
                    ? "required"
                    : row.required === "Recomendado"
                        ? "recommended"
                        : row.required === "Condicional"
                            ? "conditional"
                            : "optional";
            tdReq.append(addText("span", row.required, `pf-req-badge pf-req-badge--${reqKind}`));

            const tdLimits = addText("td", row.limits, "pf-field-limits");

            tr.append(tdName, tdType, tdReq, tdLimits);
            tbody.append(tr);
        }
    }

    /** Actualiza el bloque de código activo (cURL / Node.js / JavaScript). */
    renderCodeSnippet() {
        const codeNode = $("#docCodeSample");
        if (codeNode) {
            codeNode.textContent = this.snippets[this.activeLang] || "";
        }
        document.querySelectorAll("[data-code-lang]").forEach((button) => {
            const active = button.dataset.codeLang === this.activeLang;
            button.classList.toggle("is-active", active);
            button.setAttribute("aria-selected", String(active));
        });
    }

    /** Actualiza las pestañas de ejemplo de configuración de Popup / Iframe / Backend. */
    renderPopupGuideTab() {
        const codeNode = $("#popupDocumentationCode");
        if (codeNode) {
            codeNode.textContent =
                SESSION_WINDOW_SNIPPETS[this.activePopupTab] || SESSION_WINDOW_SNIPPETS.popup;
        }
        document.querySelectorAll("[data-popup-tab]").forEach((button) => {
            const active = button.dataset.popupTab === this.activePopupTab;
            button.classList.toggle("is-active", active);
            button.setAttribute("aria-selected", String(active));
        });
    }

    /** Presenta el contrato, campos, ejemplos de código y JSON del endpoint seleccionado. */
    renderEndpoint() {
        const endpoint = this.endpoints.get(this.chosenId);
        if (!endpoint) return;

        $("#endpointGroup").textContent = endpoint.group.toUpperCase();
        $("#endpointTitle").textContent = endpoint.title;
        $("#endpointDescription").textContent = endpoint.purpose;
        $("#endpointMethod").textContent = endpoint.method;
        $("#endpointPath").textContent = endpoint.path;
        $("#endpointAvailability").textContent = endpoint.popup
            ? "Sesión con portal (popup / iframe)"
            : "Operación backend-a-backend";
        $("#endpointHttp").textContent = `HTTP ${endpoint.httpStatus}`;
        $("#endpointPathNote").textContent =
            "Ejemplo con datos sintéticos. Reemplaza api.tu-dominio.com por la URL productiva o http://localhost:4000 en local.";
        this.renderList("#endpointNotes", "p", endpoint.notes);
        this.renderList("#endpointErrors", "li", endpoint.errors);

        const headersObj = examples.headers(endpoint);
        const hydratedRequest = hydrate(endpoint.request);
        const hydratedResponse = hydrate(endpoint.response);

        this.rendered = {
            headers: JSON.stringify(headersObj, null, 2),
            provider: stringify(
                hydrate(
                    endpoint.provider || {
                        origen: "Tu backend o una consulta previa",
                        referencia: "registro-demo-001",
                    },
                ),
            ),
            request: stringify(hydratedRequest),
            response: stringify(hydratedResponse),
        };

        this.snippets = {
            curl: buildCurlSnippet(endpoint, headersObj, hydratedRequest),
            node: buildNodeSnippet(endpoint, headersObj, hydratedRequest),
            javascript: buildJsClientSnippet(endpoint, hydratedRequest),
        };

        $("#docHeaders").textContent = this.rendered.headers;
        $("#docProvider").textContent = this.rendered.provider;
        $("#docRequest").textContent = this.rendered.request;
        $("#docResponse").textContent = this.rendered.response;

        this.renderFieldsTable(endpoint, hydratedRequest);
        this.renderCodeSnippet();

        history.replaceState(null, "", `${location.pathname}?endpoint=${endpoint.id}#rutas`);
        document.querySelectorAll("[data-doc-endpoint]").forEach((button) => {
            const active = button.dataset.docEndpoint === endpoint.id;
            button.classList.toggle("is-active", active);
            button.setAttribute("aria-pressed", String(active));
        });
    }

    /** Presenta el contrato de cada portal disponible en el catálogo. */
    renderPopupExamples() {
        const popupGrid = $("#popupExamples");
        if (!popupGrid) return;
        popupGrid.replaceChildren();
        for (const endpoint of guide.endpoints.filter((item) => item.popup)) {
            const card = addText("article", "");
            const heading = addText("h3", endpoint.title);
            const description = addText(
                "p",
                (endpoint.method === "POST"
                    ? "Crea la sesión y devuelve su URL temporal. "
                    : "Consulta el estado de la sesión existente. ") + endpoint.purpose,
            );
            const button = addText("a", "Ver contrato →");
            button.href = "documentation.html?endpoint=" + endpoint.id + "#rutas";
            card.append(heading, description, button);
            popupGrid.append(card);
        }
    }

    /** Vincula la búsqueda, pestañas, copia de ejemplos y navegación una sola vez por instancia. */
    start() {
        if (this.started) return;
        this.started = true;

        this.quickstart.render($("#guideQuickstart"));

        $("#routeSearch")?.addEventListener("input", () => this.renderMenu());
        $("#copyEndpoint")?.addEventListener("click", () =>
            this.copyText($("#endpointPath").textContent, "Ruta copiada")
        );

        document.querySelectorAll("[data-route-filter]").forEach((button) => {
            button.addEventListener("click", () => {
                this.activeGroupFilter = button.dataset.routeFilter || "all";
                this.updateFilterButtons();
                this.renderMenu();
            });
        });

        document.querySelectorAll("[data-code-lang]").forEach((button) => {
            button.addEventListener("click", () => {
                this.activeLang = button.dataset.codeLang || "curl";
                this.renderCodeSnippet();
            });
        });

        $("#copyCodeSample")?.addEventListener("click", () =>
            this.copyText(this.snippets[this.activeLang] || "", `Código ${this.activeLang.toUpperCase()} copiado`)
        );

        document.querySelectorAll("[data-popup-tab]").forEach((button) => {
            button.addEventListener("click", () => {
                this.activePopupTab = button.dataset.popupTab || "popup";
                this.renderPopupGuideTab();
            });
        });

        $("#copyPopupCode")?.addEventListener("click", () =>
            this.copyText(
                SESSION_WINDOW_SNIPPETS[this.activePopupTab] || "",
                "Ejemplo de ventana/sesión copiado"
            )
        );

        document.querySelectorAll("[data-json]").forEach((button) => {
            button.addEventListener("click", () =>
                this.copyText(this.rendered[button.dataset.json], "JSON copiado")
            );
        });

        this.renderPopupExamples();
        this.renderPopupGuideTab();

        if ($("#transportSample")) {
            $("#transportSample").textContent = transportExample;
        }
        $("#copyTransport")?.addEventListener("click", () =>
            this.copyText(transportExample, "Ejemplo de backend copiado")
        );

        document.querySelectorAll("[data-doc-endpoint]").forEach((button) => {
            button.addEventListener("click", () => {
                this.selectEndpoint(button.dataset.docEndpoint, true);
            });
        });

        this.updateFilterButtons();
        this.renderMenu();
        this.renderEndpoint();
    }
}
