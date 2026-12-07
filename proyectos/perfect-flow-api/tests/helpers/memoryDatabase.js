import "../../src/models/BankValidationPolicy.js";
import "../../src/models/MonitorDeletion.js";
import "../../src/models/WithdrawalIntentClosure.js";
import "../../src/models/RiskAuthorization.js";
import "../../src/models/ProviderBillingAttempt.js";
import "../../src/models/StpPennyTest.js";
import "../../src/models/StpCep.js";
import "../../src/models/ProcessEvent.js";
import "../../src/models/MerchantAction.js";
import "../../src/models/BankAccountControl.js";
import "../../src/models/WithdrawalProfile.js";
import "../../src/models/AccountVerification.js";
import "../../src/models/IdentityCorrection.js";
import "../../src/models/WithdrawalIdentityCheck.js";
import "../../src/models/PldAudit.js";
import "../../src/models/FiscalRfcValidation.js";
import "../../src/models/MerchantProductPolicy.js";
import "../../src/models/IdentityVerificationSession.js";
import "../../src/models/StandaloneLivenessSession.js";
// Doble de persistencia para pruebas sin conexión. NO simula un servidor MongoDB
// ni demuestra aislamiento real, índices físicos o durabilidad de transacciones.
import mongoose from "mongoose";
import MerchantRiskPolicy from "../../src/models/MerchantRiskPolicy.js";
import StandaloneIdentityServicePolicy from "../../src/models/StandaloneIdentityServicePolicy.js";
import WithdrawalTransaction from "../../src/models/WithdrawalTransaction.js";
import WithdrawalRiskLock from "../../src/models/WithdrawalRiskLock.js";
import RiskAlert from "../../src/models/RiskAlert.js";
const copy = (value) => {
    if (value == null || typeof value !== "object") return value;
    if (value instanceof Date) return new Date(value);
    if (value instanceof mongoose.Types.ObjectId) return value.toString();
    if (value instanceof Array) return value.map(copy);
    if (value.toObject) return copy(value.toObject());
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, copy(child)]));
};
const get = (object, path) => path.split(".").reduce((value, key) => value?.[key], object);
const equal = (a, b) => JSON.stringify(copy(a)) === JSON.stringify(copy(b));
const match = (record, filter) =>
    Object.entries(filter).every(([key, value]) => {
        if (key === "$or") return value.some((child) => match(record, child));
        if (key === "$and") return value.every((child) => match(record, child));
        if (key === "$nor") return !value.some((child) => match(record, child));
        const current = get(record, key);
        if (current === undefined && key.includes(".")) {
            const [first, ...rest] = key.split(".");
            if (Array.isArray(record?.[first])) {
                const subPath = rest.join(".");
                return record[first].some((item) => equal(get(item, subPath), value));
            }
        }
        if (
            value &&
            typeof value === "object" &&
            !(value instanceof Date) &&
            !(value instanceof mongoose.Types.ObjectId)
        ) {
            return Object.entries(value).every(([operator, operand]) => {
                if (operator === "$in") return operand.some((item) => equal(current, item));
                if (operator === "$nin") return !operand.some((item) => equal(current, item));
                if (operator === "$ne") return !equal(current, operand);
                if (operator === "$gt") return current > operand;
                if (operator === "$gte") return current >= operand;
                if (operator === "$lt") return current < operand;
                if (operator === "$lte") return current <= operand;
                if (operator === "$exists") return (current !== undefined) === operand;
                if (operator === "$type") return typeof current === operand;
                return equal(current?.[operator], operand);
            });
        }
        if (value === null) return current == null;
        return equal(current, value);
    });
