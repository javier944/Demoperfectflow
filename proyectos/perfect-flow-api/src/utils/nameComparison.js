/**
 * Motor de comparación de identidad V3.1.
 *
 * Esta función es pura: no consulta bancos, no escribe en MongoDB y no cobra.
 * Solo una coincidencia íntegra y sin contradicciones se considera `match`.
 * Iniciales, apodos, uniones de palabras, variantes fonéticas y erratas
 * ofrecen pistas para revisión, pero NUNCA aprueban un retiro por sí solas.
  */
export const NAME_MATCH_VERSION = "3.1";
const PARTICLES = new Set(["DE", "DEL", "LA", "LAS", "LOS", "Y", "DA", "DAS", "DO", "DOS", "VAN", "VON", "DER", "DI", "DU", "LE", "EL", "SAN", "SANTA"]);
const TITLES = new Set(["SR", "SRA", "SRTA", "DR", "DRA", "LIC", "ING", "PROF"]);
const SUFFIXES = new Set(["JR", "JUNIOR", "SR", "II", "III", "IV"]);
const EMPTY_LABELS = new Set(["N A", "NA", "DESCONOCIDO", "SIN NOMBRE", "NULL", "NONE"]);

/**
 * Convierte el valor a texto con la normalización utilizada por el módulo.
  */

/**
 * Normaliza los caracteres latinos utilizados por el comparador de nombres.
  */
const foldLatin = value => {
    return value.replace(/Æ/gu, "AE").replace(/Œ/gu, "OE").replace(/Ø/gu, "O").replace(/Ł/gu, "L").replace(/Ð/gu, "D").replace(/Þ/gu, "TH").replace(/ẞ|ß/gu, "SS").normalize("NFD").replace(/\p{M}/gu, "");
};

