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
import IdentityProviderPolicy from "../src/models/IdentityProviderPolicy.js";
import IdentityProviderPolicyChange from "../src/models/IdentityProviderPolicyChange.js";
import PldIdentitySession from "../src/models/PldIdentitySession.js";
import PldAudit from "../src/models/PldAudit.js";
import { validateCapturedRfc } from "../src/services/fiscalRfcValidation.service.js";
import { ensureWithdrawalProfile } from "../src/services/withdrawalProfile.service.js";
import {
    setBankAccountBlock,
    isBankAccountBlocked,
} from "../src/services/bankAccountControl.service.js";
import { readBankProviderPolicy, saveBankProviderPolicy } from "../src/services/bankProviderPolicy.service.js";
import { defaultBankProviderPolicy } from "../src/utils/bankProviderPolicy.js";
import { readIdentityProviderPolicy, saveIdentityProviderPolicy } from "../src/services/identityProviderPolicy.service.js";
import { defaultIdentityProviderPolicy } from "../src/utils/identityProviderPolicy.js";
import { recordPldBilling, recordPldExecutionStep } from "../src/services/pldOperationalEvents.service.js";
import { openAwsIdentityCapture } from "../src/services/pldAwsIdentity.service.js";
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
    for (const model of [Profile, Control, Action, FiscalRfcValidation, BillingEvent, BankValidationPolicy, BankValidationPolicyChange, IdentityProviderPolicy, IdentityProviderPolicyChange, PldIdentitySession, PldAudit]) await model.init();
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

