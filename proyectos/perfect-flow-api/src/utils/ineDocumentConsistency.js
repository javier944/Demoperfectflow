/** Compara solamente fechas observadas. No completa campos ausentes ni valida autenticidad. */
export function ineBirthConsistency(frontBirthDate, backConsistency) {
    if (["MRZ_SECOND_LINE_UNTRUSTED", "MRZ_SECOND_LINE_INCONSISTENT"].includes(backConsistency?.reason)) return "untrusted";
    const back = backConsistency?.birthDateYYMMDD;
    if (typeof back !== "string" || !/^\d{6}$/.test(back)) return "unknown";
    const front = typeof frontBirthDate === "string" ? frontBirthDate.trim().replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, "$3-$2-$1") : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(front)) return "unknown";
    const parsed = new Date(front + "T00:00:00.000Z");
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== front) return "unknown";
    return front.slice(2).replace(/-/g, "") === back ? "match" : "mismatch";
}
