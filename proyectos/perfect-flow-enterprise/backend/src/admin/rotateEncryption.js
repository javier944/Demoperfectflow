import { readFileSync } from "node:fs";
import { parse } from "dotenv";
import { adminConnection } from "../database/connections.js";
import { rotateEncryptionDocuments, validateRotationKeys } from "../services/encryptionRotation.service.js";

/** Operación administrativa explícita. No escribe el archivo de configuración ni imprime secretos. */
try {
    const args = process.argv.slice(2);
    if (args.length !== 1 || !["--check", "--apply"].includes(args[0])) {
        throw new Error("Usa --check para comprobar o --apply después de detener Enterprise.");
    }
    const apply = args[0] === "--apply";
    const values = parse(readFileSync(".env"));
    const keys = {
        master: { current: values.ENTERPRISE_SECRETS_MASTER_KEY, next: values.ROTATION_NEXT_ENTERPRISE_SECRETS_MASTER_KEY },
        mfa: { current: values.MFA_ENCRYPTION_KEY, next: values.ROTATION_NEXT_MFA_ENCRYPTION_KEY }
    };
    validateRotationKeys(keys);
    if (!values.ENTERPRISE_MONGO_URI) throw new Error("Falta ENTERPRISE_MONGO_URI en .env.");

    try {
        await adminConnection.openUri(values.ENTERPRISE_MONGO_URI, { serverSelectionTimeoutMS: 7000, autoIndex: false, autoCreate: false });
        const preview = await rotateEncryptionDocuments(keys);
        console.log("Valores cifrados comprobados:", preview.verified, "| Pendientes:", preview.pending);
        if (apply) {
            const result = await adminConnection.transaction(session => rotateEncryptionDocuments(keys, { session, apply: true }), {
                readConcern: { level: "snapshot" },
                writeConcern: { w: "majority" }
            });
            console.log("Valores migrados:", result.updated);
            const verification = await rotateEncryptionDocuments(keys);
            if (verification.pending !== 0) throw new Error("Quedan valores pendientes. No sustituyas las claves actuales.");
            console.log("Migración verificada. Sustituye las dos claves actuales por sus valores ROTATION_NEXT y reinicia Enterprise.");
        } else {
            console.log("Comprobación terminada. No se modificó MongoDB.");
        }
    } finally {
        await adminConnection.close();
    }
} catch (error) {
    // No exponer errores de conexión o comandos del driver que puedan contener información privada.
    console.error("Rotación detenida. Conserva las claves actuales y revisa el resultado con el administrador.");
    process.exitCode = 1;
}