test("Concurrencia real en MongoDB: cambios simultáneos de política de identidad PLD conservan versión única y auditoría íntegra", { skip: !uri }, async () => {
    const keys = ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_REGION", "AWS_REKOGNITION_LIVENESS_REGION", "AWS_LIVENESS_STREAM_ROLE_ARN", "VERIFICAMEX_API_KEY"];
    const prev = Object.fromEntries(keys.map(k => [k, process.env[k]]));
    Object.assign(process.env, {
        AWS_ACCESS_KEY_ID: "synthetic-key",
        AWS_SECRET_ACCESS_KEY: "synthetic-secret",
        AWS_REGION: "us-east-2",
        AWS_REKOGNITION_LIVENESS_REGION: "us-east-1",
        AWS_LIVENESS_STREAM_ROLE_ARN: "arn:aws:iam::123456789012:role/perfectflow-liveness-fixture",
        VERIFICAMEX_API_KEY: "token-sintetico-mongo-identity",
    });
    const actor = { role: "admin", userId: "mongo-admin", username: "admin-mongo" };
    const makeIdPolicy = timeoutSeconds => {
        const policy = defaultIdentityProviderPolicy();
        // La captura AWS aún no se puede activar. La concurrencia se comprueba con el proveedor operativo.
        policy.providers.verificamex.timeoutSeconds = timeoutSeconds;
        return policy;
    };
    try {
        const round1 = await Promise.allSettled([
            saveIdentityProviderPolicy({ ...makeIdPolicy(12), expectedVersion: 0, changeId: randomUUID(), reason: "Identidad concurrente inicial A" }, actor),
            saveIdentityProviderPolicy({ ...makeIdPolicy(18), expectedVersion: 0, changeId: randomUUID(), reason: "Identidad concurrente inicial B" }, actor),
        ]);
        const ok1 = round1.filter(item => item.status === "fulfilled");
        const err1 = round1.filter(item => item.status === "rejected");
        assert.equal(ok1.length, 1);
        assert.equal(ok1[0].value.version, 1);
        assert.equal(err1.length, 1);
        assert.equal(err1[0].reason.status, 409);
        const persisted = await readIdentityProviderPolicy();
        assert.equal(persisted.version, 1);
        assert.equal(Object.keys(persisted.serviceAssignments).length, 6);
        assert.ok(Object.values(persisted.serviceAssignments).every(value => value === "verificamex"));
        assert.equal(await IdentityProviderPolicyChange.countDocuments({}), 1);
    } finally {
        for (const [k, v] of Object.entries(prev)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    }
});

test("MongoDB real: una referencia de identidad conserva un único concepto aunque se registren modos concurrentemente", { skip: !uri }, async () => {
    const owner = { clientId: "mongo-tenant", websiteUsernameId: "mongo-identity-billing" };
    const row = { ...owner, sessionId: randomUUID(), providerId: "fixture-confirmed" };
    // Se protege la unicidad por sesión incluso si llegan dos observadores con distinto modo.
    await Promise.all([
        recordPldBilling({ ...row, providerMode: "aws_verificamex_hybrid" }, "FINISHED"),
        recordPldBilling({ ...row, providerMode: "verificamex_v3" }, "FINISHED")
    ]);
    const events = await BillingEvent.find({ ...owner, referenceId: row.sessionId }).lean();
    assert.equal(events.length, 1);
    assert.equal(events[0].billingKey, `pld_identity_session:${row.sessionId}`);
    assert.equal(events[0].quantity, 1);
});


test("MongoDB real: completar pasos observados conserva cantidad comercial y una referencia", { skip: !uri }, async () => {
    const row = { clientId: "mongo-tenant", websiteUsernameId: "mongo-identity-cost", sessionId: randomUUID(),
        providerId: "fixture-aws", providerMode: "aws_verificamex_hybrid", policySnapshot: { version: 6 } };
    await recordPldBilling(row, "FINISHED", [{ provider: "aws", service: "face_liveness", status: "accepted" }]);
    const firstPage = { provider: "aws", service: "ine_ocr_front", status: "accepted" };
    await recordPldExecutionStep(row, firstPage);
    await recordPldExecutionStep(row, firstPage);
    await recordPldExecutionStep(row, { provider: "aws", service: "ine_ocr_back", status: "uncertain" });
    await recordPldBilling(row, "FINISHED");
    const events = await BillingEvent.find({ clientId: row.clientId, referenceId: row.sessionId }).lean();
    assert.equal(events.length, 1);
    assert.equal(events[0].quantity, 1);
    assert.equal(events[0].providerExecution.policyVersion, 6);
    assert.deepEqual(events[0].providerExecution.steps.map(step => step.status), ["accepted", "accepted", "uncertain"]);
});

test("MongoDB real: una sola autorización Face Liveness por identidad, sin guardar credenciales temporales", { skip: !uri }, async () => {
    const env = {
        AWS_ACCESS_KEY_ID: "synthetic-access-key", AWS_SECRET_ACCESS_KEY: "synthetic-secret-key", AWS_REGION: "us-east-1",
        AWS_REKOGNITION_LIVENESS_REGION: "us-east-1", AWS_LIVENESS_CAPTURE_ENABLED: "false",
        AWS_LIVENESS_STREAM_ROLE_ARN: "arn:aws:iam::123456789012:role/perfectflow-liveness-fixture"
    };
    const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    try {
        const withdrawalSessionId = randomUUID();
        const row = await PldIdentitySession.create({
            clientId: "mongo-tenant", websiteUsernameId: "mongo-aws-portal", sessionId: randomUUID(), idempotencyKey: randomUUID(),
            customerName: "ANA GARCIA LOPEZ", activeKey: randomUUID(), consent: { synthetic: true }, providerMode: "aws_verificamex_hybrid",
            status: "open", providerStatus: "PREPARED", awsWithdrawalSessionId: withdrawalSessionId,
            awsLivenessRegion: "us-east-1", awsPreparationExpiresAt: new Date(Date.now() + 60000)
        });
        let stsCalls = 0, awsCalls = 0;
        const aws = {
            stsClient: { send: async () => {
                stsCalls++;
                return { Credentials: { AccessKeyId: "fixture-access-only", SecretAccessKey: "fixture-private-stream-secret",
                    SessionToken: "fixture-private-stream-token", Expiration: new Date(Date.now() + 900000) } };
            } },
            livenessClient: { send: async command => {
                assert.equal(command.constructor.name, "CreateFaceLivenessSessionCommand");
                awsCalls++;
                return { SessionId: randomUUID() };
            } }
        };
        const [first, second] = await Promise.allSettled([
            openAwsIdentityCapture(row.toObject(), { withdrawalSessionId }, { aws }),
            openAwsIdentityCapture(row.toObject(), { withdrawalSessionId }, { aws })
        ]);
        const results = [first, second];
        assert.equal(results.filter(item => item.status === "fulfilled").length, 1);
        assert.equal(results.find(item => item.status === "rejected").reason.code, "AWS_LIVENESS_CAPTURE_ALREADY_STARTED");
        assert.equal(stsCalls, 1);
        assert.equal(awsCalls, 1);
        const persisted = await PldIdentitySession.findById(row._id).lean();
        assert.ok(persisted.awsCredentialsIssuedAt);
        assert.equal(persisted.awsLivenessSessionId, results.find(item => item.status === "fulfilled").value.awsLiveness.sessionId);
        const raw = JSON.stringify(await PldIdentitySession.collection.findOne({ _id: row._id }));
        assert.ok(!raw.includes("fixture-private-stream-secret"));
        assert.ok(!raw.includes("fixture-private-stream-token"));
        assert.equal(await PldAudit.countDocuments({ sessionId: row.sessionId, action: "identity_aws_capture_authorized" }), 1);
        assert.equal(await BillingEvent.countDocuments({ referenceId: row.sessionId }), 0);
    } finally {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
});
