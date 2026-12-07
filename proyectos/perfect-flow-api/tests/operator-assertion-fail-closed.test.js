/** Pruebas de regresión de resolución fail-closed, legado, rotación y aprovisionamiento de aserción de operador en API. */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
    sealOperatorAssertionSecret,
    resolveOperatorAssertionCredentialForClient,
    resolveOperatorAssertionSecretForClient
} from "../src/utils/backofficeOperatorAssertion.js";
import { upsertOperatorAssertionCredential } from "../src/controllers/backofficeInternal.controller.js";
import BackofficeBridgeCredential from "../src/models/BackofficeBridgeCredential.js";

const EVIDENCE_KEY = "a".repeat(64);
const LEGACY_ENV_SECRET = "1".repeat(64);
const MERCHANT_SECRET_V1 = "2".repeat(64);
const MERCHANT_SECRET_V2 = "3".repeat(64);
const BRIDGE_SECRET = "4".repeat(64);

const makeStore = (behavior) => ({
    findOne(query) {
        return {
            select() {
                return {
                    async lean() {
                        return behavior(query);
                    }
                };
            }
        };
    }
});

test("1. Sin credencial provisionada en comercio utiliza secreto legacy de entorno con atribución legacy_env", async () => {
    const store = makeStore(async () => null);
    const res = await resolveOperatorAssertionCredentialForClient("merchant-legacy", {
        PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET: LEGACY_ENV_SECRET,
        IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY
    }, store);
    assert.equal(res.source, "legacy_env");
    assert.equal(res.secret, LEGACY_ENV_SECRET);
});

test("2. Con credencial provisionada en comercio usa el secreto cifrado por comercio y soporta rotación", async () => {
    const env = {
        PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET: LEGACY_ENV_SECRET,
        IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY
    };
    let currentEncrypted = sealOperatorAssertionSecret("merchant-1", MERCHANT_SECRET_V1, env);
    const store = makeStore(async () => ({
        clientId: "merchant-1",
        active: true,
        secretHash: createHash("sha256").update(BRIDGE_SECRET).digest("hex"),
        operatorAssertionConfigured: true,
        operatorAssertionSecretEncrypted: currentEncrypted
    }));

    const v1 = await resolveOperatorAssertionCredentialForClient("merchant-1", env, store);
    assert.equal(v1.source, "merchant_provisioned");
    assert.equal(v1.secret, MERCHANT_SECRET_V1);

    currentEncrypted = sealOperatorAssertionSecret("merchant-1", MERCHANT_SECRET_V2, env);
    const v2 = await resolveOperatorAssertionSecretForClient("merchant-1", env, store);
    assert.equal(v2, MERCHANT_SECRET_V2);
});

test("3. Fallo de persistencia o descifrado falla cerrado (503) y jamás recurre silenciosamente al secreto legacy de entorno", async () => {
    const env = {
        PERFECT_FLOW_BACKOFFICE_OPERATOR_SECRET: LEGACY_ENV_SECRET,
        IDENTITY_SERVICE_EVIDENCE_KEY: EVIDENCE_KEY
    };

    // Error técnico de DB
    const brokenDbStore = makeStore(async () => { throw new Error("MongoNetworkError"); });
    await assert.rejects(
        () => resolveOperatorAssertionSecretForClient("merchant-1", env, brokenDbStore),
        err => err.status === 503 && err.code === "OPERATOR_ASSERTION_CREDENTIAL_UNAVAILABLE"
    );

    // Registro marcado como configurado pero sin ciphertext
    const corruptStore = makeStore(async () => ({
        clientId: "merchant-1",
        active: true,
        operatorAssertionConfigured: true,
        operatorAssertionSecretEncrypted: null
    }));
    await assert.rejects(
        () => resolveOperatorAssertionSecretForClient("merchant-1", env, corruptStore),
        err => err.status === 503 && err.code === "OPERATOR_ASSERTION_CREDENTIAL_CORRUPT"
    );

    // Error de descifrado (clave incorrecta o ciphertext alterado)
    const badCipherStore = makeStore(async () => ({
        clientId: "merchant-1",
        active: true,
        operatorAssertionConfigured: true,
        operatorAssertionSecretEncrypted: Buffer.from("corrupted-ciphertext").toString("base64")
    }));
    await assert.rejects(
        () => resolveOperatorAssertionSecretForClient("merchant-1", env, badCipherStore),
        err => err.status === 503 && err.code === "OPERATOR_ASSERTION_DECRYPT_FAILED"
    );
});

test("4. upsertOperatorAssertionCredential registra clave de operador sin modificar secretHash del puente y rechaza coincidencia", async () => {
    const prevKey = process.env.IDENTITY_SERVICE_EVIDENCE_KEY;
    process.env.IDENTITY_SERVICE_EVIDENCE_KEY = EVIDENCE_KEY;
    const origFindOne = BackofficeBridgeCredential.findOne;
    const origUpdateOne = BackofficeBridgeCredential.updateOne;
    const updates = [];
    const bridgeHash = createHash("sha256").update(BRIDGE_SECRET).digest("hex");

    BackofficeBridgeCredential.findOne = () => ({
        select: () => ({
            lean: async () => ({ clientId: "merchant-existing", active: true, secretHash: bridgeHash })
        })
    });
    BackofficeBridgeCredential.updateOne = async (filter, update) => {
        updates.push({ filter, update });
        return { matchedCount: 1, modifiedCount: 1 };
    };

    const mockRes = () => ({
        statusCode: 200,
        body: null,
        locals: {},
        status(c) { this.statusCode = c; return this; },
        json(b) { this.body = b; return this; }
    });

    try {
        // Rechaza coincidencia con secreto del puente
        const sameRes = mockRes();
        await upsertOperatorAssertionCredential(
            { params: { clientId: "merchant-existing" }, body: { operatorAssertionSecret: BRIDGE_SECRET }, requestId: "r-same" },
            sameRes,
            () => {}
        );
        assert.equal(sameRes.statusCode, 400);
        assert.equal(sameRes.body.code, "INVALID_OPERATOR_ASSERTION_SECRET");
        assert.equal(updates.length, 0);

        // Activa clave independiente sin tocar secretHash
        const okRes = mockRes();
        await upsertOperatorAssertionCredential(
            { params: { clientId: "merchant-existing" }, body: { operatorAssertionSecret: MERCHANT_SECRET_V1 }, requestId: "r-ok" },
            okRes,
            () => {}
        );
        assert.equal(okRes.statusCode, 200);
        assert.equal(okRes.body.data.operatorAssertionConfigured, true);
        assert.equal(updates.length, 1);
        assert.equal(updates[0].update.$set.secretHash, undefined);
        assert.equal(updates[0].update.$set.operatorAssertionConfigured, true);
    } finally {
        BackofficeBridgeCredential.findOne = origFindOne;
        BackofficeBridgeCredential.updateOne = origUpdateOne;
        if (prevKey === undefined) delete process.env.IDENTITY_SERVICE_EVIDENCE_KEY;
        else process.env.IDENTITY_SERVICE_EVIDENCE_KEY = prevKey;
    }
});
