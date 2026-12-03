/** URL pública del backend y permisos del menú; configuración común a todas las páginas. */
export const API_URL = String(globalThis.window?.ENTERPRISE_API_URL || globalThis.window?.BACKOFFICE_API_URL || globalThis.window?.location?.origin || "")
    .replace(/\/+$/, "");
export const MENU_ITEMS = [
    {
        text: "Resumen",
        items: [
            {
                text: "Dashboard",
                page: "dashboard",
                roles: ["admin", "moderator", "user", "auditor", "marketing", "systems"],
            },
        ],
    },
    {
        text: "Operaciones",
        items: [
            {
                text: "Clientes",
                page: "clients",
                roles: ["admin", "moderator", "user", "auditor", "systems"],
            },
            {
                text: "Depósitos",
                page: "deposits",
                roles: ["admin", "moderator", "user", "auditor", "systems"],
            },
            {
                text: "Validaciones",
                page: "validations",
                roles: ["admin", "moderator", "auditor", "systems"],
            },
            {
                text: "Cuentas bancarias",
                page: "accounts",
                roles: ["admin", "moderator", "auditor"],
            },
            {
                text: "Retiros",
                page: "withdrawals",
                roles: ["admin", "moderator", "user", "auditor", "systems"],
            },
            {
                text: "CLABEs compartidas",
                page: "shared-clabes",
                roles: ["admin", "moderator", "auditor"],
            },
        ],
    },
    {
        text: "Reportes",
        items: [
            {
                text: "Resumen por clientId",
                page: "clients-summary",
                roles: ["admin", "moderator", "auditor"],
            },
            {
                text: "Resumen de facturación",
                page: "billing-summary",
                roles: ["admin", "moderator", "auditor"],
            },
            {
                text: "Reporte diario",
                page: "daily",
                roles: ["admin", "moderator", "user", "auditor"],
            },
            {
                text: "Verificaciones manuales",
                page: "manual_verifications",
                roles: ["admin", "moderator", "auditor"],
            },
            {
                text: "Actividad por cliente",
                page: "activity_by_client",
                roles: ["admin", "moderator", "auditor"],
            },
            {
                text: "Facturación",
                page: "billing",
                roles: ["admin", "moderator", "auditor"],
            },
        ],
    },
    {
        text: "Administración",
        items: [
            {
                text: "Leads landing",
                page: "leads",
                roles: ["admin", "moderator", "marketing", "auditor"],
            },
            {
                text: "Acceso documentación",
                page: "portal-access",
                roles: ["admin", "moderator", "auditor"],
            },
            {
                text: "Empresas",
                page: "companies",
                roles: ["admin", "moderator", "auditor"],
            },
            {
                text: "Proveedores",
                page: "validation-providers",
                roles: ["admin", "auditor", "systems"],
            },
            {
                text: "Procesadores autorizados",
                page: "processors",
                roles: ["admin", "moderator", "auditor"],
            },
            {
                text: "Aprovisionamiento",
                page: "provisioning",
                roles: ["admin", "moderator", "auditor"],
            },
            {
                text: "Demo",
                page: "demo-installation",
                roles: ["admin"],
            },
            {
                text: "Usuarios",
                page: "users",
                roles: ["admin"],
            },
            {
                text: "Auditoría",
                page: "audit",
                roles: ["admin", "auditor"],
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
        {
            text: "Errores API",
            page: "api-errors",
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
