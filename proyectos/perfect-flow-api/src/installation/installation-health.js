import { listServiceChecks, checkService } from "./service-health.js";

/** Cada servicio se evalúa por separado: una caída nunca implica que haya que regenerar una clave. */
export async function inspectConnections() {
    const reporter = process.env.PF_CHECK_REPORTING_SECRET;
    const individual = process.env.PF_CHECK_CLIENT_BRIDGE_SECRET;
    const client = process.env.PF_CHECK_CLIENT_ID;
    const services = listServiceChecks();
    if (reporter)
        Object.assign(services.enterprise, {
            path: "/internal/commercial/connection",
            headers: { "X-Enterprise-Reporting-Secret": reporter },
            valid: (data) => data.code === "BRIDGE_CONFIRMED",
        });
    if (individual && client)
        Object.assign(services.backoffice, {
            path: "/internal/enterprise/connection?clientId=" + encodeURIComponent(client),
            headers: { "X-Backoffice-Secret": individual },
            valid: (data) => data.code === "BRIDGE_CONFIRMED",
        });
    const results = await Promise.all(
        Object.entries(services).map(async ([name, service]) => {
            try {
                await checkService(name, service);
                return [
                    name,
                    service.headers
                        ? "conexión autenticada comprobada"
                        : "salud HTTP comprobada",
                ];
            } catch (error) {
                const status = /HTTP (\d{3})/.exec(error.message)?.[1];
                return [
                    name,
                    status ? "comprobación rechazada · HTTP " + status : "conexión no confirmada",
                ];
            }
        }),
    );
    return Object.fromEntries(results);
}
