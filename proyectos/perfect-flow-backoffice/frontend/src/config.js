/** Las solicitudes usan el origen del panel salvo que se configure un backend público. */
export const API_URL = String(globalThis.window?.BACKOFFICE_API_URL || "")
    .replace(/\/+$/, "");
export const MENU_ITEMS = [
    {
        text: "Resumen",
        items: [
            {
                text: "Dashboard",
                page: "dashboard",
                roles: [
                    "superadmin",
                    "admin",
                    "moderator",
                    "user",
                    "auditor",
                    "marketing",
                    "systems",
                ],
            },
        ],
    },
    {
        text: "Operaciones",
        items: [
            {
                text: "Clientes",
                page: "clients",
                roles: ["superadmin", "admin", "moderator", "user", "auditor", "systems"],
            },
            {
                text: "Depósitos",
                page: "deposits",
                roles: ["superadmin", "admin", "moderator", "user", "auditor", "systems"],
            },
            {
                text: "Validaciones",
                page: "validations",
                roles: ["superadmin", "admin", "moderator", "auditor", "systems"],
            },
            {
                text: "Cuentas bancarias",
                page: "accounts",
                roles: ["superadmin", "admin", "moderator", "auditor"],
            },
            {
                text: "Retiros",
                page: "withdrawals",
                roles: ["superadmin", "admin", "moderator", "user", "auditor", "systems"],
            },
            {
                text: "CLABEs compartidas",
                page: "shared-clabes",
                roles: ["superadmin", "admin", "moderator", "auditor"],
            },
        ],
    },
    {
        text: "Reportes",
        items: [
            {
                text: "Reporte diario",
                page: "daily",
                roles: ["superadmin", "admin", "moderator", "user", "auditor"],
            },
            {
                text: "Verificaciones manuales",
                page: "manual_verifications",
                roles: ["admin", "moderator", "auditor", "superadmin"],
            },
            {
                text: "Actividad por cliente",
                page: "activity_by_client",
                roles: ["admin", "moderator", "auditor", "superadmin"],
            },
            {
                text: "Facturación",
                page: "billing",
                roles: ["superadmin", "admin", "moderator", "auditor"],
            },
            {
                text: "Estado de cuenta",
                page: "billing-account",
                roles: ["superadmin", "admin", "moderator", "auditor"],
            },
        ],
    },
    {
        text: "Administración",
        items: [
            {
                text: "Procesadores",
                page: "processors",
                roles: ["superadmin", "admin", "moderator", "auditor"],
            },
            {
                text: "Usuarios",
                page: "users",
                roles: ["superadmin", "admin"],
            },
            {
                text: "Auditoría",
                page: "audit",
                roles: ["superadmin", "admin", "auditor"],
            },
        ],
    },
];
MENU_ITEMS.push({
    text: "Supervisión",
    items: [
        {
            text: "Bloqueos de CLABE",
            page: "account-controls",
            roles: ["admin", "superadmin", "auditor"],
        },
        {
            text: "Acciones del cliente",
            page: "merchant-actions",
            roles: ["admin", "superadmin", "auditor"],
        },
    ],
});
MENU_ITEMS.push({
    text: "Riesgo",
    items: [
        {
            text: "Reglas de riesgo",
            page: "risk-rules",
            roles: ["admin", "superadmin", "auditor", "moderator"],
        },
    ],
});

MENU_ITEMS.push({ text: "PLD", items: [{ text: "Expedientes", page: "pld", roles: ["admin", "superadmin", "auditor"] }] });
