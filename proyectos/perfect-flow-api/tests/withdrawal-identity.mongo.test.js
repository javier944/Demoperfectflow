/** Persistencia y concurrencia en una base Mongo local aleatoria; proveedores simulados. */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import WithdrawalIdentityCheck from "../src/models/WithdrawalIdentityCheck.js";
import StandaloneIdentityOperation from "../src/models/StandaloneIdentityOperation.js";
import StandaloneIdentityServicePolicy from "../src/models/StandaloneIdentityServicePolicy.js";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import BillingEvent from "../src/models/BillingEvent.js";
import { defaultRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { generarRfc } from "../src/services/rfc.service.js";
import { defaultStandaloneIdentityServices, saveStandaloneIdentityPolicy } from "../src/services/standaloneIdentityPolicy.service.js";
import { runStandaloneIdentityOperation } from "../src/services/standaloneIdentityOperation.service.js";
import { submitWithdrawalIdentityDocument, getWithdrawalIdentityStatus, requireWithdrawalIdentity } from "../src/services/withdrawalIdentity.service.js";

const suppliedUri = process.env.PF_TEST_MONGO_URI;
let databaseName = null;
const env = { IDENTITY_SERVICE_EVIDENCE_KEY: "a".repeat(64), VERIFICAMEX_API_KEY: "fixture-only", PLD_IDENTITY_ENABLED: "false" };
const actor = { userId:"fixture", username:"fixture", role:"admin" };
const fields = { nombres:"LUIS", primer_apellido:"PEREZ", segundo_apellido:"LOPEZ", fecha_nacimiento:"1990-01-01",
    curp:"PELL900101HDFRPS09", vigencia:String(new Date().getUTCFullYear() + 2) };
const rfc = generarRfc({ nombres:fields.nombres, apellidoPaterno:fields.primer_apellido, apellidoMaterno:fields.segundo_apellido, fechaNacimiento:fields.fecha_nacimiento }).rfc;
const image = { mimeType:"image/png", base64:Buffer.from("89504e470d0a1a0a", "hex").toString("base64") };
const owner = { clientId:"withdrawal-mongo-fixture", websiteUsernameId:"fixture-user" };
const bankId = "1".repeat(24);
const profile = { ...owner, customerName:"LUIS PEREZ LOPEZ", webSiteKycStatus:"verified", kycReferenceId:"fixture",
    fiscalIdentity:{ nombres:fields.nombres, apellidoPaterno:fields.primer_apellido, apellidoMaterno:fields.segundo_apellido, fechaNacimiento:fields.fecha_nacimiento, rfc } };
const account = { clabe:"1".repeat(18), beneficiaryName:profile.customerName, accountVerificationId:bankId };
const session = { ...owner, sessionId:randomUUID(), createdAt:new Date(), withdrawalAmount:100, currency:"MXN" };

before(async () => {
    if (!suppliedUri) return;
    const uri = new URL(suppliedUri);
    if (uri.protocol !== "mongodb:" || !["localhost","127.0.0.1","[::1]"].includes(uri.hostname) ||
        uri.username || uri.password || !/^\/pf_test_[a-zA-Z0-9_]+$/.test(uri.pathname) ||
        [...uri.searchParams.keys()].some(key => !["replicaSet","directConnection"].includes(key))) {
        throw new Error("Usa sólo una réplica local y un nombre pf_test_ temporal.");
    }
    databaseName = "pf_test_withdrawal_identity_" + randomUUID().replaceAll("-", "");
    uri.pathname = "/" + databaseName;
    await mongoose.connect(uri.toString(), { serverSelectionTimeoutMS:5000 });
    const info = await mongoose.connection.db.admin().command({hello:1});
    assert.ok(info.setName, "La prueba requiere replica set local.");
    for (const model of [WithdrawalIdentityCheck, StandaloneIdentityOperation, StandaloneIdentityServicePolicy, MerchantRiskPolicy, BillingEvent]) await model.init();
});
after(async () => {
    if (mongoose.connection.readyState === 1 && databaseName && mongoose.connection.db.databaseName === databaseName) {
        await mongoose.connection.dropDatabase();
    }
    if (suppliedUri) await mongoose.disconnect();
});

test("Mongo local: doce capturas concurrentes de un retiro persisten un check, un resultado cifrado y un cargo", { skip:!suppliedUri }, async () => {
    const services = defaultStandaloneIdentityServices();
    services.ine_ocr_front = { enabled:true, primaryProvider:"verificamex", fallbackProvider:null, timeoutSeconds:20 };
    await saveStandaloneIdentityPolicy(owner.clientId, { expectedVersion:0, changeId:randomUUID(), reason:"Fixture sintético de validación", services }, actor, {}, env);
    await MerchantRiskPolicy.create({ clientId:owner.clientId, version:1, updatedBy:"fixture", settings:{
        ...defaultRiskPolicy(), pldEnabled:false, withdrawalIdentityEnabled:true, withdrawalIdentityServices:{ ine_ocr_front:true },
        withdrawalIdentityNumber:1, withdrawalIdentityAccumulatedAmount:0, withdrawalIdentityValidityDays:0
    } });
    let calls = 0;
    const deps = {
        env, reusablePld:async () => false,
        bank:{ findOne: () => ({ select:() => ({ lean:async () => ({ _id:bankId, verifiedBeneficiaryName:profile.customerName,
            taxId:rfc, source:"manual", bankProvider:"verificamex", bankEvidenceConfirmed:true }) }) }) },
        runOperation:request => runStandaloneIdentityOperation(request,{ env, execute:async () => {
            calls++;
            await new Promise(resolve => setTimeout(resolve,30));
            return { side:"front", fields };
        } })
    };
    assert.equal((await getWithdrawalIdentityStatus(session,profile,account,undefined,deps)).ready,false);
    await Promise.all(Array.from({length:12}, () => submitWithdrawalIdentityDocument(session,profile,account,{side:"front",image,consent:true},deps)));
    const final = await requireWithdrawalIdentity(session,profile,account,undefined,deps);
    assert.equal(final.ready,true);
    assert.equal(calls,1);
    const rows = await WithdrawalIdentityCheck.find(owner).select("+frontEvidence").lean();
    assert.equal(rows.length,1);
    assert.equal(rows[0].status,"verified");
    assert.equal(typeof rows[0].frontEvidence,"string");
    assert(!rows[0].frontEvidence.includes(image.base64));
    const referenceId = rows[0].operationRefs.ine_ocr_front;
    assert.match(referenceId,/^[a-f0-9-]{36}$/);
    const operations = await StandaloneIdentityOperation.find(owner).select("+encryptedResult").lean();
    assert.equal(operations.length,1);
    assert.equal(operations[0].operationId,referenceId);
    assert.equal(operations[0].status,"completed");
    assert(!JSON.stringify(operations[0]).includes(fields.curp));
    const billed = await BillingEvent.find(owner).lean();
    assert.equal(billed.length,1);
    assert.equal(billed[0].eventType,"identity_ocr_front");
    assert.equal(billed[0].referenceId,referenceId);
    assert.equal((await submitWithdrawalIdentityDocument(session,profile,account,{side:"front",image,consent:true},deps)).ready,true);
    assert.equal(calls,1);
    const another = { ...session, sessionId:randomUUID() };
    assert.equal((await getWithdrawalIdentityStatus(another,profile,account,undefined,deps)).ready,false);
    await MerchantRiskPolicy.updateOne({clientId:owner.clientId}, { $set: {"settings.withdrawalIdentityValidityDays":30} });
    assert.equal((await getWithdrawalIdentityStatus(another,profile,account,undefined,deps)).reused,true);
    // Una verificación sin resultado persistente deja de acreditar el retiro, sin repetir cargos.
    await StandaloneIdentityOperation.updateOne({clientId:owner.clientId,operationId:referenceId}, { $unset:{encryptedResult:1} });
    await assert.rejects(requireWithdrawalIdentity(session,profile,account,undefined,deps), { code:"WITHDRAWAL_IDENTITY_REQUIRED" });
    assert.equal(calls,1);
    assert.equal(await BillingEvent.countDocuments(owner),1);
});