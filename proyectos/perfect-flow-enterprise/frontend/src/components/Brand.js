import { element } from "./element.js";

/** La misma marca en acceso y menú, sin alterar la sesión ni sus permisos. */
export function renderBrand() {
    for (const container of document.querySelectorAll?.(".menu__brand, .login__brand, .login__logo") || []) {
        const logo = element("span", "brand__logo", "PerfectFlow");
        logo.setAttribute("role", "img");
        logo.setAttribute("aria-label", "PerfectFlow");
        if (container.classList.contains("menu__brand")) {
            container.replaceChildren(logo, element("small", "brand__context", "Enterprise"));
        } else container.replaceChildren(logo);
    }
}
