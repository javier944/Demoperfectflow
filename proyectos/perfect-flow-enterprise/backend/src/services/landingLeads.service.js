import { landingConnection } from "../database/connections.js";
import { reportSourceReady } from "./reportAccess.service.js";
import LandingLead from "../models/LandingLead.js";
/** Consulta contactos de Landing con proyección limitada y rango de fechas; no escribe en esa base. */

import { validateReportDateRange } from "../utils/ReportDateRange.js";

/** Solo lectura. El rol se comprueba antes en las rutas de Enterprise. */
export async function findLandingLeads(query, {
    exportMode = false
} = {}) {
    const {
        startDate,
        endDate
    } = validateReportDateRange(query.startDate, query.endDate);
    const page = exportMode ? 1 : Math.max(1, Math.min(10000, Number(query.page) || 1));
    const limit = exportMode ? 2000 : Math.max(1, Math.min(100, Number(query.limit) || 30));
    const filter = {
        createdAt: {
            $gte: new Date(`${startDate}T00:00:00Z`),
            $lt: new Date(Date.parse(`${endDate}T00:00:00Z`) + 86400000)
        }
    };
    if (!reportSourceReady(landingConnection)) {
        const leadsConnectionRequiredError = new Error("La fuente de contactos de la landing no está disponible. Verifica LANDING_READONLY_MONGO_URI.");
        leadsConnectionRequiredError.status = 503;
        leadsConnectionRequiredError.code = "LEADS_CONNECTION_REQUIRED";
        throw leadsConnectionRequiredError;
    }
    const leads = LandingLead;
    const [rows, total] = await Promise.all([
        leads.find(
            filter,
            {
                name: 1,
                email: 1,
                mobile: 1,
                message: 1,
                createdAt: 1
            },
            {},
        ).lean().sort({
            createdAt: -1
        }).skip((page - 1) * limit).limit(limit).exec(),
        leads.countDocuments(filter),
    ]);
    return {
        rows: rows.map(({
            _id,
            ...data
        }) => ({
            ...data,
            _id: String(_id)
        })),
        total,
        page,
        limit
    };
}
