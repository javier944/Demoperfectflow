// Etiquetas reservadas para evidencia histórica no productiva. Nunca convierten
// datos de prueba en evidencia real por cambiar de entorno o activar una bandera.
export const isNonProductionEvidenceSource = value => {
    const label = typeof value === "string" ? value.trim().normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[\s.:-]+/g, "_") : "";
    return /^(?:demo|sandbox|test|mock|fake|simulation|simulated|simulacion|simulado|prueba)(?:_|$)/.test(label) ||
        ["processor_simulated", "isolated_test", "synthetic", "simulated_evidence"].includes(label);
};

export const isNonProductionKycReference = value => {
    const label = typeof value === "string" ? value.trim().normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[\s.:-]+/g, "_") : "";
    return isNonProductionEvidenceSource(value) ||
        /^kyc_(?:demo|sandbox|test|mock|fake|simulation|simulated|simulacion|simulado|prueba)(?:_|$)/.test(label);
};

export const hasNonProductionKyc = profile => isNonProductionEvidenceSource(profile?.kycProvider) ||
    isNonProductionKycReference(profile?.kycReferenceId);

// El conector STP instalado utiliza exclusivamente URLs de pruebas. Su historial
// permanece consultable, pero no se presenta como evidencia bancaria real.
export const isHistoricalNonProductionBank = verification => Boolean(verification && (
    isNonProductionEvidenceSource(verification.source) ||
    verification.bankProvider === "stp"
));
