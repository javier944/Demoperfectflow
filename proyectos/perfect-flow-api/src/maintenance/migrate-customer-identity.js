import "dotenv/config";
import mongoose from "mongoose";
import {
    renameIdentityFields,
    hasLegacyIdentity,
    copyIdentityFields,
} from "./customerIdentityMigration.js";

/**
 * Migración administrativa explícita. Ejecutar con respaldo y todos los servicios detenidos.
 * Por defecto solo inspecciona. --write --maintenance-confirmed aplica cambios en la URI indicada.
 * Se usa el driver únicamente para migrar documentos e índices heterogéneos, nunca en el flujo de negocio.
 */
const apply = process.argv.includes("--write");
if (apply && !process.argv.includes("--maintenance-confirmed"))
    throw new Error("Detén los servicios, respalda la base y añade --maintenance-confirmed.");
const uri = process.env.PF_MIGRATION_URI || process.env.MONGO_URI;
if (!uri)
    throw new Error("Indica PF_MIGRATION_URI en el entorno de esta terminal; no modifica .env.");
await mongoose.connect(uri, { autoIndex: false });
try {
    const db = mongoose.connection.db;
    const collections = await db.listCollections({}, { nameOnly: true }).toArray();
    const tasks = [];
    // Primero comprobar todos los conflictos, antes de escribir el primer documento.
    for (const item of collections) {
        if (item.name.startsWith("system.") || item.name === "perfectflowmigrationstates") continue;
        const collection = db.collection(item.name);
        let count = 0;
        for await (const doc of collection.find({}))
            if (hasLegacyIdentity(doc)) {
                renameIdentityFields(doc);
                count++;
            }
        const indexes = await collection.indexes();
        tasks.push({ name: item.name, count, indexes });
        if (count || indexes.some(hasLegacyIdentity))
            console.log(
                JSON.stringify({
                    collection: item.name,
                    documents: count,
                    apply,
                }),
            );
    }
    if (apply) {
        // Diario recuperable con definiciones de índices, sin credenciales ni documentos personales.
        const journal = db.collection("perfectflowmigrationstates");
        const prior = await journal.findOne({ _id: "customer_identity_v2" });
        const definitions =
            prior?.indexes ||
            tasks.flatMap((task) =>
                task.indexes
                    .filter(hasLegacyIdentity)
                    .map((index) => ({ collection: task.name, index })),
            );
        await journal.updateOne(
            { _id: "customer_identity_v2" },
            { $setOnInsert: { indexes: definitions, startedAt: new Date() } },
            { upsert: true },
        );
        // 1. Mantener los dos campos evita colisiones en índices únicos del identificador anterior.
        for (const task of tasks) {
            if (task.name === "perfectflowmigrationstates") continue;
            const collection = db.collection(task.name);
            for await (const doc of collection.find({}))
                if (hasLegacyIdentity(doc))
                    await collection.replaceOne({ _id: doc._id }, copyIdentityFields(doc));
        }
        // 2. Reemplazar índices con los servicios detenidos. Una interrupción conserva el diario para reanudar.
        for (const definition of definitions) {
            const collection = db.collection(definition.collection);
            const oldIndex = definition.index;
            const migrated = renameIdentityFields(oldIndex);
            const newName = oldIndex.name.replaceAll("webSiteId", "websiteUsernameId");
            const options = { name: newName };
            for (const key of [
                "unique",
                "sparse",
                "partialFilterExpression",
                "expireAfterSeconds",
                "collation",
            ])
                if (migrated[key] !== undefined) options[key] = migrated[key];
            const indexes = await collection.indexes();
            const current = indexes.find((index) => index.name === oldIndex.name);
            const desired = indexes.find(
                (index) =>
                    index.name === newName &&
                    JSON.stringify(index.key) === JSON.stringify(migrated.key),
            );
            if (!desired) {
                if (current && newName === oldIndex.name) await collection.dropIndex(oldIndex.name);
                await collection.createIndex(migrated.key, options);
            }
            if (current && newName !== oldIndex.name) await collection.dropIndex(oldIndex.name);
        }
        // 3. Solo después de construir TODOS los índices nuevos se retira el nombre anterior.
        for (const task of tasks) {
            if (task.name === "perfectflowmigrationstates") continue;
            const collection = db.collection(task.name);
            for await (const doc of collection.find({})) {
                if (!hasLegacyIdentity(doc)) continue;
                const changed = renameIdentityFields(doc);
                if (task.name === "deposittransactions") delete changed.requestHash;
                await collection.replaceOne({ _id: doc._id }, changed);
            }
        }
        await journal.updateOne(
            { _id: "customer_identity_v2" },
            { $set: { completedAt: new Date() } },
        );
    }
    console.log(
        apply
            ? "Migración terminada. Conserva el respaldo y verifica los índices antes de iniciar servicios."
            : "Inspección terminada. No se escribió ningún documento.",
    );
} finally {
    await mongoose.disconnect();
}
