export function isCalendarDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) return false;

    const time = Date.parse(value + "T00:00:00Z");
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export function parseDisplayDate(value) {
    const parts = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(value ?? "").trim());
    if (!parts) return "";

    const [, day, month, year] = parts;
    const date = year + "-" + month + "-" + day;
    return isCalendarDate(date) ? date : "";
}


export function todayCalendarDate() {
    const parts = new Intl.DateTimeFormat("es-MX", {
        timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(new Date());
    return ["year", "month", "day"].map(type => parts.find(part => part.type === type).value).join("-");
}

export function formatDisplayDate(value) {
    return isCalendarDate(value) ? value.split("-").reverse().join("/") : String(value ?? "");
}