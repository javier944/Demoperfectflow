import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import {
    installationTarget,
    hasEncryptedData,
    provisionEnterprise,
    readEnterpriseAdministrator,
} from "./installation-databases.js";

const apiRoot = fileURLToPath(new URL("../../", import.meta.url));
const projects = {
    api: "perfect-flow-api",
    enterprise: "perfect-flow-enterprise/backend",
    backoffice: "perfect-flow-backoffice/backend",
    demo: "Demo/client-demo-backend",
};
const legacy = "PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET";
const issuedByEnterprise = new Set([
    "BACKOFFICE_CLIENT_BRIDGE_SECRET",
    "BACKOFFICE_JWT_SECRET",
    "PERFECT_FLOW_API_KEY",
]);
const encryptionGroups = new Set(["@mfaEnterprise", "@mfaBackoffice", "@cifradoEnterprise"]);

/** Un valor vacío heredado del arranque no impide leer una URI guardada después en el archivo. */
function effectiveEnvironment(fileValues, injected = {}) {
    const values = Object.assign({}, fileValues);
    for (const [key, value] of Object.entries(injected)) if (value) values[key] = value;
    return values;
}

/** Lee una plantilla y la configuración de su proyecto. Se preservan los valores previos y los comentarios. */
function readProject(base, name, templates) {
    const file = path.join(base, projects[name], ".env");
    const source = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    if (source.includes("\0")) throw new Error("Guarda el archivo como UTF-8: " + file);
    const fields = dotenv.parse(fs.readFileSync(path.join(templates, name + ".conf"), "utf8"));
    const previous = dotenv.parse(source);
    const values = Object.assign({}, previous);
    const bridge =
        name === "backoffice"
            ? "BACKOFFICE_CLIENT_BRIDGE_SECRET"
            : "PERFECT_FLOW_INFRASTRUCTURE_SECRET";
    if (name !== "demo" && !values[bridge] && values[legacy]) values[bridge] = values[legacy];
    return {
        name,
        file,
        source,
        previous,
        values,
        fields,
        output: source,
    };
}

/** Impide propagar una clave incompleta o resolver silenciosamente diferencias entre proyectos. */
function collectSharedValues(records) {
    const groups = new Map();
    for (const record of records) {
        for (const [key, rule] of Object.entries(record.fields)) {
            const value = record.values[key];
            if (!value || !rule.startsWith("@")) continue;
            if (value.length < 32 || (encryptionGroups.has(rule) && !/^[a-f0-9]{64}$/i.test(value)))
                throw new Error("Formato inválido: " + record.file + " · " + key);
            const prior = groups.get(rule);
            if (prior && prior.value !== value)
                throw new Error(
                    "Valores distintos para " + key + " en " + prior.file + " y " + record.file,
                );
            groups.set(rule, { value, file: record.file });
        }
    }
    const backoffice = records.find((item) => item.name === "backoffice");
    if (
        backoffice?.values.BACKOFFICE_CLIENT_BRIDGE_SECRET &&
        backoffice.values.BACKOFFICE_CLIENT_BRIDGE_SECRET === groups.get("@infraestructura")?.value
    )
        throw new Error(
            "La clave individual del Backoffice coincide con la global. Revisa ambos proyectos.",
        );
    return groups;
}

