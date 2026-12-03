import { guide } from "../guide-data.js";
import { GuideExamples } from "../GuideExamples.js";
import { popupExample } from "../popup-code.js";
import { transportExample } from "../transport-code.js";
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

/**
 * Completa el ejemplo con las variables disponibles en la guía.
 */
const examples = new GuideExamples();
const hydrate = (value) => examples.inject(value, sample);
/**
 * Añade un elemento con el texto recibido al contenedor.
 */
const addText = (tag, content) => {
    const node = document.createElement(tag);
    node.textContent = content;
    return node;
};

/**
 * Copia el texto solicitado al portapapeles.
 */
const copy = async (content) => {
    try {
        await navigator.clipboard.writeText(content);
    } catch {
        /* El código sigue siendo seleccionable. */
    }
};

/** Muestra los contratos publicados y sus ejemplos. */
export default class DocumentationView {
    constructor() {
        this.endpoints = new Map(guide.endpoints.map((endpoint) => [endpoint.id, endpoint]));
        const endpointId = new URLSearchParams(location.search).get("endpoint");
        this.chosenId = this.endpoints.has(endpointId) ? endpointId : "kyc";
        this.rendered = {};
    }

    /** Actualiza las notas o errores del endpoint seleccionado sin interpretar HTML del catálogo. */
    renderList(selector, tag, items) {
        const container = $(selector);
        container.replaceChildren();
        for (const item of items) container.append(addText(tag, item));
    }
    /**
     * Construye el menú con las opciones disponibles para la interfaz.
     */
    renderMenu() {
        const term = $("#routeSearch").value.trim().toLowerCase();
        const menu = $("#routeMenu");
        menu.replaceChildren();
        for (const endpoint of guide.endpoints) {
            if (
                ![endpoint.title, endpoint.group, endpoint.path]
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

    /**
     * Presenta el contrato y los ejemplos del endpoint seleccionado.
     */
    renderEndpoint() {
        const endpoint = this.endpoints.get(this.chosenId);
        $("#endpointGroup").textContent = endpoint.group.toUpperCase();
        $("#endpointTitle").textContent = endpoint.title;
        $("#endpointDescription").textContent = endpoint.purpose;
        $("#endpointMethod").textContent = endpoint.method;
        $("#endpointPath").textContent = endpoint.path;
        $("#endpointAvailability").textContent = "Contrato de esta versión";
        $("#endpointHttp").textContent = `HTTP ${endpoint.httpStatus}`;
        $("#endpointPathNote").textContent =
            "Ejemplo con datos sintéticos. La respuesta de la API depende del estado de la operación.";
        this.renderList("#endpointNotes", "p", endpoint.notes);
        this.renderList("#endpointErrors", "li", endpoint.errors);
        this.rendered = {
            headers: JSON.stringify(examples.headers(endpoint), null, 2),
            provider: stringify(
                hydrate(
                    endpoint.provider || {
                        origen: "Tu backend o una consulta previa",
                        referencia: "registro-demo-001",
                    },
                ),
            ),
            request: stringify(hydrate(endpoint.request)),
            response: stringify(hydrate(endpoint.response)),
        };
        $("#docHeaders").textContent = this.rendered.headers;
        $("#docProvider").textContent = this.rendered.provider;
        $("#docRequest").textContent = this.rendered.request;
        $("#docResponse").textContent = this.rendered.response;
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
        if (popupGrid) {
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
    }
    /** Vincula la búsqueda, la copia de ejemplos y la navegación una sola vez por instancia. */
    start() {
        if (this.started) return;
        this.started = true;
        $("#routeSearch").addEventListener("input", () => this.renderMenu());
        $("#copyEndpoint").addEventListener("click", () => copy($("#endpointPath").textContent));
        document.querySelectorAll("[data-json]").forEach((button) => {
            button.addEventListener("click", () => copy(this.rendered[button.dataset.json]));
        });
        this.renderPopupExamples();
        // Las muestras de integración se muestran como texto, nunca se ejecutan.
        $("#popupDocumentationCode").textContent = popupExample;
        $("#transportSample").textContent = transportExample;
        $("#copyTransport").addEventListener("click", () => copy(transportExample));

        // Navegación por el flujo, sin duplicar los contratos.
        document.querySelectorAll("[data-doc-endpoint]").forEach((button) => {
            button.addEventListener("click", () => {
                const endpointId = button.dataset.docEndpoint;
                if (!this.endpoints.has(endpointId)) {
                    return;
                }
                this.chosenId = endpointId;
                $("#routeSearch").value = "";
                this.renderMenu();
                this.renderEndpoint();
                $("#rutas").scrollIntoView({
                    behavior: "smooth",
                    block: "start",
                });
            });
        });
        this.renderMenu();
        this.renderEndpoint();
    }
}
