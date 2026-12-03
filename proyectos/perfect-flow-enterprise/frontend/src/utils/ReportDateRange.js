/** Regla común para todas las consultas y exportaciones con fechas. */
export const MAX_REPORT_DAYS = 31;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Interpreta una fecha calendario y rechaza los valores inválidos.
 */
const parseCalendarDate = (value) => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return null;
    }

    const timestamp = Date.parse(`${value}T00:00:00Z`);

    if (!Number.isFinite(timestamp)) {
        return null;
    }

    return new Date(timestamp).toISOString().slice(0, 10) === value ? timestamp : null;
};

/**
 * Valida el rango antes de realizar solicitudes GET o descargar Excel.
 * Solo cuenta fechas calendario. No cambia los valores de los filtros.
 */
export const getReportPeriodError = ({ startDate, endDate } = {}) => {
    if (!startDate || !endDate) {
        return "Selecciona fecha inicial y fecha final.";
    }

    const start = parseCalendarDate(startDate);
    const end = parseCalendarDate(endDate);

    if (start === null || end === null || start > end) {
        return "Selecciona un período de fechas válido.";
    }

    if ((end - start) / DAY_MS >= MAX_REPORT_DAYS) {
        return "Solo puedes consultar un máximo de 31 días calendario, contando ambas fechas.";
    }

    return "";
};
