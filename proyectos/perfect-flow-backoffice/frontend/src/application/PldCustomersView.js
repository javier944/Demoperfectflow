import { element } from "../components/element.js";

const filters = [
    ["all", "Todos los clientes"],
    ["verified", "Clientes verificados"],
    ["unverified", "Clientes no verificados"]
];

/** Consulta paginada de identidad PLD, no de cumplimiento integral. */
export default class PldCustomersView {
    constructor({ request, onSelect, onClear }) {
        this.request = request;
        this.onSelect = onSelect;
        this.onClear = onClear;
        this.identityStatus = "all";
        this.page = 1;
        this.generation = 0;
    }

    render(container) {
        const form = element("div", "pld-search-form");
        form.setAttribute("role", "search");
        const label = element("label", "pld-field", "ID del jugador");
        this.input = element("input", "pld-control");
        this.input.placeholder = "ID del jugador";
        this.input.setAttribute("aria-label", "ID del jugador");

        const search = element("button", "button button--primary", "Consultar");
        search.type = "button";
        label.append(this.input);
        form.append(label, search);
        const consult = () => {
            this.page = 1;
            return this.load();
        };
        search.addEventListener("click", consult);
        this.input.addEventListener("keydown", event => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            void consult();
        });

        const bar = element("div", "pld-customer-filters");
        bar.setAttribute("role", "group");
        bar.setAttribute("aria-label", "Filtrar por identidad PLD");
        this.buttons = filters.map(([value, title]) => {
            const button = element("button", "button button--secondary", title);
            button.type = "button";
            button.onclick = () => {
                this.identityStatus = value;
                this.page = 1;
                return this.load();
            };
            bar.append(button);
            return { value, button };
        });

        this.status = element("p");
        this.status.setAttribute("role", "status");
        this.list = element("div", "pld-customer-list");

        const pagination = element("div", "pld-customer-filters");
        this.previous = element("button", "button button--secondary", "Anterior");
        this.next = element("button", "button button--secondary", "Siguiente");
        this.previous.type = "button";
        this.next.type = "button";
        this.previous.onclick = () => {
            if (!this.previous.disabled && this.page > 1) {
                this.page--;
                return this.load();
            }
        };
        this.next.onclick = () => {
            if (!this.next.disabled) {
                this.page++;
                return this.load();
            }
        };
        pagination.append(this.previous, this.next);

        container.append(
            bar,
            form,
            element(
                "p",
                "pld-evidence__meta",
                "La verificación corresponde a la identidad PLD vinculada al perfil, no a la totalidad del expediente."
            ),
            this.status,
            this.list,
            pagination
        );
        return this.load();
    }

    async load() {
        const current = ++this.generation;
        for (const { value, button } of this.buttons) {
            button.setAttribute("aria-pressed", String(value === this.identityStatus));
        }
        this.previous.disabled = true;
        this.next.disabled = true;
        this.onClear?.();
        this.list.replaceChildren();
        this.status.textContent = "Consultando clientes...";

        const params = new URLSearchParams({ identityStatus: this.identityStatus, page: this.page });
        const id = this.input.value.trim();
        if (id) {
            params.set("websiteUsernameId", id);
        }

        try {
            const data = await this.request("/api/pld/expedients?" + params);
            if (current !== this.generation) {
                return;
            }
            this.status.textContent = data.total + " clientes · página " + this.page;
            for (const row of data.rows || []) {
                const card = element("button", "button button--secondary pld-customer-row");
                card.type = "button";
                const badgeClass = row.identityVerified === true
                    ? "pld-customer-badge pld-customer-badge--verified"
                    : "pld-customer-badge pld-customer-badge--pending";
                card.append(
                    element("span", "", row.websiteUsernameId),
                    element("span", badgeClass, row.identityVerified === true ? "Identidad validada" : "No verificada")
                );
                card.onclick = () => this.onSelect(row.websiteUsernameId);
                this.list.append(card);
            }
            if (!data.rows?.length) {
                this.list.append(element("p", "pld-evidence__meta", "No hay clientes para este filtro."));
            }
            this.previous.disabled = this.page <= 1;
            this.next.disabled = this.page * data.limit >= data.total;
        } catch (error) {
            if (current === this.generation) {
                this.status.textContent = error.message;
            }
        }
    }
}
