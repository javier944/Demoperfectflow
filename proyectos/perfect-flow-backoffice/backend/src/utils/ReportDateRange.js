/** Máximo 31 fechas de calendario, incluyendo el día inicial y el final. */
export const MAX_REPORT_DAYS = 31;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Interpreta una fecha calendario y rechaza los valores inválidos.
 */
const parseCalendarDate = value => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return null;
    }
    const timestamp = Date.parse(`${value}T00:00:00Z`);
    if (!Number.isFinite(timestamp)) {
        return null;
    }
    const date = new Date(timestamp);
    return date.toISOString().slice(0, 10) === value ? timestamp : null;
};

/**
 * Valida exclusivamente los filtros de lectura de reportes.
 * Utiliza fechas UTC para contar días calendario, sin depender de DST.
 * No transforma fechas almacenadas ni datos enviados mediante POST.
 */
export const validateReportDateRange = (startValue, endValue) => {
    const startDate = String(startValue ?? "").trim();
    const endDate = String(endValue ?? "").trim();
    if (!startDate || !endDate) {
        const dateRangeRequiredError = new Error("Selecciona fecha inicial y fecha final.");
        dateRangeRequiredError.status = 400;
        dateRangeRequiredError.code = "DATE_RANGE_REQUIRED";
        throw dateRangeRequiredError;
    }
    const start = parseCalendarDate(startDate);
    const end = parseCalendarDate(endDate);
    if (start === null || end === null || start > end) {
        const invalidDateRangeError = new Error("Selecciona un período de fechas válido.");
        invalidDateRangeError.status = 400;
        invalidDateRangeError.code = "INVALID_DATE_RANGE";
        throw invalidDateRangeError;
    }
    if ((end - start) / DAY_MS >= MAX_REPORT_DAYS) {
        const dateRangeTooLargeError = new Error("Los reportes permiten un máximo de 31 días calendario, contando ambas fechas.");
        dateRangeTooLargeError.status = 400;
        dateRangeTooLargeError.code = "DATE_RANGE_TOO_LARGE";
        throw dateRangeTooLargeError;
    }
    return {
        startDate,
        endDate
    };
};
const mexicoOffset = new Intl.DateTimeFormat("en", {
    timeZone: "America/Mexico_City",
    timeZoneName: "longOffset"
});

/** Devuelve la medianoche operativa para una fecha ya validada.
 * El límite final utiliza la medianoche del día siguiente, incluso con horario histórico de verano.
 */
export function reportMidnight(day, followingDay = false) {
    const timestamp = Date.parse(day + "T00:00:00Z") + (followingDay ? DAY_MS : 0);
    const zone = mexicoOffset.formatToParts(timestamp).find(part => part.type === "timeZoneName").value;
    const hours = Number(zone.slice(3, 6));
    const minutes = Number(zone.slice(7, 9)) * Math.sign(hours);
    return new Date(timestamp - (hours * 60 + minutes) * 60000);
}
