import MerchantAction from "../models/MerchantAction.js";
/** Guarda una acción una sola vez, dentro de la transacción que modifica su entidad. */
export const recordMerchantAction = async (data, session) => {
    await MerchantAction.updateOne({
        actionId: data.actionId
    }, {
        $setOnInsert: data
    }, {
        upsert: true,
        session,
        runValidators: true
    });
};

/** Consulta paginada de acciones; clientId procede del alcance autenticado, no del navegador. */
export const listMerchantActions = async (clientId, query) => {
    const page = Number(query.page || 1);
    if (!Number.isInteger(page) || page < 1 || page > 10000) {
        const error = new Error("Selecciona una página válida.");
        error.status = 400;
        error.code = "INVALID_PAGE";
        throw error;
    }
    const filter = {
        clientId
    };
    for (const key of ["action", "websiteUsernameId", "operator", "entityType"]) {
        if (query[key] === undefined) continue;
        if (typeof query[key] !== "string" || query[key].length > 128) {
            const error = new Error("Revisa los filtros del reporte.");
            error.status = 400;
            error.code = "INVALID_FILTER";
            throw error;
        }
        if (query[key].trim()) filter[key] = query[key].trim();
    }
    if (query.startDate || query.endDate) {
        filter.createdAt = {};
        for (const key of ["startDate", "endDate"]) {
            if (!query[key]) continue;
            if (!/^\d{4}-\d{2}-\d{2}$/.test(query[key])) {
                const error = new Error("Selecciona fechas válidas para el reporte.");
                error.status = 400;
                error.code = "INVALID_DATE";
                throw error;
            }
            const parsed = new Date(query[key] + "T00:00:00Z");
            if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== query[key]) {
                const error = new Error("Selecciona una fecha que exista en el calendario.");
                error.status = 400;
                error.code = "INVALID_DATE";
                throw error;
            }
            const suffix = key === "startDate" ? "T00:00:00.000-06:00" : "T23:59:59.999-06:00";
            filter.createdAt[key === "startDate" ? "$gte" : "$lte"] = new Date(query[key] + suffix);
        }
    }
    if (query.startDate && query.endDate && query.startDate > query.endDate) {
        const error = new Error("La fecha inicial no puede ser posterior a la final.");
        error.status = 400;
        error.code = "INVALID_DATE";
        throw error;
    }
    const rows = await MerchantAction.find(filter).sort({
        createdAt: -1,
        _id: -1
    }).skip((page - 1) * 25).limit(25).lean();
    const totals = await MerchantAction.aggregate([{
        $match: filter
    }, {
        $group: {
            _id: "$action",
            count: {
                $sum: 1
            }
        }
    }]);
    return {
        rows,
        page,
        limit: 25,
        total: await MerchantAction.countDocuments(filter),
        totals
    };
};
