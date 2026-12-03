/**
 * Escenarios de entrada para evaluar el motor real de PerfectFlow.
 * Los valores SOLO son datos de prueba: nunca son decisiones, reglas,
 * respuestas del proveedor ni configuraciones editables de Backoffice.
 */
export const defaultRiskSample = () => ({
    withdrawalAmount: 1000,
    deposits: 5000,
    depositsCount: 1,
    pendingWithdrawals: 0,
    approvedWithdrawals: 0,
    paidWithdrawals: 0,
    unknownWithdrawals: 0,
    sharedPlayers: 1,
    clabeSelected: true,
    recentRequests: 1,
    historicalApprovedCount: 0,
    historicalPaidCount: 0,
    historicalMedian: 0,
    recentDepositsCount: 1,
    recentDepositTotal: 5000,
    minutesSinceDeposit: 60,
    trustedRfcAvailable: false,
    sharedRfcProfiles: 0,
    sharedDeviceAvailable: false,
    sharedDeviceProfiles: 0,
    sharedIpAvailable: false,
    sharedIpProfiles: 0,
    sharedMacAvailable: false,
    sharedMacProfiles: 0,
    accountHasApprovedWithdrawal: false,
    accountHasPaidWithdrawal: false,
    accountApprovedMaximum: 0,
    approvedRules: [],
    previousApprovalAmount: 0,
});

/** Campos del contrato sample de la API (incluidas las reglas de coincidencia). */
export const riskFieldGroups = [
    {
        label: "Importes e historial de retiros",
        fields: [
            ["withdrawalAmount", "Retiro solicitado (MXN)", "number"],
            ["deposits", "Depósitos acumulados (MXN)", "number"],
            ["depositsCount", "Depósitos distintos", "integer"],
            ["pendingWithdrawals", "Retiros pendientes (MXN)", "number"],
            ["approvedWithdrawals", "Retiros aprobados (MXN)", "number"],
            ["paidWithdrawals", "Retiros pagados (compatibilidad anterior)", "number"],
            ["unknownWithdrawals", "Retiros sin importe", "integer"],
            ["historicalApprovedCount", "Aprobaciones anteriores", "integer"],
            ["historicalPaidCount", "Pagos anteriores (compatibilidad anterior)", "integer"],
            ["historicalMedian", "Mediana histórica de retiros (MXN)", "number"],
        ],
    },
    {
        label: "Identidad y cuenta",
        fields: [
            ["clabeSelected", "CLABE seleccionada", "boolean"],
            ["sharedPlayers", "Usuarios con la misma CLABE", "integer"],
            ["trustedRfcAvailable", "RFC recibido con evidencia", "boolean"],
            ["sharedRfcProfiles", "Otros perfiles con el RFC", "integer"],
            ["accountHasApprovedWithdrawal", "Cuenta con retiro aprobado", "boolean"],
            ["accountHasPaidWithdrawal", "Cuenta con retiro pagado (compatibilidad anterior)", "boolean"],
            ["accountApprovedMaximum", "Mayor importe aprobado (MXN)", "number"],
        ],
    },
    {
        label: "Señales opcionales de registro y juego",
        fields: [
            ["sharedDeviceAvailable", "Identificador de dispositivo disponible", "boolean"],
            ["sharedDeviceProfiles", "Otros perfiles con el identificador", "integer"],
            ["sharedIpAvailable", "IP disponible", "boolean"],
            ["sharedIpProfiles", "Otros perfiles con la IP", "integer"],
            ["sharedMacAvailable", "MAC declarada disponible", "boolean"],
            ["sharedMacProfiles", "Otros perfiles con la MAC", "integer"],
        ],
    },
    {
        label: "Velocidad y autorizaciones de ejemplo",
        fields: [
            ["recentRequests", "Solicitudes recientes de retiro", "integer"],
            ["recentDepositsCount", "Depósitos recientes", "integer"],
            ["recentDepositTotal", "Importe depósitos recientes (MXN)", "number"],
            ["minutesSinceDeposit", "Minutos desde depósito (vacío: desconocido)", "optionalNumber"],
            ["previousApprovalAmount", "Importe autorización previa (MXN)", "number"],
            ["approvedRules", "Códigos de reglas autorizadas (separados por coma)", "codes"],
        ],
    },
];

/** Convierte campos de pantalla en el contrato que valida PerfectFlow API. */
export const parseRiskSample = (raw) => {
    const sample = {};
    for (const group of riskFieldGroups) {
        for (const [key, label, type] of group.fields) {
            const value = raw[key];
            if (type === "boolean") {
                sample[key] = value === true || value === "true";
                continue;
            }
            if (type === "codes") {
                sample[key] = String(value || "").split(",").map(code => code.trim()).filter(Boolean);
                continue;
            }
            if (type === "optionalNumber" && (value === "" || value == null)) {
                sample[key] = null;
                continue;
            }
            if (value === "" || value === null || value === undefined || !Number.isFinite(Number(value))) {
                throw new Error("Introduce un valor numérico válido en: " + label);
            }
            const number = Number(value);
            if (number < 0 || (type === "integer" && !Number.isInteger(number))) {
                throw new Error("Introduce un número válido no negativo en: " + label);
            }
            sample[key] = number;
        }
    }
    return sample;
};
