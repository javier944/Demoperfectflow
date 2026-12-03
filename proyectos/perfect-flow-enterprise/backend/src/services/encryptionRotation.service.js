import MerchantBackofficeSecret from "../models/MerchantBackofficeSecret.js";
import MerchantDeployment from "../models/MerchantDeployment.js";
import AdminUser from "../models/AdminUser.js";
import MfaEnrollment from "../models/MfaEnrollment.js";
import { encryptBackofficeSecret, decryptBackofficeSecret } from "./backofficeSecrets.service.js";
import { encryptEnrollmentSecret, decryptEnrollmentSecret } from "./mfaEnrollment.crypto.js";

const rotationModels = {
    merchantbackofficesecrets: MerchantBackofficeSecret,
    merchantdeployments: MerchantDeployment,
    adminusers: AdminUser,
    mfaenrollments: MfaEnrollment
};

const areas = [
    { collection: "merchantbackofficesecrets", fields: ["jwtSecret", "bridgeSecret"], key: "master", encrypt: encryptBackofficeSecret, decrypt: decryptBackofficeSecret },
    { collection: "merchantdeployments", fields: ["reportingUri", "infrastructureSecret"], key: "master", encrypt: encryptBackofficeSecret, decrypt: decryptBackofficeSecret },
    { collection: "adminusers", fields: ["mfaSecretEncrypted"], key: "mfa", encrypt: encryptEnrollmentSecret, decrypt: decryptEnrollmentSecret },
    { collection: "mfaenrollments", fields: ["secretEncrypted"], key: "mfa", encrypt: encryptEnrollmentSecret, decrypt: decryptEnrollmentSecret }
];

/** Los dos conjuntos de claves deben ser distintos e independientes. */
export const validateRotationKeys = keys => {
    const all = [keys.master.current, keys.master.next, keys.mfa.current, keys.mfa.next];
    if (all.some(key => typeof key !== "string" || !/^[a-f0-9]{64}$/i.test(key)) ||
        new Set(all.map(key => key.toLowerCase())).size !== all.length) {
        throw new Error("Configura cuatro claves hexadecimales de 64 caracteres, diferentes entre sí.");
    }
};

/** Conserva exactamente el contenido protegido. Permite repetir una migración ya confirmada. */
export const rotateEncryptedValue = (value, area, keys) => {
    try {
        area.decrypt(value, keys.next);
        return { value, changed: false };
    } catch {
        let plain;
        try {
            plain = area.decrypt(value, keys.current);
        } catch {
            throw new Error("No se pudo verificar un valor cifrado en " + area.collection + ". No se cambiarán los registros.");
        }
        const encrypted = area.encrypt(plain, keys.next);
        if (area.decrypt(encrypted, keys.next) !== plain) throw new Error("Falló la verificación del cifrado nuevo.");
        return { value: encrypted, changed: true };
    }
};

/** Verifica todos los valores; cuando se aplica, la transacción del llamador protege todas las escrituras. */
export const rotateEncryptionDocuments = async (keys, { session, apply = false, models = rotationModels } = {}) => {
    validateRotationKeys(keys);
    if (apply && !session?.inTransaction()) throw new Error("La rotación requiere una transacción activa.");
    const summary = { verified: 0, pending: 0, updated: 0 };
    for (const area of areas) {
        const Model = models[area.collection];
        const fields = ["_id", ...area.fields, ...area.fields.map(field => "+" + field)].join(" ");
        const query = Model.find({ $or: area.fields.map(field => ({ [field]: { $exists: true, $ne: null } })) })
            .select(fields)
            .lean();
        if (session) query.session(session);
        const documents = query.cursor();
        for await (const document of documents) {
            const changes = {};
            const filter = { _id: document._id };
            for (const field of area.fields) {
                if (document[field] === null || document[field] === undefined) continue;
                const result = rotateEncryptedValue(document[field], area, keys[area.key]);
                summary.verified++;
                if (result.changed) {
                    summary.pending++;
                    changes[field] = result.value;
                    filter[field] = document[field];
                }
            }
            if (apply && Object.keys(changes).length) {
                const result = await Model.updateOne(filter, { $set: changes }, { session });
                if (result.matchedCount !== 1) throw new Error("Un registro cambió durante la rotación. Vuelve a comprobar.");
                summary.updated += Object.keys(changes).length;
            }
        }
    }
    return summary;
};