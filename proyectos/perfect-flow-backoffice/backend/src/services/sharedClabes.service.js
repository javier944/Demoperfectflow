import WithdrawalProfile from "../models/source/WithdrawalProfile.js";
/** Agrupa depósitos por CLABE y jugador para detectar cuentas compartidas sin alterar la elegibilidad. */

import { parsePagination } from "./reports.service.js";
import { summarizeSharedClabeHours } from "./sharedClabeHours.service.js";
import { validateReportDateRange } from "../utils/ReportDateRange.js";

/**
 * Consulta coincidencias de CLABE entre registros del alcance autorizado.
 */
export const getSharedClabesAnalysis = async (query, role) => {
    const startDate = String(query.startDate ?? "").trim();
    const endDate = String(query.endDate ?? "").trim();
    const requestedClientId = String(query.clientId ?? "").trim();
    const tenantClientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
    // En el backoffice de un cliente nunca se permiten datos de otra empresa.
    if (!tenantClientId) {
        const tenantNotConfiguredError = new Error("Configura BACKOFFICE_CLIENT_ID en este despliegue del comercio.");
        tenantNotConfiguredError.status = 503;
        tenantNotConfiguredError.code = "TENANT_NOT_CONFIGURED";
        throw tenantNotConfiguredError;
    }
    if (requestedClientId && requestedClientId !== tenantClientId) {
        const clientScopeForbiddenError = new Error("No puedes consultar otro comercio.");
        clientScopeForbiddenError.status = 403;
        clientScopeForbiddenError.code = "CLIENT_SCOPE_FORBIDDEN";
        throw clientScopeForbiddenError;
    }
    const clientId = tenantClientId;
    validateReportDateRange(startDate, endDate);
    if (clientId && !/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
        const invalidClientError = new Error("El clientId es inválido.");
        invalidClientError.status = 400;
        invalidClientError.code = "INVALID_CLIENT";
        throw invalidClientError;
    }
    const {
        page,
        limit
    } = parsePagination(query);
    const filter = {
        "accounts.clabe": {
            $type: "string"
        }
    };
    if (clientId) {
        filter.clientId = clientId;
    }
    const pipeline = [
        {
            $match: filter
        },
        {
            $unwind: "$accounts"
        },
        {
            $match: {
                "accounts.clabe": {
                    $regex: "^[0-9]{18}$"
                },
                $or: [
                    {
                        "accounts.verifiedDate": {
                            $gte: startDate,
                            $lte: endDate
                        }
                    },
                    {
                        "accounts.verifiedDate": null,
                        createdAt: {
                            $gte: new Date(`${startDate}T00:00:00Z`),
                            $lt: new Date(Date.parse(`${endDate}T00:00:00Z`) + 86400000)
                        }
                    },
                ]
            }
        },
        {
            $group: {
                _id: "$accounts.clabe",
                occurrences: {
                    $sum: 1
                },
                owners: {
                    $addToSet: {
                        clientId: "$clientId",
                        websiteUsernameId: "$websiteUsernameId",
                        customerName: "$customerName"
                    }
                },
                accountStatuses: {
                    $addToSet: "$accounts.verificationStatus"
                },
                processors: {
                    $addToSet: "$accounts.paymentProcessor"
                },
                verifiedObservations: {
                    $addToSet: {
                        clientId: "$clientId",
                        websiteUsernameId: "$websiteUsernameId",
                        verifiedDate: "$accounts.verifiedDate",
                        verifiedTime: "$accounts.verifiedTime"
                    }
                }
            }
        },
        {
            $addFields: {
                playerCount: {
                    $size: "$owners"
                }
            }
        },
        {
            $match: {
                playerCount: {
                    $gt: 1
                }
            }
        },
        {
            $sort: {
                playerCount: -1,
                _id: 1
            }
        },
        {
            $facet: {
                summary: [
                    {
                        $group: {
                            _id: null,
                            sharedClabeCount: {
                                $sum: 1
                            },
                            affectedPlayers: {
                                $sum: "$playerCount"
                            }
                        }
                    },
                ],
                rows: [
                    {
                        $skip: (page - 1) * limit
                    },
                    {
                        $limit: limit
                    },
                ]
            }
        },
    ];
    const [result] = await WithdrawalProfile.aggregate(pipeline, {
        maxTimeMS: 20000,
        allowDiskUse: true
    }).exec();
    const showFullClabe = ["superadmin", "admin", "moderator"].includes(role);
    const rows = (result?.rows || []).map(item => ({
        clabe: showFullClabe ? item._id : `**************${item._id.slice(-4)}`,
        playerCount: item.playerCount,
        occurrences: item.occurrences,
        owners: item.owners,
        accountStatuses: item.accountStatuses,
        processors: item.processors,
        ...summarizeSharedClabeHours(item.verifiedObservations)
    }));
    return {
        page,
        limit,
        clientId: clientId || null,
        startDate,
        endDate,
        summary: result?.summary?.[0] || {
            sharedClabeCount: 0,
            affectedPlayers: 0
        },
        rows
    };
};
