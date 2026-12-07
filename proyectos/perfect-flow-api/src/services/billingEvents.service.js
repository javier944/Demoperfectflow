import BillingEvent from "../models/BillingEvent.js";
import { getDateTimeParts } from "../utils/dateTime.js";

/**
 * Registra un servicio una sola vez por clave comercial dentro del comercio.
 * Los reintentos concurrentes recuperan el mismo evento. No autoriza cuentas ni cobra dinero.
  */
export const recordBillingEvent = async (values, mongoSession = null) => {
    const now = getDateTimeParts();
    const date = values.date || values.createdDate || now.date;
    const time = values.time || values.createdTime || now.time;
    const filter = {
        clientId: values.clientId,
        billingKey: values.billingKey
    };
    try {
        return await BillingEvent.findOneAndUpdate(filter, {
            $setOnInsert: {
                ...values,
                date,
                time,
                createdDate: date,
                createdTime: time,
                quantity: 1,
                status: values.status || "billable"
            }
        }, Object.assign({}, {
            upsert: true,
            new: true,
            runValidators: true
        }, mongoSession ? {
            session: mongoSession
        } : {}));
    } catch (error) {
        if (error.code !== 11000 || mongoSession) {
            throw error;
        }
        // Una inserción concurrente puede ganar la carrera del upsert.
        const existing = await BillingEvent.findOne(filter);
        if (!existing) {
            throw error;
        }
        return existing;
    }
};
