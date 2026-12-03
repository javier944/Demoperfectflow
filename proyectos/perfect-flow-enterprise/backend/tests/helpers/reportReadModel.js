import assert from "node:assert/strict";

/**
 * Sustituye solo la persistencia del modelo de lectura durante las pruebas HTTP.
 * Aplica filtros, proyección, orden y paginación; falla ante operadores no simulados.
 * No sustituye la validación de índices ni transacciones contra MongoDB real.
 */
export const attachReportReadModel = (Model, rows, collectionRows) => {
    const read = (row, path) => path.split(".").reduce((value, field) => value?.[field], row);
    const expression = (row, value, variables) => {
        if (typeof value === "string" && value.startsWith("$$")) return read(variables, value.slice(2));
        if (typeof value === "string" && value.startsWith("$")) return read(row, value.slice(1));
        if (!value || typeof value !== "object" || value instanceof Date) return value;
        const [[operator, args]] = Object.entries(value);
        const evaluate = child => expression(row, child, variables);
        if (operator === "$toString") return evaluate(args)?.toString() ?? null;
        if (operator === "$dateToString") {
            const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
                timeZone: args.timezone, year: "numeric", month: "2-digit", day: "2-digit",
                hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
            }).formatToParts(evaluate(args.date)).map(part => [part.type, part.value]));
            if (args.format === "%Y-%m-%d") return [parts.year, parts.month, parts.day].join("-");
            assert.equal(args.format, "%H:%M:%S");
            return [parts.hour, parts.minute, parts.second].join(":");
        }
        const values = args.map(evaluate);
        if (operator === "$ifNull") return values[0] ?? values[1];
        if (operator === "$cond") return values[0] ? values[1] : values[2];
        if (operator === "$eq") return values[0] === values[1];
        if (operator === "$ne") return values[0] !== values[1];
        if (operator === "$and") return values.every(Boolean);
        if (operator === "$or") return values.some(Boolean);
        throw new Error(`Expresión sin implementar: ${operator}`);
    };
    const matches = (row, filter, variables) =>
        Object.entries(filter).every(([key, value]) => {
            if (key === "$and") return value.every(condition => matches(row, condition, variables));
            if (key === "$or") return value.some(condition => matches(row, condition, variables));
            if (key === "$expr") return expression(row, value, variables);
            assert.ok(!key.startsWith("$"), `Operador sin implementar: ${key}`);
            const actual = read(row, key);
            if (value && typeof value === "object") {
                return Object.entries(value).every(([operator, expected]) => {
                    if (operator === "$gte") return actual >= expected;
                    if (operator === "$lte") return actual <= expected;
                    if (operator === "$lt") return actual < expected;
                    if (operator === "$in") return expected.includes(actual);
                    if (operator === "$ne") return actual !== expected;
                    if (operator === "$exists") return (actual !== undefined) === expected;
                    if (operator === "$type" && expected === "string") return typeof actual === "string";
                    throw new Error(`Operador sin implementar: ${operator}`);
                });
            }
            return value === null ? actual == null : actual === value;
        });
    const project = (row, fields) => Object.fromEntries(
        Object.keys(fields).filter(key => row[key] !== undefined).map(key => [key, structuredClone(row[key])])
    );
    const compare = (order, a, b) => {
        for (const [key, direction] of Object.entries(order)) {
            if (a[key] !== b[key]) return (a[key] > b[key] ? 1 : -1) * direction;
        }
        return 0;
    };
    function runStages(current, pipeline, variables = {}) {
        return pipeline.reduce((result, stage) => {
            const [[operator, options]] = Object.entries(stage);
            if (operator === "$match") return result.filter(row => matches(row, options, variables));
            if (operator === "$project") return result.map(row => project(row, options));
            if (operator === "$sort") return [...result].sort((a, b) => compare(options, a, b));
            if (operator === "$skip") return result.slice(options);
            if (operator === "$limit") return result.slice(0, options);
            if (operator === "$count") return result.length ? [{ [options]: result.length }] : [];
            if (operator === "$set") return result.map(row => ({
                ...row, ...Object.fromEntries(Object.entries(options).map(([key, value]) => [key, expression(row, value, variables)]))
            }));
            if (operator === "$facet") return [Object.fromEntries(
                Object.entries(options).map(([name, stages]) => [name, runStages(result, stages, variables)])
            )];
            if (operator === "$unionWith") return [...result, ...runStages(collectionRows(options.coll), options.pipeline)];
            if (operator === "$lookup") return result.map(row => {
                const scope = Object.fromEntries(Object.entries(options.let).map(([key, value]) => [key, expression(row, value, variables)]));
                return { ...row, [options.as]: runStages(collectionRows(options.from), options.pipeline, scope) };
            });
            throw new Error(`Etapa sin implementar: ${operator}`);
        }, current);
    }
    if (collectionRows) Model.aggregate = pipeline => ({ exec: async () => runStages(rows, pipeline) });
    Model.countDocuments = async (filter) => rows.filter((row) => matches(row, filter)).length;
    Model.find = (filter, projection) => {
        assert.ok(
            projection && Object.keys(projection).length,
            "El reporte debe declarar su proyección",
        );
        assert.ok(Object.values(projection).every((value) => value === 1));
        let order = {},
            offset = 0,
            maximum = Infinity;
        return {
            lean() {
                return this;
            },
            sort(value) {
                order = value;
                return this;
            },
            skip(value) {
                offset = value;
                return this;
            },
            limit(value) {
                maximum = value;
                return this;
            },
            async exec() {
                return rows
                    .filter((row) => matches(row, filter))
                    .sort((a, b) => compare(order, a, b))
                    .slice(offset, offset + maximum)
                    .map(row => project(row, projection));
            },
        };
    };
    for (const method of ["create", "updateOne", "deleteMany", "findOneAndUpdate"]) {
        Model[method] = () => {
            throw new Error("El reporte no debe modificar evidencia bancaria");
        };
    }
};
