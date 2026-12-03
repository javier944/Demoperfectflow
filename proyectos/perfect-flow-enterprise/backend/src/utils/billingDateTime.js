/** Obtiene fecha y hora operativas del mismo instante, siempre por separado. */
export const getBillingDateTime = (instant = new Date()) => {
    const options = {
        timeZone: "America/Mexico_City"
    };
    const date = new Intl.DateTimeFormat("en-CA", {
        ...options,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).format(instant);
    const time = new Intl.DateTimeFormat("en-GB", {
        ...options,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23"
    }).format(instant);
    return {
        date,
        time
    };
};

/** Comprueba una fecha real, no solamente la forma del texto. No cambia zonas horarias. */
export const isCalendarDate = value => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
    }
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

/** Devuelve los límites inclusivos de un mes calendario. */
export const getMonthPeriod = month => {
    if (typeof month !== "string" || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) {
        const invalidBillingMonthError = new Error("Indica un mes en formato YYYY-MM.");
        invalidBillingMonthError.status = 400;
        invalidBillingMonthError.code = "INVALID_BILLING_MONTH";
        throw invalidBillingMonthError;
    }
    const [year, number] = month.split("-").map(Number);
    const endDate = new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
    return {
        month,
        startDate: `${month}-01`,
        endDate
    };
};

/** Acepta el mes nuevo o las dos fechas antiguas solo cuando representan el mes completo. */
export const resolveClosingPeriod = ({
    month,
    startDate,
    endDate
}) => {
    const period = getMonthPeriod(month || String(startDate || "").slice(0, 7));
    if (startDate && startDate !== period.startDate || endDate && endDate !== period.endDate) {
        const fullMonthRequiredError = new Error("El cierre debe abarcar un mes calendario completo.");
        fullMonthRequiredError.status = 400;
        fullMonthRequiredError.code = "FULL_MONTH_REQUIRED";
        throw fullMonthRequiredError;
    }
    return period;
};

/** Obtiene el mes anterior; sirve para el cierre automático y para el formulario inicial. */
export const previousMonth = (today = getBillingDateTime().date) => {
    if (!isCalendarDate(today)) {
        const invalidDateError = new Error("La fecha operativa no es válida.");
        invalidDateError.status = 400;
        invalidDateError.code = "INVALID_DATE";
        throw invalidDateError;
    }
    const day = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
    day.setUTCDate(0);
    return getMonthPeriod(day.toISOString().slice(0, 7));
};
