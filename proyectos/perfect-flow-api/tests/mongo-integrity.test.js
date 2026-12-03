/** Requiere replica set local de pruebas. No acepta bases remotas ni una base sin prefijo pf_test_. */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import Profile from "../src/models/WithdrawalProfile.js";
import Control from "../src/models/BankAccountControl.js";
import Action from "../src/models/MerchantAction.js";
import FiscalRfcValidation from "../src/models/FiscalRfcValidation.js";
import BillingEvent from "../src/models/BillingEvent.js";
import BankValidationPolicy from "../src/models/BankValidationPolicy.js";
import BankValidationPolicyChange from "../src/models/BankValidationPolicyChange.js";
import { validateCapturedRfc } from "../src/services/fiscalRfcValidation.service.js";
import { ensureWithdrawalProfile } from "../src/services/withdrawalProfile.service.js";
import {
    setBankAccountBlock,
    isBankAccountBlocked,
} from "../src/services/bankAccountControl.service.js";
import { readBankProviderPolicy, saveBankProviderPolicy } from "../src/services/bankProviderPolicy.service.js";
import { defaultBankProviderPolicy } from "../src/utils/bankProviderPolicy.js";
const uri = process.env.TEST_MONGO_URI;
before(async () => {
    if (!uri) return;
    const url = new URL(uri);
    if (
        url.protocol !== "mongodb:" ||
        !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
        !url.pathname.startsWith("/pf_test_")
    )
        throw new Error("Usa exclusivamente una base local pf_test_ y replica set.");
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
    for (const model of [Profile, Control, Action, FiscalRfcValidation, BillingEvent, BankValidationPolicy, BankValidationPolicyChange]) await model.init();
});
after(async () => {
    if (uri) await mongoose.disconnect();
});
test("Concurrencia real: un perfil por comercio y usuario", { skip: !uri }, async () => {
    const calls = [];
    for (let i = 0; i < 12; i++)
        calls.push(ensureWithdrawalProfile("mongo-tenant", "mongo-user", "ANA GARCIA LOPEZ"));
    const rows = await Promise.all(calls);
    assert.equal(new Set(rows.map((row) => String(row._id))).size, 1);
    assert.equal(
        await Profile.countDocuments({
            clientId: "mongo-tenant",
            websiteUsernameId: "mongo-user",
        }),
        1,
    );
});
test(
    "Transacción real: bloqueo, auditoría, versión e independencia del comercio",
    { skip: !uri },
    async () => {
        const body = {
            clabe: "721180100045293748",
            blocked: true,
            reason: "Revisión de titularidad pendiente",
            version: 0,
        };
        const saved = await setBankAccountBlock("mongo-tenant", body, "operador");
        assert.equal(saved.version, 1);
        assert.equal(await isBankAccountBlocked("mongo-tenant", body.clabe), true);
        assert.equal(await isBankAccountBlocked("otro-comercio", body.clabe), false);
        const replay = await setBankAccountBlock("mongo-tenant", body, "operador");
        assert.equal(replay.version, 1);
        assert.equal(
            await Action.countDocuments({
                clientId: "mongo-tenant",
                action: "clabe_blocked",
            }),
            1,
        );
        await assert.rejects(
            setBankAccountBlock(
                "mongo-tenant",
                Object.assign({}, body, {
                    blocked: false,
                    reason: "Liberación después de comprobar titular",
                }),
                "operador",
            ),
            { code: "ACCOUNT_CONTROL_CHANGED" },
        );
        assert.equal(await isBankAccountBlocked("mongo-tenant", body.clabe), true);
    },
);

test("MongoDB real: evidencia fiscal y cargo SAT son únicos y atómicos", { skip: !uri }, async () => {
    const request = {
        session: { clientId: "mongo-tenant", websiteUsernameId: "mongo-fiscal-user", sessionId: "mongo-fiscal-session" },
        profile: { kycReferenceId: "mongo-identity", fiscalIdentity: { nombres: "ANA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPEZ", fechaNacimiento: "1990-05-15" } },
        rfc: "GALA900515ABC",
        requestId: "mongo-fiscal-request"
    };
    let calls = 0;
    const query = async () => { calls++; return { satValid: true, registeredName: "ANA GARCIA LOPEZ" }; };
    const first = await validateCapturedRfc(request, { query });
    const second = await validateCapturedRfc(request, { query });
    assert.equal(first.status, "verified");
    assert.equal(second.status, "verified");
    assert.equal(calls, 1);
    const scope = { clientId: "mongo-tenant", websiteUsernameId: "mongo-fiscal-user" };
    assert.equal(await FiscalRfcValidation.countDocuments(scope), 1);
    const events = await BillingEvent.find({ ...scope, eventType: "fiscal_rfc_validation" }).lean();
    assert.equal(events.length, 1);
    assert.equal(events[0].referenceId, String(first._id));
    assert.equal(events[0].quantity, 1);
});

test("MongoDB real: cambios concurrentes de política bancaria solo permiten una escritura por versión", { skip: !uri }, async () => {
    const previousKey = process.env.VERIFICAMEX_API_KEY;
    process.env.VERIFICAMEX_API_KEY = "synthetic-mongo-concurrency-key";
    try {
        const actor = { role: "admin", userId: "mongo-admin", username: "mongo-admin" };
        const makePolicy = (timeoutSeconds) => {
            const policy = defaultBankProviderPolicy();
            policy.primaryProvider = "verificamex";
            policy.providers.stp.enabled = false;
            policy.providers.verificamex.enabled = true;
            policy.providers.verificamex.timeoutSeconds = timeoutSeconds;
            return policy;
        };
        // Carrera concurrente desde versión 0 -> 1
        const round1 = await Promise.allSettled([
            saveBankProviderPolicy({ ...makePolicy(12), expectedVersion: 0, changeId: randomUUID(), reason: "Cambio concurrente inicial A" }, actor),
            saveBankProviderPolicy({ ...makePolicy(18), expectedVersion: 0, changeId: randomUUID(), reason: "Cambio concurrente inicial B" }, actor),
        ]);
        const ok1 = round1.filter(item => item.status === "fulfilled");
        const err1 = round1.filter(item => item.status === "rejected");
        assert.equal(ok1.length, 1);
        assert.equal(ok1[0].value.version, 1);
        assert.equal(err1.length, 1);
        assert.equal(err1[0].reason.code, "PROVIDER_POLICY_VERSION_CONFLICT");

        // Carrera concurrente desde versión 1 -> 2
        const round2 = await Promise.allSettled([
            saveBankProviderPolicy({ ...makePolicy(25), expectedVersion: 1, changeId: randomUUID(), reason: "Cambio concurrente actualización A" }, actor),
            saveBankProviderPolicy({ ...makePolicy(30), expectedVersion: 1, changeId: randomUUID(), reason: "Cambio concurrente actualización B" }, actor),
        ]);
        const ok2 = round2.filter(item => item.status === "fulfilled");
        const err2 = round2.filter(item => item.status === "rejected");
        assert.equal(ok2.length, 1);
        assert.equal(ok2[0].value.version, 2);
        assert.equal(err2.length, 1);
        assert.equal(err2[0].reason.code, "PROVIDER_POLICY_VERSION_CONFLICT");

        assert.equal((await readBankProviderPolicy()).version, 2);
        assert.equal(await BankValidationPolicyChange.countDocuments({}), 2);
    } finally {
        if (previousKey === undefined) delete process.env.VERIFICAMEX_API_KEY;
        else process.env.VERIFICAMEX_API_KEY = previousKey;
    }
});
