import { randomBytes } from "node:crypto";

const groups = {
    infrastructure: [["perfect-flow-api", "PERFECT_FLOW_INFRASTRUCTURE_SECRET"], ["perfect-flow-enterprise/backend", "PERFECT_FLOW_INFRASTRUCTURE_SECRET"]],
    billing: [["perfect-flow-api", "PERFECT_FLOW_COMMERCIAL_BILLING_SECRET"]],
    reporting: [["perfect-flow-enterprise/backend", "ENTERPRISE_REPORTING_SECRET"]],
    enterpriseJwt: [["perfect-flow-enterprise/backend", "ENTERPRISE_JWT_SECRET"]],
    enterpriseEncryption: [["perfect-flow-enterprise/backend", "ENTERPRISE_SECRETS_MASTER_KEY"]],
    enterpriseMfa: [["perfect-flow-enterprise/backend", "MFA_ENCRYPTION_KEY"]]
};

/** Genera valores nuevos sin leer, guardar, activar ni reemplazar credenciales existentes. */
export const generateInfrastructureSecrets = (environment, purpose) => {
    if (!["development", "production"].includes(environment) ||
        typeof purpose !== "string" || (purpose !== "all" && !Object.hasOwn(groups, purpose))) {
        throw Object.assign(new Error("Selecciona un entorno y un grupo de secretos válidos."), {
            status: 400,
            code: "INVALID_SECRET_SELECTION"
        });
    }
    const selected = purpose === "all" ? Object.keys(groups) : [purpose];
    const projects = {};
    for (const group of selected) {
        const secret = randomBytes(32).toString("hex");
        for (const [project, variable] of groups[group]) {
            projects[project] ||= {};
            projects[project][variable] = secret;
        }
    }
    return { environment, purpose, projects };
};
