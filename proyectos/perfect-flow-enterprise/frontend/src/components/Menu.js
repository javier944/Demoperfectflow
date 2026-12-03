/**
 * Componentes de interfaz: Menu.js.
 * Cada clase conserva sus elementos DOM y expone las acciones de presentación.
 */
import { MENU_ITEMS } from "../config.js";
import { element } from "./element.js";

export class Menu {
    /** Crea la navegación según las páginas permitidas al usuario. */
    constructor({ role, onNavigate, onLogout }) {
        this.container = element("nav", "menu");

        for (const group of MENU_ITEMS) {
            const items = group.items.filter((item) => item.roles.includes(role));

            if (!items.length) {
                continue;
            }

            const wrapper = element("div", "menu__group");
            const title = element("button", "menu__title", group.text);
            title.type = "button";
            const links = element("div", "menu__options menu__options--active");
            title.addEventListener("click", () => links.classList.toggle("menu__options--active"));

            for (const item of items) {
                const link = element("button", "menu__link", item.text);
                link.type = "button";
                link.dataset.page = item.page;
                link.addEventListener("click", () => onNavigate(item.page));
                links.appendChild(link);
            }
            wrapper.append(title, links);
            this.container.appendChild(wrapper);
        }
        const logout = element("button", "menu__logout", "Cerrar sesión");
        logout.type = "button";
        logout.addEventListener("click", onLogout);
        this.container.appendChild(logout);
    }

    /**
     * Monta o actualiza los elementos del componente con los datos recibidos.
     */
    render(parent) {
        parent.replaceChildren(this.container);
    }

    /**
     * Actualiza la opción seleccionada en el componente.
     */
    select(page) {
        for (const link of this.container.querySelectorAll("[data-page]")) {
            link.classList.toggle("menu__link--active", link.dataset.page === page);
        }
    }
}
