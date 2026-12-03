/**
 * Convierte la duración configurada a segundos, sin ambigüedad entre segundos y milisegundos.
 * El valor por defecto amplía la sesión de 8 a 12 horas. La revocación por tokenVersion no cambia.
 */
export const tokenDurationSeconds = value => {
    const text = String(value || "12h").trim();
    const match = text.match(/^(\d+)(s|m|h|d)$/);
    if (!match) {
        throw new Error("La duración JWT debe incluir unidad: 12h, 24h o 1d.");
    }
    const multipliers = {
        s: 1,
        m: 60,
        h: 3600,
        d: 86400
    };
    const seconds = Number(match[1]) * multipliers[match[2]];
    if (!Number.isSafeInteger(seconds) || seconds < 3600 || seconds > 7 * 86400) {
        throw new Error("Configura una duración JWT entre 1 hora y 7 días.");
    }
    return seconds;
};