const positionalIndex = (record, arrayKey, filter) => {
    if (!filter || !Array.isArray(record?.[arrayKey])) return -1;
    for (const [k, v] of Object.entries(filter)) {
        if (k.startsWith(arrayKey + ".")) {
            const subPath = k.slice(arrayKey.length + 1);
            return record[arrayKey].findIndex((item) => equal(get(item, subPath), v));
        }
    }
    return -1;
};
const set = (object, path, value, filter = null) => {
    const parts = path.split(".");
    const dollar = parts.indexOf("$");
    if (dollar > 0) {
        const arrayKey = parts.slice(0, dollar).join(".");
        const idx = positionalIndex(object, arrayKey, filter);
        if (idx < 0) return;
        parts[dollar] = String(idx);
    }
    const last = parts.pop();
    let target = object;
    for (const part of parts) target = target[part] ||= {};
    target[last] = copy(value);
};
const unsetPath = (object, path) => {
    const parts = path.split(".");
    const last = parts.pop();
    let target = object;
    for (const part of parts) {
        if (!target || typeof target !== "object") return;
        target = target[part];
    }
    if (target && typeof target === "object") delete target[last];
};
const update = (record, values, inserted, filter = null) => {
    for (const key of Object.keys(values.$unset || {})) unsetPath(record, key);
    for (const [key, value] of Object.entries(values.$set || {})) set(record, key, value, filter);
    if (inserted)
        for (const [key, value] of Object.entries(values.$setOnInsert || {}))
            set(record, key, value, filter);
    for (const [key, value] of Object.entries(values.$inc || {}))
        set(record, key, (get(record, key) || 0) + value, filter);
    for (const [key, value] of Object.entries(values.$push || {}))
        set(record, key, Array.from(get(record, key) || []).concat([value]), filter);
};
export const installMemoryDatabase = (models) => {
    // Las sesiones nuevas tienen historial y coordinación. El doble los registra explícitamente.
    models = models.slice();
    if (!models.includes(StandaloneIdentityServicePolicy)) models.push(StandaloneIdentityServicePolicy);
    // Estos modelos participan ahora en consultas de riesgo y auditoría dentro de la misma operación.
    for (const name of [
        "WithdrawalIntentClosure",
        "RiskAuthorization",
        "BankValidationPolicy",
        "MonitorDeletion",
        "WithdrawalRiskLock",
        "ProviderBillingAttempt",
        "CustomerRiskChange",
        "StpPennyTest",
        "StpCep",
        "MerchantAction",
        "BankAccountControl",
        "WithdrawalProfile",
        "AccountVerification",
        "IdentityCorrection",
        "WithdrawalIdentityCheck",
        "PldAudit",
        "FiscalRfcValidation",
        "MerchantProductPolicy",
        "IdentityVerificationSession",
        "StandaloneLivenessSession",
        "ProcessEvent",
    ]) {
        const Model = mongoose.models[name];
        if (Model && !models.includes(Model)) models.push(Model);
    }
    if (models.some((Model) => Model.modelName === "WithdrawalSession")) {
        for (const Model of [
            MerchantRiskPolicy,
            WithdrawalTransaction,
            WithdrawalRiskLock,
            RiskAlert,
        ]) {
            if (!models.includes(Model)) models.push(Model);
        }
    }
    const stores = Object.fromEntries(models.map((Model) => [Model.modelName, new Map()]));
    const restorations = [];
    const failures = new Map();
    const patch = (target, key, value) => {
        const previous = target[key];
        restorations.push(() => {
            target[key] = previous;
        });
        target[key] = value;
    };
    const throwInjected = (Model, method) => {
        const key = `${Model.modelName}.${method}`;
        if (!failures.has(key)) return;
        const error = failures.get(key);
        failures.delete(key);
        throw error;
    };
    for (const Model of models) {
        const store = () => stores[Model.modelName];
        let writeTail = Promise.resolve();
        const atomicWrite = (operation) => {
            const result = writeTail.then(operation);
            writeTail = result.catch(() => {});
            return result;
        };
        const originales = new WeakMap();
        const hydrate = (record) => {
            if (!record) return null;
            const document = new Model(copy(record));
            originales.set(document, copy(document));
            return document;
        };
        const persist = async (record) => {
            const document = record instanceof Model ? record : hydrate(record);
            if (Model.schema.options.timestamps) {
                if (!document.createdAt) document.createdAt = new Date();
                document.updatedAt = new Date();
            }
            await document.validate();
            const saved = copy(document);
            for (const [fields, options] of Model.schema.indexes()) {
                if (
                    !options.unique ||
                    (options.sparse && Object.keys(fields).every((key) => get(saved, key) === undefined)) ||
                    (options.partialFilterExpression &&
                        !match(saved, options.partialFilterExpression))
                )
                    continue;
                const duplicate = Array.from(store().values()).find(
                    (item) =>
                        String(item._id) !== String(saved._id) &&
                        (!options.partialFilterExpression ||
                            match(item, options.partialFilterExpression)) &&
                        Object.keys(fields).every((key) => equal(get(item, key), get(saved, key))),
                );
                if (duplicate) {
                    const error = new Error("duplicate");
                    error.code = 11000;
                    throw error;
                }
            }
            store().set(String(saved._id), saved);
            return hydrate(saved);
        };
        const query = (executor, { single = false } = {}) => {
            let lean = false;
            let limit = Infinity;
            let skip = 0;
            let sort = null;
            const result = {
                session() {
                    return this;
                },
                select() {
                    return this;
                },
                maxTimeMS() {
                    return this;
                },
                lean() {
                    lean = true;
                    return this;
                },
                skip(value) {
                    skip = value;
                    return this;
                },
                limit(value) {
                    limit = value;
                    return this;
                },
                sort(value) {
                    sort = value;
                    return this;
                },
                async then(resolve, reject) {
                    try {
                        let value = await executor();
                        if (value instanceof Array) {
                            if (sort)
                                value.sort((a, b) => {
                                    for (const [field, direction] of Object.entries(sort)) {
                                        const left = get(a, field);
                                        const right = get(b, field);
                                        if (left < right) return -direction;
                                        if (left > right) return direction;
                                    }
                                    return 0;
                                });
                            if (single) value = value[0] || null;
                            else value = value.slice(skip, skip + limit);
                        }
                        if (lean) value = copy(value);
                        return resolve(value);
                    } catch (error) {
                        return reject(error);
                    }
                },
            };
            return result;
        };
        patch(Model.prototype, "save", async function () {
            throwInjected(Model, "save");
            const previo = originales.get(this);
            const actual = store().get(String(this._id));
            if (!previo || !actual) return persist(this);
            // save() conserva cambios hechos en otra consulta a campos distintos.
            const values = copy(this);
            const siguiente = copy(actual);
            for (const key of new Set(Object.keys(previo).concat(Object.keys(values)))) {
                if (equal(values[key], previo[key])) continue;
                if (values[key] === undefined) delete siguiente[key];
                else siguiente[key] = values[key];
            }
            const guardado = await persist(siguiente);
            originales.set(this, values);
            return guardado;
        });
        // Mongoose document.updateOne construye un Query interno; el doble delega
        // al modelo explícitamente y conserva el filtro del documento por _id.
        patch(Model.prototype, "updateOne", function (values, options) {
            return Model.updateOne(
                {
                    _id: this._id,
                },
                values,
                options,
            );
        });
        // Ejecuta los dos acumulados de los reportes con el mismo filtro y clave de agrupación.
        if (["DepositTransaction", "WithdrawalTransaction"].includes(Model.modelName)) {
            patch(Model, "aggregate", (pipeline) =>
                query(async () => {
                    const groups = new Map();
                    const group = pipeline[1]?.$group;
                    if (!pipeline[0]?.$match || !group)
                        throw new Error("Agregación no prevista en este doble");
                    for (const row of store().values()) {
                        if (!match(row, pipeline[0].$match)) continue;
                        if (group._id === "$clabe") {
                            const cell = groups.get(row.clabe) || { _id: row.clabe, players: [] };
                            if (!cell.players.includes(row.websiteUsernameId))
                                cell.players.push(row.websiteUsernameId);
                            groups.set(row.clabe, cell);
                        } else if (
                            group._id?.unit === "$currency" &&
                            group._id.status === "$status"
                        ) {
                            const key = JSON.stringify([row.currency, row.status]);
                            const cell = groups.get(key) || {
                                _id: { unit: row.currency, status: row.status },
                                count: 0,
                                total: 0,
                            };
                            cell.count++;
                            cell.missing = (cell.missing || 0) + (row.amountCents == null ? 1 : 0);
                            cell.total += row.amountCents || 0;
                            groups.set(key, cell);
                        } else throw new Error("Agrupación no prevista en el doble de reportes");
                    }
                    return Array.from(groups.values());
                }),
            );
        }
        patch(Model, "init", async () => Model);
        patch(Model, "create", async (input) => {
            throwInjected(Model, "create");
            if (input instanceof Array) {
                const result = [];
                for (const item of input) result.push(await persist(item));
                return result;
            }
            return persist(input);
        });
        patch(Model, "find", (filter) =>
            query(async () => {
                throwInjected(Model, "find");
                return Array.from(store().values())
                    .filter((item) => match(item, filter || {}))
                    .map(hydrate);
            }),
        );
        patch(Model, "findOne", (filter) =>
            query(async () => {
                throwInjected(Model, "findOne");
                return Array.from(store().values())
                    .filter((item) => match(item, filter || {}))
                    .map(hydrate);
            }, { single: true }),
        );
        patch(Model, "findById", (id) =>
            Model.findOne({
                _id: String(id),
            }),
        );
        patch(Model, "exists", (filter) =>
            query(async () => {
                const found = Array.from(store().values()).find((item) => match(item, filter));
                return found
                    ? {
                          _id: found._id,
                      }
                    : null;
            }),
        );
        patch(Model, "distinct", (field, filter) => query(async () => [...new Set(Array.from(store().values()).filter(item => match(item, filter || {})).map(item => get(item, field)))]));
        patch(Model, "countDocuments", (filter) =>
            query(
                async () =>
                    Array.from(store().values()).filter((item) => match(item, filter || {})).length,
            ),
        );
        patch(Model, "deleteMany", async (filter) => {
            let deletedCount = 0;
            for (const [id, item] of store()) if (match(item, filter || {})) { store().delete(id); deletedCount++; }
            return { acknowledged: true, deletedCount };
        });
        patch(Model, "findOneAndUpdate", (filter, values, options = {}) =>
            query(() =>
                atomicWrite(async () => {
                    throwInjected(Model, "findOneAndUpdate");
                    const previous = Array.from(store().values()).find((item) =>
                        match(item, filter),
                    );
                    if (!previous && !options.upsert) return null;
                    const record = previous ? copy(previous) : copy(filter);
                    update(record, values, !previous);
                    const value = await persist(record);
                    if (options.includeResultMetadata)
                        return {
                            value,
                            lastErrorObject: {
                                updatedExisting: Boolean(previous),
                            },
                        };
                    return options.new ? value : hydrate(previous);
                }),
            ),
        );
        for (const method of ["updateOne", "updateMany"])
            patch(Model, method, async (filter, values, options = {}) => {
                throwInjected(Model, method);
                const found = Array.from(store().values()).filter((item) => match(item, filter));
                if (!found.length && options.upsert) {
                    const record = copy(filter);
                    update(record, values, true);
                    await persist(record);
                    return {
                        matchedCount: 0,
                        modifiedCount: 0,
                        upsertedCount: 1,
                    };
                }
                for (const record of method === "updateOne" ? found.slice(0, 1) : found) {
                    const next = copy(record);
                    update(next, values, false, filter);
                    await persist(next);
                }
                return {
                    matchedCount: found.length,
                    modifiedCount: found.length,
                };
            });
    }
    let tail = Promise.resolve();
    patch(mongoose, "startSession", async () => ({
        async withTransaction(operation) {
            const previous = tail;
            let release;
            tail = new Promise((resolve) => {
                release = resolve;
            });
            await previous;
            const snapshots = Object.fromEntries(
                Object.entries(stores).map(([name, store]) => [
                    name,
                    new Map(Array.from(store).map(([id, record]) => [id, copy(record)])),
                ]),
            );
            try {
                return await operation();
            } catch (error) {
                for (const name of Object.keys(stores)) stores[name] = snapshots[name];
                throw error;
            } finally {
                release();
            }
        },
        async endSession() {},
    }));
    patch(mongoose.connection, "transaction", async (operation) => {
        const session = await mongoose.startSession();
        try {
            return await session.withTransaction(() => operation(session));
        } finally {
            await session.endSession();
        }
    });
    return {
        clear() {
            for (const store of Object.values(stores)) store.clear();
            failures.clear();
        },
        failNext(Model, method, error = new Error("internal secret must never reach client")) {
            failures.set(`${Model.modelName}.${method}`, error);
        },
        restore() {
            for (const restore of restorations.reverse()) restore();
        },
    };
};
