export const ROLES = {
    SUPERADMIN: "superadmin",
    ADMIN: "admin",
    MODERATOR: "moderator",
    USER: "user",
    AUDITOR: "auditor",
    MARKETING: "marketing",
    SYSTEMS: "systems"
};
export const ALL_ROLES = Object.values(ROLES);
export const REPORT_ROLES = [
    ROLES.SUPERADMIN,
    ROLES.ADMIN,
    ROLES.MODERATOR,
    ROLES.USER,
    ROLES.AUDITOR,
    ROLES.MARKETING,
    ROLES.SYSTEMS,
];
export const FINANCE_ROLES = [ROLES.SUPERADMIN, ROLES.ADMIN, ROLES.MODERATOR, ROLES.AUDITOR];
export const DECISION_ROLES = [ROLES.SUPERADMIN, ROLES.ADMIN, ROLES.MODERATOR];
