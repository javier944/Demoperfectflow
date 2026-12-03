import { es } from "../languages/es.js";
import { en } from "../languages/en.js";

/**
 * Translates interface copy in place. It never changes input values, server
 * responses, route identifiers, or user-entered data. Switching language does
 * not re-fetch reports or reset unfinished forms.
 */
const safeLocalStorage = () => {
    try {
        return typeof window === "undefined" ? null : window.localStorage;
    } catch {
        return null;
    }
};
export class LanguageManager {
    /** Carga el idioma elegido y registra los elementos que requieren traducción. */
    constructor({ storage = undefined, storageKey = "perfect-flow-backoffice-language" } = {}) {
        this.storage = storage === undefined ? safeLocalStorage() : storage;
        this.storageKey = storageKey;
        this.originalText = new WeakMap();
        this.originalAttributes = new WeakMap();
        this.subscribers = new Set();
        let stored;

        try {
            stored = this.storage?.getItem(storageKey);
        } catch {
            /* private browsing */
        }

        this.current = stored === "en" ? "en" : "es";
    }

    /**
     * Devuelve el idioma activo de la interfaz.
     */
    getLanguage() {
        return this.current;
    }

    /**
     * Obtiene la traducción del texto solicitado en el idioma activo.
     */
    t(value) {
        const text = String(value ?? "");

        if (this.current === "es") {
            return text;
        }

        const match = text.match(/^(\s*)(.*?)(\s*)$/s);

        if (!match) {
            return text;
        }

        const [, prefix, content, suffix] = match;
        const exact = en[content];

        if (exact !== undefined) {
            return `${prefix}${exact}${suffix}`;
        }

        // Only known UI sentence patterns, never generic substitutions in customer data.
        const patterns = [
            [
                /^Página (\d+) · (\d+) registros$/,
                (_, page, count) => `Page ${page} · ${count} records`,
            ],
            [/^Página (\d+)$/, (_, page) => `Page ${page}`],
            [/^(\d+) procesadores activos\.$/, (_, count) => `${count} active processors.`],
            [
                /^Usuarios activos: (.+?) \/ (.+?) · Cuota aplicada por Enterprise\.$/,
                (_, count, limit) =>
                    `Active users: ${count} / ${limit === "Sin límite" ? "Unlimited" : limit} · Enterprise limit enforced.`,
            ],
            [
                /^Usuarios activos: (.+?) \/ (.+?) · Cuota no activada en este Backoffice\.$/,
                (_, count, limit) =>
                    `Active users: ${count} / ${limit === "Sin límite" ? "Unlimited" : limit} · Limit not enabled in this Backoffice.`,
            ],
            [
                /^No fue posible consultar la cuota de usuarios: (.*)$/,
                (_, error) => `Could not retrieve user limit: ${error}`,
            ],
            [
                /^(\d+) CLABEs compartidas · (\d+) relaciones con jugadores · Comercio (.*?)\.$/,
                (_, a, b, id) =>
                    `${a} shared CLABEs · ${b} customer associations · Merchant ${id}.`,
            ],
            [
                /^Rol: (.*?) \| (Activo|Inactivo)$/,
                (_, role, status) => `Role: ${role} | ${en[status]}`,
            ],
            [
                /^Cliente (.*?) · jugador (.*?) · verificación (.*)$/,
                (_, company, customer, id) =>
                    `Merchant ${company} · customer ${customer} · verification ${id}`,
            ],
            [
                /^(\d+) sesiones de la página cumplen la alerta: (.*)$/,
                (_, count, message) =>
                    `${count} withdrawal sessions on this page match the notification: ${message}`,
            ],
        ];

        for (const [pattern, translate] of patterns) {
            if (pattern.test(content)) {
                return `${prefix}${content.replace(pattern, translate)}${suffix}`;
            }
        }

        return text;
    }

    /**
     * Cambia el idioma visible y conserva la preferencia según la configuración existente.
     */
    setLanguage(code) {
        if (
            !Object.hasOwn(
                {
                    es,
                    en,
                },
                code,
            )
        ) {
            return false;
        }

        this.current = code;

        try {
            this.storage?.setItem(this.storageKey, code);
        } catch {
            /* private browsing */
        }

        if (typeof document !== "undefined") {
            document.documentElement.lang = code;

            if (document.body) {
                this.apply(document.body);
            }
        }

        for (const listener of this.subscribers) {
            listener(code);
        }

        return true;
    }

    /**
     * Registra o ejecuta la acción asociada a cambios del componente.
     */
    onChange(listener) {
        this.subscribers.add(listener);

        return () => this.subscribers.delete(listener);
    }

    /**
     * Identifica nodos que no deben modificarse durante la traducción.
     */
    shouldSkip(node) {
        const parent = node.parentElement;

        if (!parent) {
            return false;
        }

        return Boolean(
            parent.closest(
                "script, style, code, pre, .data__row:not(.translate-value), .users__name, .changesModal__context, .notice__custom",
            ),
        );
    }

    /**
     * Traduce el texto reconocido utilizando el diccionario de la interfaz.
     */
    translateText(node) {
        if (this.shouldSkip(node)) {
            return;
        }

        if (!this.originalText.has(node)) {
            this.originalText.set(node, node.nodeValue);
        }

        const source = this.originalText.get(node);
        const target = this.t(source);

        if (node.nodeValue !== target) {
            node.nodeValue = target;
        }
    }

    /**
     * Traduce los atributos de presentación que contempla el componente.
     */
    translateAttributes(node) {
        const keys = ["placeholder", "aria-label", "title"];
        let originals = this.originalAttributes.get(node);

        if (!originals) {
            originals = {};

            for (const key of keys) {
                if (node.hasAttribute(key)) {
                    originals[key] = node.getAttribute(key);
                }
            }
            this.originalAttributes.set(node, originals);
        }

        for (const [key, source] of Object.entries(originals)) {
            const target = this.t(source);

            if (node.getAttribute(key) !== target) {
                node.setAttribute(key, target);
            }
        }
    }

    /**
     * Aplica las traducciones del idioma activo a los nodos permitidos.
     */
    apply(root) {
        if (!root || typeof document === "undefined") {
            return;
        }

        if (root.nodeType === 3) {
            this.translateText(root);

            return;
        }

        if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) {
            return;
        }

        if (root.nodeType === 1) {
            this.translateAttributes(root);
        }

        const walker = document.createTreeWalker(
            root,
            NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
        );
        let current;

        while ((current = walker.nextNode())) {
            if (current.nodeType === 3) {
                this.translateText(current);
            } else {
                this.translateAttributes(current);
            }
        }
    }

    /**
     * Observa cambios del DOM para actualizar las traducciones correspondientes.
     */
    observe(root = document.body) {
        if (!root) {
            return;
        }

        this.apply(root);
        document.documentElement.lang = this.current;
        this.observer?.disconnect();
        this.observer = new MutationObserver((records) => {
            for (const record of records) {
                for (const child of record.addedNodes) {
                    this.apply(child);
                }
            }
        });
        this.observer.observe(root, {
            childList: true,
            subtree: true,
        });
    }

    /**
     * Detiene el observador asociado al componente.
     */
    disconnect() {
        this.observer?.disconnect();
    }
}
export const language = new LanguageManager();
