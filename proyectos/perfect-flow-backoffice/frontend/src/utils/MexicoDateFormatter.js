/**
 * Solo presentación de fechas. Nunca se utiliza para transformar los POST.
 * Cambia TIME_ZONE si otro comercio requiere una zona horaria distinta.
 */
export class MexicoDateFormatter {
    static TIME_ZONE = "America/Mexico_City";

    /** Configura el formato de fechas y horas de México usado por las tablas. */
    constructor(timeZone = MexicoDateFormatter.TIME_ZONE) {
        this.timeZone = timeZone;
    }

    /**
     * Comprueba si el valor representa una fecha sin componente horario.
     */
    isDateOnly(value) {
        return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
    }

    /**
     * Formatea el valor recibido para su presentación.
     */
    format(value) {
        if (!value) {
            return "";
        }
        // Un día operativo no es un instante UTC; nunca cambiarlo de día.
        if (this.isDateOnly(value)) {
            const [year, month, day] = value.split("-");

            return `${day}/${month}/${year}`;
        }

        const date = value instanceof Date ? value : new Date(value);

        if (!Number.isFinite(date.getTime())) {
            return String(value);
        }

        return new Intl.DateTimeFormat("es-MX", {
            timeZone: this.timeZone,
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
        }).format(date);
    }

    /**
     * Obtiene la fecha utilizada para agrupar los registros.
     */
    dayKey(value) {
        if (this.isDateOnly(value)) {
            return value;
        }

        if (!value) {
            return "";
        }

        const date = value instanceof Date ? value : new Date(value);

        if (!Number.isFinite(date.getTime())) {
            return "";
        }

        const parts = new Intl.DateTimeFormat("en-US", {
            timeZone: this.timeZone,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
        }).formatToParts(date);

        /**
         * Obtiene el componente requerido del resultado de fecha u hora.
         */
        const part = (type) => {
            return parts.find((item) => item.type === type)?.value || "";
        };

        return `${part("year")}-${part("month")}-${part("day")}`;
    }
}
export const mexicoDates = new MexicoDateFormatter();
