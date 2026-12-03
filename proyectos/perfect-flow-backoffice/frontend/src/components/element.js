/**
 * Componentes de interfaz: Elements.js.
 * Cada clase conserva sus elementos DOM y expone las acciones de presentación.
 */

/**
 * Crea el elemento DOM con sus clases y contenido.
 */
export const element = (tag, className = "", value = "") => {
    const node = document.createElement(tag);
    if (className) {
        node.className = className;
    }
    if (value !== undefined && value !== null) {
        node.textContent = String(value);
    }
    return node;
};
