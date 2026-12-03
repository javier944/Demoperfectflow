import { randomUUID } from "node:crypto";

/** Repositorio de prueba: aislamiento simulado, filtros y rollback. No sustituye pruebas MongoDB reales. */
export const memoryStore = () => {
    let records = {};
    let queue = Promise.resolve();
    let failCollection = null;
    const list = (name) => (records[name] ||= []);
    const matches = (row, filter = {}) =>
        Object.entries(filter).every(([key, value]) => {
            if (key === "$and") return value.every((item) => matches(row, item));
            if (key === "$or") return value.some((item) => matches(row, item));
            const actual = row[key];
            if (value && typeof value === "object" && !value.toHexString) {
                if (value.$in && !value.$in.some((item) => String(item) === String(actual)))
                    return false;
                if (value.$gte !== undefined && !(actual >= value.$gte)) return false;
                if (value.$lte !== undefined && !(actual <= value.$lte)) return false;
                if (value.$ne !== undefined && actual === value.$ne) return false;
                return true;
            }
            return (value === null && actual == null) || String(actual) === String(value);
        });
    const query = (getRows) => {
        let sorter = null;
        let limit = null;
        const result = () => {
            let data = getRows();
            if (data instanceof Array) {
                data = Array.from(data);
                if (sorter)
                    data.sort((a, b) => {
                        for (const [key, order] of Object.entries(sorter)) {
                            if (a[key] < b[key]) return -order;
                            if (a[key] > b[key]) return order;
                        }
                        return 0;
                    });
                if (limit !== null) data = data.slice(0, limit);
            }
            return data;
        };
        return {
            session() {
                return this;
            },
            select() {
                return this;
            },
            project() {
                return this;
            },
            sort(value) {
                sorter = value;
                return this;
            },
            limit(value) {
                limit = value;
                return this;
            },
            skip() {
                return this;
            },
            lean() {
                return this;
            },
            exec: async () => result(),
            maxTimeMS() {
                return this;
            },
            setOptions() {
                return this;
            },
            cursor() {
                return this;
            },
            toArray: async () => result(),
            then(resolve, reject) {
                return Promise.resolve().then(result).then(resolve, reject);
            },
            async *[Symbol.asyncIterator]() {
                for (const row of result()) yield row;
            },
        };
    };
    const indexKey = (name, row) => {
        if (name === "billingusdrates") return `${row.clientId}:${row.eventType}`;
        if (name === "billingusdclosings" || name === "billingusdmonthlyjobs")
            return `${row.clientId}:${row.month}`;
        if (name === "billingusdclosingevents") return `${row.clientId}:${row.eventId}`;
        return row._id || row.id || randomUUID();
    };
    const collection = (name) => ({
        createIndex: async () => "test_index",
        find: (filter) => query(() => list(name).filter((row) => matches(row, filter))),
        findOne: async (filter) => list(name).find((row) => matches(row, filter)) || null,
        countDocuments: async (filter) => list(name).filter((row) => matches(row, filter)).length,
        async insertOne(row) {
            if (failCollection === name) throw new Error("SIMULATED_WRITE_FAILURE");
            if (list(name).some((item) => indexKey(name, item) === indexKey(name, row)))
                throw Object.assign(new Error("duplicate"), {
                    code: 11000,
                });
            list(name).push(Object.assign({}, row));
            return {
                insertedId: row._id || row.id,
            };
        },
        async updateOne(filter, operation, options = {}) {
            let row = list(name).find((item) => matches(item, filter));
            const inserted = !row;
            if (!row && options.upsert) {
                row = Object.assign({}, filter, operation.$setOnInsert);
                list(name).push(row);
            }
            if (!row)
                return {
                    matchedCount: 0,
                    modifiedCount: 0,
                };
            Object.assign(row, operation.$set || {});
            for (const [key, amount] of Object.entries(operation.$inc || {}))
                row[key] = (row[key] || 0) + amount;
            return {
                matchedCount: 1,
                modifiedCount: 1,
                upsertedCount: inserted ? 1 : 0,
            };
        },
    });
    const attach = (Model) => {
        const name = Model.collection.name;
        Model.init = async () => Model;
        Model.countDocuments = (filter) =>
            query(() => list(name).filter((row) => matches(row, filter)).length);
        Model.find = (filter) => query(() => list(name).filter((row) => matches(row, filter)));
        Model.findOne = (filter) =>
            query(() => list(name).find((row) => matches(row, filter)) || null);
        Model.findOneAndUpdate = (filter, operation, options = {}) =>
            query(() => {
                let row = list(name).find((item) => matches(item, filter));
                if (!row && options.upsert) {
                    row = Object.assign({}, filter, operation.$setOnInsert);
                    list(name).push(row);
                }
                if (!row) return null;
                Object.assign(row, operation.$set || {});
                return row;
            });
        Model.create = async (input) => {
            const rows = input instanceof Array ? input : [input];
            const saved = [];
            for (const row of rows) {
                const document = new Model(row);
                const error = document.validateSync();
                if (error) throw error;
                const data = document.toObject();
                await collection(name).insertOne(data);
                saved.push(data);
            }
            return input instanceof Array ? saved : saved[0];
        };
        Model.insertMany = Model.create;
        Model.updateOne = (...args) =>
            ((_target) => Reflect.apply(_target.updateOne, _target, Array.from(args)))(
                collection(name),
            );
    };
    const startSession = async () => ({
        async withTransaction(callback) {
            const previous = queue;
            let release;
            queue = new Promise((resolve) => (release = resolve));
            await previous;
            const backup = structuredClone(records);
            try {
                return await callback();
            } catch (error) {
                records = backup;
                throw error;
            } finally {
                release();
            }
        },
        async endSession() {},
    });
    return {
        list,
        collection,
        attach,
        startSession,
        get records() {
            return records;
        },
        failAt: (name) => (failCollection = name),
    };
};
