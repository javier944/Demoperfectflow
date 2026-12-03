import { adminModel, bridgeSecretsModel, enrollmentsModel } from "./models/InstallationModels.js";
import mongoose from "mongoose";
import ConnectionString from "mongodb-connection-string-url";
import bcrypt from "bcryptjs";
import { randomBytes } from "node:crypto";

/** Resuelve la base del proyecto. La URI explícita conserva sus opciones de autenticación. */
export function installationTarget(project, api, local = {}) {
    const enterprise = project === "enterprise";
    const prefix = enterprise ? "ENTERPRISE" : "BACKOFFICE";
    const runtimeUri = local[prefix + "_MONGO_URI"];
    const uri = api[prefix + "_INSTALL_URI"] || runtimeUri;
    if (!uri) return null;
    if (uri === api.MONGO_URI) throw new Error("Usa una URI de base propia para " + project);
    let parsed;
    try {
        parsed = new ConnectionString(uri);
    } catch {
        throw new Error("URI MongoDB inválida para " + project);
    }
    const explicitName = decodeURIComponent(parsed.pathname.slice(1));
    const dbName = explicitName || api[prefix + "_DB_NAME"] || "perfectflow_" + project;
    if (!/^[a-zA-Z0-9_-]{1,63}$/.test(dbName) || ["admin", "local", "config"].includes(dbName))
        throw new Error("Nombre de base no válido para " + project);
    if (api[prefix + "_INSTALL_URI"] && runtimeUri) {
        let runtime;
        try {
            runtime = new ConnectionString(runtimeUri);
        } catch {
            throw new Error("Revisa la URI de ejecución de " + project);
        }
        const hosts = (source) => source.hosts.slice().sort().join(",").toLowerCase();
        const runtimeName = decodeURIComponent(runtime.pathname.slice(1)) || dbName;
        if (hosts(parsed) !== hosts(runtime) || dbName !== runtimeName)
            throw new Error(
                "La base de instalación de " + project + " difiere de la que usa su backend.",
            );
    }
    return { uri, dbName };
}

/** Conexión temporal de instalación. No arranca servicios ni deja pools auxiliares abiertos. */
export async function withDatabase(target, operation) {
    const connection = mongoose.createConnection();
    try {
        await connection.openUri(target.uri, {
            dbName: target.dbName,
            serverSelectionTimeoutMS: 6000,
            autoIndex: false,
            autoCreate: false,
        });
        return await operation(connection);
    } finally {
        await connection.close();
    }
}

/** Si faltan llaves de cifrado, verifica los registros existentes antes de generarlas. */
export async function hasEncryptedData(target, group) {
    return withDatabase(target, async (connection) => {
        if (group === "@cifradoEnterprise") {
            const stored = await bridgeSecretsModel(connection).exists({
                $or: [{ bridgeSecret: { $exists: true } }, { jwtSecret: { $exists: true } }],
            });
            return Boolean(stored);
        }
        const user = await adminModel(connection).exists({
            $or: [{ mfaEnabled: true }, { mfaSecretEncrypted: { $type: "string" } }],
        });
        if (user) return true;
        return Boolean(
            await enrollmentsModel(connection).exists({
                secretEncrypted: { $type: "string" },
            }),
        );
    });
}

/** Busca por rol. El índice único evita crear dos administradores iniciales por reintentos concurrentes. */
export async function ensureInitialAdministrator(model) {
    for (let suffix = 0; suffix < 1000; suffix++) {
        const existing = await model.findOne({ role: "admin" }).select("active").lean();
        if (existing) return { status: existing.active ? "existente" : "inactivo" };
        const username = suffix === 0 ? "admin" : "admin." + suffix;
        if (await model.exists({ username })) continue;
        const password = randomBytes(24).toString("base64url");
        try {
            await model.create({
                username,
                passwordHash: await bcrypt.hash(password, 12),
                role: "admin",
                active: true,
                registrationStatus: "approved",
            });
            return {
                status: "creado",
                credentials: {
                    Usuario: username,
                    Contraseña: password,
                    Rol: "admin",
                },
            };
        } catch (error) {
            if (error.code !== 11000) throw error;
        }
    }
    throw new Error("No hay un nombre disponible para el administrador inicial.");
}

export function provisionEnterprise(target) {
    return withDatabase(target, async (connection) => {
        const model = adminModel(connection);
        const existing = await model.findOne({ role: "admin" }).select("active").lean();
        if (existing) return { status: existing.active ? "existente" : "inactivo" };
        await model.createIndexes();
        return ensureInitialAdministrator(model);
    });
}

/** Consulta el rol desde una conexión sin autoCreate ni autoIndex; no crea cuenta ni colección. */
export function readEnterpriseAdministrator(target) {
    return withDatabase(target, async (connection) => {
        const user = await adminModel(connection)
            .findOne({ role: "admin" })
            .select("active")
            .lean();
        if (!user) return "faltante";
        return user.active ? "existente" : "inactivo";
    });
}
