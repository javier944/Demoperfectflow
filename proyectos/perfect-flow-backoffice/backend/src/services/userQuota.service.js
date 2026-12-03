import AdminUser from "../models/AdminUser.js";
import MerchantUserQuotaMutex from "../models/MerchantUserQuotaMutex.js";
/** Serializa las altas y activaciones de usuarios para respetar el cupo del comercio. */
import { randomUUID } from "node:crypto";
import { getUserLimit } from "./enterpriseCommercial.service.js";

/**
 * Comprueba si la funcionalidad está habilitada por la configuración.
 */
const enabled = () => {
    return process.env.BACKOFFICE_ENFORCE_ENTERPRISE_USER_LIMIT === "true";
};

/**
 * Cuenta los usuarios activos en la base administrativa.
 */
const currentActiveCount = () => {
    return AdminUser.countDocuments({
        active: true
    });
};

/**
 * Calcula usuarios activos, límite configurado y disponibilidad para nuevas altas.
 */
export const describeUserQuota = async () => {
    const activeUsers = await currentActiveCount();
    if (!enabled()) {
        return {
            activeUsers,
            maxActiveUsers: null,
            enforcementEnabled: false
        };
    }
    const {
        maxActiveUsers
    } = await getUserLimit();
    return {
        activeUsers,
        maxActiveUsers,
        enforcementEnabled: true,
        available: maxActiveUsers === null ? null : Math.max(0, maxActiveUsers - activeUsers)
    };
};

/**
 * Espera el intervalo indicado antes de continuar el proceso.
 */
const wait = milliseconds => {
    return new Promise(resolve => setTimeout(resolve, milliseconds));
};

/** Serializa altas y reactivaciones incluso con varias instancias del Backoffice. */
export const withUserQuota = async operation => {
    if (!enabled()) {
        return operation();
    }
    const collection = MerchantUserQuotaMutex;
    const tenant = String(process.env.BACKOFFICE_CLIENT_ID);
    const token = randomUUID();
    let locked = false;
    for (let tries = 0; tries < 25; tries++) {
        const now = new Date();
        try {
            const result = await collection.findOneAndUpdate(
                {
                    _id: tenant,
                    $or: [
                        {
                            leaseUntil: {
                                $lte: now
                            }
                        },
                        {
                            leaseUntil: {
                                $exists: false
                            }
                        },
                    ]
                },
                {
                    $set: {
                        leaseUntil: new Date(now.getTime() + 20000),
                        token
                    }
                },
                {
                    upsert: true,
                    returnDocument: "after"
                },
            ).lean();
            if (result?.token === token) {
                locked = true;
                break;
            }
        } catch (error) {
            if (error.code !== 11000) {
                throw error;
            }
        }
        await wait(100);
    }
    if (!locked) {
        const userQuotaBusyError = new Error("Otra operación de usuarios está en proceso. Inténtalo nuevamente.");
        userQuotaBusyError.status = 503;
        userQuotaBusyError.code = "USER_QUOTA_BUSY";
        throw userQuotaBusyError;
    }
    try {
        const {
            maxActiveUsers
        } = await getUserLimit();
        const count = await currentActiveCount();
        if (maxActiveUsers !== null && count >= maxActiveUsers) {
            const userQuotaReachedError = new Error(`Se alcanzó el máximo de ${maxActiveUsers} usuarios activos configurado en Enterprise.`);
            userQuotaReachedError.status = 409;
            userQuotaReachedError.code = "USER_QUOTA_REACHED";
            throw userQuotaReachedError;
        }
        return await operation();
    } finally {
        await collection.updateOne(
            {
                _id: tenant,
                token
            },
            {
                $set: {
                    leaseUntil: new Date(0)
                },
                $unset: {
                    token: ""
                }
            },
        );
    }
};