/** Normalización para mostrar y comparar; nunca se usa para reescribir el KYC. */
export const normalizeName = value => {
    const original = typeof value === "string" ? value.trim() : "";
    if (!original) {
        return "";
    }
    return foldLatin(original.replace(/Mª/giu, "MARIA").normalize("NFKC").toUpperCase().replace(/[\u2018\u2019\u02BC']/gu, "") // O'CONNOR -> OCONNOR
    .replace(/[\u2010-\u2015\-.,/\\()\[\]:;·]+/gu, " ")).replace(/[^A-Z ]/gu, " ").replace(/\s+/gu, " ").trim();
};

/**
 * Separa y clasifica las palabras del nombre para su comparación.
  */
const parseName = value => {
    const raw = typeof value === "string" ? value : "";
    const original = raw.trim();
    const base = {
        original,
        normalized: "",
        words: [],
        warnings: [],
        error: null
    };
    if (!original) {
        return {
            ...base,
            error: "missing_name"
        };
    }
    if (Array.from(raw).length > 180) {
        return {
            ...base,
            error: "invalid_name_length"
        };
    }
    if (/[\p{Cc}\p{Cf}]/u.test(raw)) {
        return {
            ...base,
            error: "invisible_or_control_characters"
        };
    }
    // Rechazar alfabetos ajenos y posibles homógrafos mezclados (A latina/А cirílica).
    const letters = Array.from(original).filter(char => /\p{L}/u.test(char));
    if (letters.some(char => !/\p{Script=Latin}/u.test(char))) {
        return {
            ...base,
            error: "unsupported_alphabet"
        };
    }
    if (/\p{N}/u.test(original)) {
        return {
            ...base,
            error: "unexpected_numbers"
        };
    }
    if (/[\p{S}]/u.test(original) && !/[ªº]/u.test(original)) {
        return {
            ...base,
            error: "unexpected_symbols"
        };
    }
    if (/[\p{S}]/u.test(original.replace(/[ªº]/gu, ""))) {
        return {
            ...base,
            error: "unexpected_symbols"
        };
    }
    const normalized = normalizeName(original);
    if (!normalized || EMPTY_LABELS.has(normalized)) {
        return {
            ...base,
            normalized,
            error: "missing_meaningful_name"
        };
    }
    const pieces = normalized.split(" ");
    const words = pieces.filter((word, i) => {
        if (PARTICLES.has(word)) {
            return false;
        }
        if (i === 0 && TITLES.has(word)) {
            return false;
        }
        return true;
    });
    if (!words.length) {
        return {
            ...base,
            normalized,
            error: "missing_meaningful_name"
        };
    }
    const warnings = [];
    if (pieces.length !== words.length) {
        warnings.push("particles_or_titles_normalized");
    }
    if (words.at(-1) && SUFFIXES.has(words.at(-1))) {
        warnings.push("possible_name_suffix");
    }
    return {
        ...base,
        normalized,
        words,
        warnings,
        error: null
    };
};

/** Distancia Damerau-Levenshtein limitada: transponer letras cuenta como errata. */
const editDistance = (first, second, maximum = 2) => {
    if (Math.abs(first.length - second.length) > maximum) {
        return maximum + 1;
    }
    const table = Array.from({
        length: first.length + 1
    }, () => new Array(second.length + 1).fill(0));
    for (let i = 0; i <= first.length; i++) {
        table[i][0] = i;
    }
    for (let j = 0; j <= second.length; j++) {
        table[0][j] = j;
    }
    for (let i = 1; i <= first.length; i++) {
        for (let j = 1; j <= second.length; j++) {
            const penalty = first[i - 1] === second[j - 1] ? 0 : 1;
            table[i][j] = Math.min(table[i - 1][j] + 1, table[i][j - 1] + 1, table[i - 1][j - 1] + penalty);
            if (i > 1 && j > 1 && first[i - 1] === second[j - 2] && first[i - 2] === second[j - 1]) {
                table[i][j] = Math.min(table[i][j], table[i - 2][j - 2] + 1);
            }
        }
    }
    return table[first.length][second.length];
};

/** Una única errata entre palabras completas nunca equivale a identidad confirmada. */
const minorWordDifference = (first, second) =>
    typeof first === "string" && typeof second === "string" &&
    /^[A-Z]{4,180}$/.test(first) && /^[A-Z]{4,180}$/.test(second) &&
    !SUFFIXES.has(first) && !SUFFIXES.has(second) && editDistance(first, second, 1) === 1;

// Variantes habituales de transcripción en español. Solo sugieren revisión.

/**
 * Obtiene la clave fonética usada como señal dentro de la comparación.
  */
const phoneticKey = word => {
    return word.replace(/H/g, "").replace(/V/g, "B").replace(/Z/g, "S").replace(/CE|CI/g, "SE").replace(/LL/g, "Y").replace(/QU/g, "K").replace(/GE|GI/g, "JE").replace(/X/g, "J");
};

/**
 * Clasifica la relación entre dos palabras según las reglas del comparador.
  */
const matchCategory = (a, b) => {
    if (a === b) {
        return "exact";
    }
    // MA. / Ma. se usa como abreviatura de MARIA en algunos registros.
    // Nunca se acepta automáticamente: una abreviatura puede ser ambigua.
    if (a === "MA" && b === "MARIA" || b === "MA" && a === "MARIA") {
        return "abbreviation";
    }
    if (a.length === 1 && b.startsWith(a) || b.length === 1 && a.startsWith(b)) {
        return "initial";
    }
    if (Math.min(a.length, b.length) >= 5 && editDistance(a, b, Math.min(a.length, b.length) >= 8 ? 2 : 1) <= (Math.min(a.length, b.length) >= 8 ? 2 : 1)) {
        return "spelling";
    }
    if (a.length >= 4 && b.length >= 4 && phoneticKey(a) === phoneticKey(b)) {
        return "phonetic";
    }
    return null;
};

// Emparejamiento sin reutilizar una misma palabra, incluso si está repetida.

/**
 * Relaciona palabras de ambos nombres para conservar sus coincidencias.
  */
const collectPairs = (left, right) => {
    const remainingLeft = left.map((word, index) => ({
        word,
        index
    }));
    const remainingRight = right.map((word, index) => ({
        word,
        index
    }));
    const pairs = [];
    for (const category of ["exact", "initial", "abbreviation", "spelling", "phonetic"]) {
        for (let i = remainingLeft.length - 1; i >= 0; i--) {
            const a = remainingLeft[i];
            const j = remainingRight.findIndex(b => matchCategory(a.word, b.word) === category);
            if (j === -1) {
                continue;
            }
            pairs.push({
                expected: a.word,
                received: remainingRight[j].word,
                category
            });
            remainingLeft.splice(i, 1);
            remainingRight.splice(j, 1);
        }
    }
    // Un apellido corto con una letra omitida puede tener el resto del nombre
    // completo y exacto. Registrar una posible errata, pero únicamente para REVIEW.
    // No ampliar esta regla a iniciales, varias diferencias o componentes ausentes.
    if (remainingLeft.length === 1 && remainingRight.length === 1 &&
        pairs.every(pair => pair.category === "exact") &&
        new Set(pairs.map(pair => pair.expected)).size >= 2 &&
        minorWordDifference(remainingLeft[0].word, remainingRight[0].word)) {
        pairs.push({
            expected: remainingLeft[0].word,
            received: remainingRight[0].word,
            category: "spelling"
        });
        remainingLeft.splice(0, 1);
        remainingRight.splice(0, 1);
    }
    return {
        pairs,
        missingTokens: remainingLeft.sort((a, b) => a.index - b.index).map(x => x.word),
        unexpectedTokens: remainingRight.sort((a, b) => a.index - b.index).map(x => x.word)
    };
};

/**
 * Un proveedor puede devolver palabras compuestas sin separación.
 * Solo son pistas para revisión. No las usamos en una aprobación automática.
 * Se limita a una palabra frente a dos, para reducir falsos positivos.
  */
const findJoinedWords = (missing, unexpected) => {
    const left = Array.from(missing);
    const right = Array.from(unexpected);
    const joins = [];

    /**
    * Incorpora las coincidencias de palabras al resultado de la comparación.
      */
    const absorb = (twoWords, singleWords, direction) => {
        for (let i = 0; i < twoWords.length; i++) {
            for (let j = i + 1; j < twoWords.length; j++) {
                const joined = twoWords[i] + twoWords[j];
                const found = singleWords.findIndex(word => word === joined);
                if (found === -1 || twoWords[i].length < 2 || twoWords[j].length < 2) {
                    continue;
                }
                joins.push({
                    parts: [twoWords[i], twoWords[j]],
                    joined: singleWords[found],
                    direction
                });
                twoWords.splice(j, 1);
                twoWords.splice(i, 1);
                singleWords.splice(found, 1);
                i = -1;
                break;
            }
            if (i === -1) {
                break;
            }
        }
    };
    absorb(left, right, "bank_joined");
    absorb(right, left, "kyc_joined");
    return {
        joins,
        remainingMissing: left,
        remainingUnexpected: right
    };
};

/**
 * Obtiene la puntuación que corresponde a la categoría de coincidencia.
  */
const scoreFor = (pairs, leftCount, rightCount) => {
    const weights = {
        exact: 1,
        spelling: 0.72,
        initial: 0.45,
        abbreviation: 0.55,
        phonetic: 0.58
    };
    return Math.min(99, Math.round(100 * pairs.reduce((n, pair) => n + weights[pair.category], 0) / Math.max(leftCount, rightCount, 1)));
};

/**
 * Compara los nombres y devuelve la decisión, puntuación y evidencias del algoritmo actual.
  */
export const compareNames = (expectedName, receivedName, options = {}) => {
    const expected = parseName(expectedName);
    const received = parseName(receivedName);
    const result = {
        match: false,
        decision: "no_match",
        score: 0,
        reason: "missing_name",
        expectedName: expected.normalized || null,
        receivedName: received.normalized || null,
        matchedTokens: [],
        missingTokens: [],
        unexpectedTokens: [],
        approximateMatches: [],
        joinedTokens: [],
        warnings: [],
        algorithmVersion: NAME_MATCH_VERSION
    };
    if (expected.error || received.error) {
        return {
            ...result,
            reason: expected.error || received.error
        };
    }
    const {
        pairs,
        missingTokens,
        unexpectedTokens
    } = collectPairs(expected.words, received.words);
    const exactPairs = pairs.filter(pair => pair.category === "exact");
    const approximateMatches = pairs.filter(pair => pair.category !== "exact");
    const joined = findJoinedWords(missingTokens, unexpectedTokens);
    const allExact = !missingTokens.length && !unexpectedTokens.length && !approximateMatches.length && expected.words.length === received.words.length;
    const warnings = Array.from(new Set(Array.from(expected.warnings).concat(Array.from(received.warnings))));
    const details = {
        ...result,
        score: scoreFor(pairs, expected.words.length, received.words.length),
        matchedTokens: exactPairs.map(pair => pair.expected),
        missingTokens,
        unexpectedTokens,
        approximateMatches,
        joinedTokens: joined.joins,
        warnings
    };

    // Un nombre de una sola palabra no prueba identidad bancaria.
    if (expected.words.length < 2 || received.words.length < 2) {
        return {
            ...details,
            decision: "review",
            reason: "insufficient_full_name"
        };
    }
    if (allExact) {
        const ordered = expected.words.join("|") === received.words.join("|");
        return {
            ...details,
            match: true,
            decision: "match",
            score: 100,
            reason: ordered ? "exact_match" : "same_words_different_order"
        };
    }

    // Las palabras comunes no bastan cuando ambas personas tienen datos
    // sustantivos distintos; compartir apellidos familiares tampoco basta.
    if (joined.remainingMissing.some(w => w.length > 1) && joined.remainingUnexpected.some(w => w.length > 1)) {
        return {
            ...details,
            reason: "conflicting_name_parts"
        };
    }
    if (exactPairs.length < 2 && !(joined.joins.length && exactPairs.length >= 1)) {
        return {
            ...details,
            reason: "insufficient_shared_name"
        };
    }

    // Si los apellidos del KYC están disponibles, mostrar información
    // específica para auditoría; no inferir apellidos por la posición bancaria.
    const surnames = [options?.identity?.apellidoPaterno, options?.identity?.apellidoMaterno].map(surname => normalizeName(surname)).filter(Boolean);
    const surnameMatches = surnames.filter(surname => received.words.includes(surname));
    const reason = joined.joins.length ? "joined_words_require_review" : approximateMatches.some(pair => pair.category === "abbreviation") ? "abbreviation_requires_review" : approximateMatches.some(pair => pair.category === "initial") ? "initials_require_review" : approximateMatches.some(pair => pair.category === "spelling") ? "possible_spelling_difference" : approximateMatches.some(pair => pair.category === "phonetic") ? "phonetic_variant_requires_review" : "incomplete_name_requires_review";
    return {
        ...details,
        decision: "review",
        reason,
        ...(surnames.length ? {
            surnameMatches
        } : {})
    };
};


/**
 * Señal estricta para corroboración de una errata: debe derivarse de compareNames
 * ejecutado en el servidor sobre los datos actuales. No autoriza movimientos,
 * no cambia el KYC y nunca supone coincidencia de los demás identificadores.
 */
export const isMinorNameDifference = comparison => {
    if (comparison?.algorithmVersion !== NAME_MATCH_VERSION || comparison.decision !== "review" ||
        comparison.reason !== "possible_spelling_difference" || comparison.match !== false ||
        !Array.isArray(comparison.approximateMatches) || comparison.approximateMatches.length !== 1 ||
        !Array.isArray(comparison.matchedTokens) || comparison.matchedTokens.length < 2 ||
        new Set(comparison.matchedTokens).size !== comparison.matchedTokens.length ||
        !Array.isArray(comparison.missingTokens) || comparison.missingTokens.length !== 0 ||
        !Array.isArray(comparison.unexpectedTokens) || comparison.unexpectedTokens.length !== 0 ||
        !Array.isArray(comparison.joinedTokens) || comparison.joinedTokens.length !== 0 ||
        !Array.isArray(comparison.warnings) || comparison.warnings.includes("possible_name_suffix")) return false;
    const [difference] = comparison.approximateMatches;
    if (difference?.category !== "spelling" || !minorWordDifference(difference.expected, difference.received)) return false;
    // Exigir exactamente las palabras completas descritas por la comparación y
    // descartar ambigüedad de repeticiones. Conserva el orden flexible heredado.
    const expected = parseName(comparison.expectedName);
    const received = parseName(comparison.receivedName);
    if (expected.error || received.error) return false;
    const sameWords = (actual, wanted) => actual.length === wanted.length &&
        new Set(actual).size === actual.length && [...actual].sort().join("|") === [...wanted].sort().join("|");
    return sameWords(expected.words, [...comparison.matchedTokens, difference.expected]) &&
        sameWords(received.words, [...comparison.matchedTokens, difference.received]);
};