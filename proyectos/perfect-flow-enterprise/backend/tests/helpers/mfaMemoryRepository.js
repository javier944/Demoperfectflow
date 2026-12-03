/** Repositorio SOLO para pruebas: simula consultas/transacciones. No demuestra garantías de MongoDB. */
import AdminUser from "../../src/models/AdminUser.js";
import AdminAuditLog from "../../src/models/AdminAuditLog.js";
import MfaEnrollment from "../../src/models/MfaEnrollment.js";
export const memoryRepository = () => {
    const state = {
        users: [],
        enrollments: [],
        audit: [],
        auditFails: false,
    };
    let tail = Promise.resolve();
    const clone = (value) => structuredClone(value);
    const matches = (row, filter) =>
        Object.entries(filter).every(([key, value]) => {
            if (value && typeof value === "object" && !(value instanceof Date)) {
                if ("$ne" in value) return row[key] !== value.$ne;
                if ("$gt" in value) return row[key] > value.$gt;
                if ("$lt" in value) return row[key] < value.$lt;
            }
            return String(row[key]) === String(value);
        });
    const query = (action) => ({
        select() {
            return this;
        },
        lean() {
            return this;
        },
        session() {
            return this;
        },
        then(resolve, reject) {
            return Promise.resolve().then(action).then(resolve, reject);
        },
    });
    const document = (row) => {
        if (!row) return null;
        const result = clone(row);
        Object.defineProperty(result, "save", {
            value: async () => {
                const index = state.users.findIndex((user) => user._id === result._id);
                state.users[index] = clone(result);
                return result;
            },
        });
        return result;
    };
    AdminUser.findOne = (filter) =>
        query(() => document(state.users.find((row) => matches(row, filter))));
    AdminUser.updateOne = (filter, update) =>
        query(() => {
            const row = state.users.find((row) => matches(row, filter));
            if (row) Object.assign(row, update.$set);
            return {
                matchedCount: row ? 1 : 0,
            };
        });
    MfaEnrollment.findOne = (filter) =>
        query(() => clone(state.enrollments.find((row) => matches(row, filter)) || null));
    MfaEnrollment.findOneAndUpdate = (filter, update, options) =>
        query(() => {
            let row = state.enrollments.find((row) => matches(row, filter));
            if (!row && options?.upsert) {
                row = Object.assign(
                    {},
                    {
                        _id: "pending-1",
                    },
                    filter,
                );
                state.enrollments.push(row);
            }
            if (!row) return null;
            Object.assign(row, update.$set);
            for (const [key, value] of Object.entries(update.$inc || {}))
                row[key] = (row[key] || 0) + value;
            return clone(row);
        });
    MfaEnrollment.deleteOne = (filter) =>
        query(() => {
            const before = state.enrollments.length;
            state.enrollments = state.enrollments.filter((row) => !matches(row, filter));
            return {
                deletedCount: before - state.enrollments.length,
            };
        });
    AdminAuditLog.create = async (rows) => {
        if (state.auditFails) throw new Error("Auditoría no disponible");
        for (const _item of clone(rows)) {
            state.audit.push(_item);
        }
    };
    AdminUser.db.transaction = (callback) => {
        const task = tail.then(async () => {
            const before = clone(state);
            try {
                return await callback({});
            } catch (error) {
                Object.assign(state, before);
                throw error;
            }
        });
        tail = task.catch(() => {});
        return task;
    };
    return state;
};
