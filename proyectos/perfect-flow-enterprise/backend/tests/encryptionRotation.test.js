import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { encryptBackofficeSecret, decryptBackofficeSecret } from "../src/services/backofficeSecrets.service.js";
import { encryptEnrollmentSecret, decryptEnrollmentSecret } from "../src/services/mfaEnrollment.crypto.js";
import { rotateEncryptionDocuments, validateRotationKeys } from "../src/services/encryptionRotation.service.js";

const key = () => randomBytes(32).toString("hex");
const keys = { master: { current: key(), next: key() }, mfa: { current: key(), next: key() } };
const activeSession = { inTransaction: () => true };

const fixture = () => {
    const master = value => encryptBackofficeSecret(value, keys.master.current);
    const mfa = value => encryptEnrollmentSecret(value, keys.mfa.current);
    const rows = {
        merchantbackofficesecrets: [{ _id: 1, jwtSecret: master("jwt-fixture"), bridgeSecret: master("bridge-fixture"), reportingSecretHash: "hash-intacto" }],
        merchantdeployments: [{ _id: 2, reportingUri: master("uri-fixture"), infrastructureSecret: master("infra-fixture"), clientId: "2" }],
        adminusers: [{ _id: 3, mfaSecretEncrypted: mfa("JBSWY3DPEBLW64TMMQ======"), mfaEnabled: true, mfaLastAcceptedStep: 42 }],
        mfaenrollments: [{ _id: 4, secretEncrypted: mfa("JBSWY3DPEBLW64TMMQ======"), attempts: 1 }]
    };
    let writes = 0;
    const models = Object.fromEntries(Object.keys(rows).map(name => [name, {
        find() {
            const query = {
                select() { return query; },
                lean() { return query; },
                session() { return query; },
                async *cursor() { for (const row of rows[name]) yield structuredClone(row); }
            };
            return query;
        },
        async updateOne(filter, update, options) {
            assert.equal(options.session, activeSession);
            const row = rows[name].find(item => item._id === filter._id);
            if (!row) return { matchedCount: 0 };
            for (const field of Object.keys(filter)) assert.deepEqual(row[field], filter[field]);
            Object.assign(row, update.$set);
            writes++;
            return { matchedCount: 1 };
        }
    }]));
    return { models, rows, writes: () => writes };
};

test("la comprobación de rotación no modifica ningún registro", async () => {
    const f = fixture();
    const before = structuredClone(f.rows);
    assert.deepEqual(await rotateEncryptionDocuments(keys, { models: f.models }), { verified: 6, pending: 6, updated: 0 });
    assert.deepEqual(f.rows, before);
    assert.equal(f.writes(), 0);
});

test("migra ambos cifrados y conserva los datos y estado original; repetir es idempotente", async () => {
    const f = fixture();
    await assert.rejects(rotateEncryptionDocuments(keys, { models: f.models, apply: true }), /transacción/);
    assert.deepEqual(await rotateEncryptionDocuments(keys, { models: f.models, session: activeSession, apply: true }), { verified: 6, pending: 6, updated: 6 });
    const backoffice = f.rows.merchantbackofficesecrets[0];
    const deployment = f.rows.merchantdeployments[0];
    const user = f.rows.adminusers[0];
    assert.equal(decryptBackofficeSecret(backoffice.jwtSecret, keys.master.next), "jwt-fixture");
    assert.equal(decryptBackofficeSecret(backoffice.bridgeSecret, keys.master.next), "bridge-fixture");
    assert.equal(decryptBackofficeSecret(deployment.reportingUri, keys.master.next), "uri-fixture");
    assert.equal(decryptBackofficeSecret(deployment.infrastructureSecret, keys.master.next), "infra-fixture");
    assert.equal(decryptEnrollmentSecret(user.mfaSecretEncrypted, keys.mfa.next), "JBSWY3DPEBLW64TMMQ======");
    assert.equal(decryptEnrollmentSecret(f.rows.mfaenrollments[0].secretEncrypted, keys.mfa.next), "JBSWY3DPEBLW64TMMQ======");
    assert.equal(user.mfaLastAcceptedStep, 42);
    assert.equal(user.mfaEnabled, true);
    assert.equal(backoffice.reportingSecretHash, "hash-intacto");
    assert.throws(() => decryptEnrollmentSecret(user.mfaSecretEncrypted, keys.mfa.current));
    assert.deepEqual(await rotateEncryptionDocuments(keys, { models: f.models, session: activeSession, apply: true }), { verified: 6, pending: 0, updated: 0 });
    assert.equal(f.writes(), 4);
});

test("un registro ilegible o claves repetidas impiden continuar", async () => {
    const f = fixture();
    f.rows.adminusers[0].mfaSecretEncrypted = encryptEnrollmentSecret("otro", key());
    await assert.rejects(rotateEncryptionDocuments(keys, { models: f.models }), /No se pudo verificar/);
    assert.equal(f.writes(), 0);
    assert.throws(() => validateRotationKeys({ ...keys, master: { current: keys.master.current, next: keys.master.current } }));
});