/** Sustituye un campo vacío o añade una variable nueva. No serializa ni reordena el resto del archivo. */
function writeField(record, key, value) {
    if (record.previous[key] === value) return;
    // Las claves nuevas son hexadecimales. Un secreto previo puede contener # o espacios.
    const literal = /[#\s]/.test(value) ? JSON.stringify(value) : value;
    const line = key + "=" + literal;
    if (dotenv.parse(line)[key] !== value)
        throw new Error("Revisa el formato de " + key + " en " + record.file);
    const pattern = new RegExp("^[ \\t]*(?:export[ \\t]+)?" + key + "[ \\t]*=[^\\r\\n]*", "gm");
    if (pattern.test(record.output)) record.output = record.output.replace(pattern, () => line);
    else {
        const note = issuedByEnterprise.has(key)
            ? "# Crear en el panel Enterprise para este comercio.\n"
            : "";
        record.output = record.output.trimEnd() + "\n" + note + line + "\n";
    }
}

/** Guarda primero un temporal en el mismo volumen. Un reinicio puede continuar con las claves ya persistidas. */
export function writePrivateFile(file, contents) {
    const temporary = file + "." + randomBytes(8).toString("hex") + ".tmp";
    fs.writeFileSync(temporary, contents, { flag: "wx", mode: 0o600 });
    try {
        fs.renameSync(temporary, file);
    } finally {
        fs.rmSync(temporary, { force: true });
    }
}

/** Revisa todos los conflictos antes de escribir. Un solo proceso puede preparar el conjunto sin HTTP. */
export async function prepareLocal(
    base = path.dirname(path.resolve(apiRoot)),
    templates = path.join(apiRoot, "requisitos"),
    options = {},
) {
    const records = Object.keys(projects)
        .filter((name) => fs.existsSync(path.join(base, projects[name])))
        .map((name) => readProject(base, name, templates));
    const primary = records.find((record) => record.name === "api");
    if (!primary) throw new Error("No se encontró el proyecto perfect-flow-api.");
    // Dar prioridad al entorno inyectado y parar ante discrepancias con claves que ya usa el checkout.
    for (const [key, rule] of Object.entries(primary.fields)) {
        const effective = options.environment?.[key];
        if (!effective || !rule.startsWith("@")) continue;
        if (primary.values[key] && primary.values[key] !== effective)
            throw new Error(
                "Conflicto entre el entorno del proceso y " + primary.file + ": " + key,
            );
        primary.values[key] = effective;
    }
    const groups = collectSharedValues(records);
    const api = effectiveEnvironment(primary.values, options.environment);
    const inspect = options.hasEncryptedData || hasEncryptedData;
    const createAdmin = options.provisionEnterprise || provisionEnterprise;
    const report = {
        preparedAt: new Date().toISOString(),
        projects: {},
        administrator: "pendiente_uri",
    };
    const delivery = {};
    for (const record of records) {
        record.installed = [];
        const states = {};
        report.projects[record.name] = {
            fields: states,
            http: "pendiente_de_comprobar",
        };
        for (const [key, rule] of Object.entries(record.fields)) {
            let value = record.values[key] || rule;
            if (rule.startsWith("@")) {
                if (!groups.has(rule)) {
                    if (encryptionGroups.has(rule)) {
                        const target = installationTarget(record.name, api, record.values);
                        if (!target) {
                            states[key] = "pendiente_uri";
                            writeField(record, key, "");
                            continue;
                        }
                        if (await inspect(target, rule))
                            throw new Error(
                                "Recupera " +
                                    key +
                                    " en " +
                                    record.file +
                                    ": existen datos cifrados.",
                            );
                    }
                    states[key] = "crear_en_enterprise";
                    writeField(record, key, "");
                    continue;
                }
                value = groups.get(rule).value;
                if (!record.previous[key])
                    record.installed.push({
                        key,
                        value,
                        action: "copied",
                    });
            }
            if (
                !record.previous[key] &&
                (!options.onlyMissing || rule.startsWith("@") || !record.source)
            )
                writeField(record, key, value);
            states[key] = value
                ? "configurada"
                : issuedByEnterprise.has(key)
                  ? "crear_en_enterprise"
                  : "sin_configurar";
        }
    }
    // Un POST sin claves pendientes tampoco inicializa archivos auxiliares del demo.
    if (options.onlyMissing && !records.some((record) => record.installed.length)) {
        for (const record of records) record.output = record.source;
    }
    for (const record of records) {
        const current = fs.existsSync(record.file) ? fs.readFileSync(record.file, "utf8") : "";
        if (current !== record.source)
            throw new Error(
                "Cambió " + record.file + " durante la preparación. Vuelve a ejecutar el arranque.",
            );
    }
    for (const record of records) {
        if (record.source !== record.output) {
            writePrivateFile(record.file, record.output.trimStart());
            options.onInstalled?.(record.name, record.installed);
        }
    }

    // Entrega local una sola vez. Guardar antes de tareas que puedan fallar (por ejemplo permisos de Mongo).
    options.deliver?.(delivery);
    const enterprise = records.find((record) => record.name === "enterprise");
    const target = installationTarget("enterprise", api, enterprise?.values);
    if (target) {
        const admin = await createAdmin(target);
        report.administrator = admin.status;
        if (admin.credentials) options.deliver?.({ administrador: admin.credentials });
    }
    return { report, delivery };
}

/** Inspección de solo lectura: recalcula presencia y conflictos al consultar el estado local. */
export function inspectLocalConfiguration(
    base = path.dirname(path.resolve(apiRoot)),
    templates = path.join(apiRoot, "requisitos"),
    secretsOnly = false,
    environment = {},
) {
    const records = Object.keys(projects)
        .filter((name) => fs.existsSync(path.join(base, projects[name])))
        .map((name) => readProject(base, name, templates));
    const primary = records.find((item) => item.name === "api");
    for (const [key, rule] of Object.entries(primary?.fields || {})) {
        if (!rule.startsWith("@") || !environment?.[key]) continue;
        if (primary.values[key] && primary.values[key] !== environment[key])
            throw new Error("Conflicto entre el entorno y " + primary.file + ": " + key);
        primary.values[key] = environment[key];
    }
    const groups = collectSharedValues(records);
    const result = {};
    for (const record of records) {
        const fields = {};
        for (const key of Object.keys(record.fields)) {
            const rule = record.fields[key];
            if (secretsOnly && !rule.startsWith("@") && !issuedByEnterprise.has(key)) continue;
            if (secretsOnly && issuedByEnterprise.has(key)) {
                fields[key] = record.values[key]
                    ? "configurada_en_enterprise"
                    : "crear_en_enterprise";
                continue;
            }
            if (secretsOnly && !record.previous[key] && groups.has(rule)) {
                fields[key] = "pendiente_de_copiar";
                continue;
            }
            if (record.values[key]) fields[key] = "configurada";
            else
                fields[key] = issuedByEnterprise.has(key)
                    ? "crear_en_enterprise"
                    : "sin_configurar";
        }
        result[record.name] = { fields, http: "pendiente_de_comprobar" };
    }
    return result;
}

/** Inventario de las claves administradas, con evidencia de cifrado y rol. No ejecuta inicializadores. */
export async function inspectInstallationSecrets(base, templates, options = {}) {
    const projectsStatus = inspectLocalConfiguration(base, templates, true, options.environment);
    const primary = readProject(base, "api", templates);
    const env = effectiveEnvironment(primary.values, options.environment);
    const inspectCipher = options.hasEncryptedData || hasEncryptedData;
    const readAdmin = options.readAdministrator || readEnterpriseAdministrator;
    let adminStatus = "pendiente_uri";
    for (const name of ["enterprise", "backoffice"]) {
        if (!projectsStatus[name] && name !== "enterprise") continue;
        const record = readProject(base, name, templates);
        const target = installationTarget(name, env, record.values);
        const fields = projectsStatus[name]?.fields || {};
        if (name === "enterprise" && target) {
            try {
                adminStatus = await readAdmin(target);
            } catch {
                adminStatus = "base_no_disponible";
            }
        }
        for (const [key, rule] of Object.entries(record.fields)) {
            if (!encryptionGroups.has(rule) || fields[key] !== "sin_configurar") continue;
            if (!target) {
                fields[key] = "pendiente_uri";
                continue;
            }
            try {
                fields[key] = (await inspectCipher(target, rule))
                    ? "recuperar_original"
                    : "faltante";
            } catch {
                fields[key] = "base_no_disponible";
            }
        }
    }
    return Object.assign({ adminStatus }, projectsStatus);
}
