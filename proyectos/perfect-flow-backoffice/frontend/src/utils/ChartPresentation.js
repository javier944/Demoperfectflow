import { element } from "../components/element.js";
import { formatField } from "./ReportFields.js";
import { mexicoDates } from "./MexicoDateFormatter.js";

/** Gráficas HTML ligeras: no requieren bibliotecas ni alteran la respuesta recibida. */
export const number = (value) => {
    return Number.isFinite(Number(value)) ? Number(value) : 0;
};

/**
 * Agrupa los valores recibidos para preparar una serie de gráfica.
 */
export function groupValues(rows, key, value = () => 1) {
    const totals = new Map();
    for (const row of rows) {
        const label = key(row);
        const name = label === null || label === undefined || label === "" ? "Sin dato" : String(label);
        totals.set(name, (totals.get(name) || 0) + number(value(row)));
    }
    return Array.from(totals)
        .map(([label, total]) => ({
            label,
            total,
        }))
        .sort((a, b) => b.total - a.total);
}

/**
 * Obtiene la representación del estado utilizada en el reporte.
 */
export function status(row, key = "status") {
    return formatField(row[key], key);
}

/**
 * Agrupa los registros por día para su presentación.
 */
export function groupByDay(rows, field = "createdDate", value = () => 1) {
    return groupValues(rows, (row) => mexicoDates.dayKey(row[field]), value)
        .sort((a, b) => a.label.localeCompare(b.label))
        .map((item) => ({ ...item, label: mexicoDates.format(item.label) }));
}

/** Barras horizontales con leyenda numérica. Los elementos vacíos no se inventan. */
export function chart(title, data, note = "", options = {}) {
    const section = element("section", "analytics-chart");
    section.appendChild(element("h3", "analytics-chart__title", title));
    const empty = element("p", "analytics-chart__empty", "No hay datos suficientes para esta gráfica.");
    const list = element("div", "analytics-chart__list");
    list.tabIndex = 0;
    list.setAttribute("aria-label", title);
    section.append(empty, list);
    if (note) section.appendChild(element("p", "analytics-chart__note", note));
    const lines = new Map();
    /** Actualiza texto y barras conservando nodos, foco y posición. */
    section.update = values => {
        const supplied = (values || []).filter(item => item && item.label !== null && item.label !== undefined && item.label !== "");
        const valid = options.maxItems ? supplied.slice(0, options.maxItems) : supplied;
        const hasData = valid.length > 0;
        empty.hidden = hasData;
        list.hidden = !hasData;
        const maximum = valid.reduce((total, item) => Math.max(total, Math.abs(number(item.total))), 1);
        const keys = new Set();
        for (const item of valid) {
            keys.add(item.label);
            let row = lines.get(item.label);
            if (!row) {
                const node = element("div", "analytics-chart__line");
                const heading = element("div", "analytics-chart__heading");
                const label = element("span", "", item.label);
                const value = element("strong");
                const rail = element("div", "analytics-chart__rail");
                const bar = element("div", "analytics-chart__bar");
                rail.setAttribute("role", "img"); rail.append(bar); heading.append(label, value); node.append(heading, rail);
                row = { node, value, rail, bar }; lines.set(item.label, row);
            }
            const known = item.total !== null && item.total !== undefined && Number.isFinite(Number(item.total));
            row.value.textContent = known ? number(item.total).toLocaleString("es-MX", { maximumFractionDigits: 2 }) : "No disponible";
            row.rail.hidden = !known;
            const description = `${item.label}: ${row.value.textContent}`;
            row.rail.setAttribute("aria-label", description);
            row.node.title = `${title}: ${description}`;
            row.bar.dataset.sign = number(item.total) < 0 ? "negative" : "positive";
            row.bar.style.width = `${Math.max(0, Math.min(100, Math.abs(number(item.total)) / maximum * 100))}%`;
            list.append(row.node);
        }
        for (const [key, row] of lines) if (!keys.has(key)) { row.node.remove(); lines.delete(key); }
    };
    section.update(data);
    return section;
}

/**
 * Organiza las gráficas dentro de su contenedor.
 */
export function chartGrid(...cards) {
    const grid = element("div", "analytics-grid");
    cards.filter(Boolean).forEach((card) => grid.appendChild(card));
    return grid;
}

