/** Valida y persiste las ventanas horarias del análisis de CLABEs compartidas mediante la API operativa. */

/**
 * Señales temporales de CLABEs compartidas.
 * Una coincidencia horaria es solo una señal para revisión, nunca evidencia de fraude.
 */
export function summarizeSharedClabeHours(observations = []) {
    const perHour = new Map();
    const sameDateAndHour = new Map();
    const observed = new Set();
    for (const item of observations) {
        const hour = String(item.verifiedTime || "").match(/^([01]\d|2[0-3]):[0-5]\d/);
        const day = String(item.verifiedDate || "");
        if (!hour || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
            continue;
        }
        const value = Number(hour[1]);
        const owner = `${item.clientId || ""}:${item.websiteUsernameId || ""}`;
        const identity = `${owner}:${day}:${item.verifiedTime}`;
        if (observed.has(identity)) {
            continue;
        }
        observed.add(identity);
        perHour.set(value, (perHour.get(value) || 0) + 1);
        const key = `${day}:${value}`;
        if (!sameDateAndHour.has(key)) {
            sameDateAndHour.set(key, new Set());
        }
        sameDateAndHour.get(key).add(owner);
    }

    // Contar grupos, no posibles combinaciones de clientes, para evitar exagerar señales.
    const hourCoincidences = Array.from(sameDateAndHour.values()).filter(owners => owners.size >= 2).length;
    return {
        verifiedHourCounts: Array.from(perHour).sort(([a], [b]) => a - b).map(([hour, count]) => ({
            hour,
            count
        })),
        hourCoincidences
    };
}
