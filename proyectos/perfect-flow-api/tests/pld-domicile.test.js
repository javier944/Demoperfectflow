import test from "node:test";
import assert from "node:assert/strict";
import PldCase from "../src/models/PldCase.js";
import PldDocument from "../src/models/PldDocument.js";
import PldAudit from "../src/models/PldAudit.js";
import PldIdentitySession from "../src/models/PldIdentitySession.js";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import WithdrawalSession from "../src/models/WithdrawalSession.js";
import { encryptJson, evidenceContext } from "../src/services/pldEvidence.service.js";
import { getCurrentDomicile, saveWithdrawalDomicile, prepareDomicileProof } from "../src/services/pldDomicile.service.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";

test("Domicilio distinto: solicita datos y comprobante, lo vincula al expediente y exige revisión", async () => {
    const previous = process.env.PLD_EVIDENCE_KEY;
    process.env.PLD_EVIDENCE_KEY = "a".repeat(64);
    const memory = installMemoryDatabase([PldCase,PldDocument,PldAudit,PldIdentitySession,WithdrawalProfile,WithdrawalSession]);
    const owner = { clientId:"fixture",websiteUsernameId:"player" };
    const identity = { ...owner,sessionId:"identity",providerId:"fixture-provider" };
    const name = "ANA MARIA GARCIA LOPEZ";
    const address = { street:"CALLE PRUEBA",exteriorNumber:"12",neighborhood:"CENTRO",postalCode:"06000",municipality:"CUAUHTEMOC",city:"CIUDAD DE MEXICO",state:"CDMX",country:"MEXICO" };
    const proof = Buffer.from("%PDF-1.4\nfixture\n%%EOF");
    const body = { matchesIne:false,address,mimeType:"application/pdf",contentBase64:proof.toString("base64") };
    let stored = 0;
    const save = async (session, input) => saveWithdrawalDomicile({ owner, session, body:input, requestId:"fixture" }, { store:async (scope,file,load) => {
        stored++; assert.deepEqual(scope,{...owner,sessionId:"documents"}); assert.deepEqual(await load(),proof);
        return { providerFileId:file.id,type:file.file_type,mimeType:file.mime_type,size:file.size,digest:"d".repeat(64),storageId:"e".repeat(64) };
    } });
    try {
        await PldIdentitySession.create({ ...identity,status:"verified",customerName:name,idempotencyKey:"fixture",consent:"fixture",evidenceStatus:"complete",
            identity:encryptJson({ legalName:name,expiryYear:2099,address:"Domicilio anterior" },evidenceContext(identity,"identity")) });
        await WithdrawalProfile.create({ ...owner,customerName:name,webSiteKycStatus:"verified",kycReferenceId:identity.providerId });
        await PldCase.create({ ...owner,identitySessionId:identity.sessionId });
        const session = await WithdrawalSession.create({ ...owner,sessionId:"withdrawal",customerName:name,status:"pending",portalClosedAt:null,expiresAt:new Date(Date.now()+60000),
            pendingPldAccount:{clabe:"721180100045293748",verificationId:"fixture",identityFingerprint:"fixture",requestedAt:new Date()} });
        assert.equal((await getCurrentDomicile(owner)).state.ineAddress,"DOMICILIO ANTERIOR");
        assert.throws(()=>prepareDomicileProof({...body,contentBase64:Buffer.from("not pdf").toString("base64")}),{code:"PLD_DOCUMENT_INVALID"});
        await assert.rejects(save(session,{matchesIne:false,address}),{code:"PLD_DOCUMENT_INVALID"});
        assert.equal(stored,0);
        assert.equal((await save(session,body)).status,"pending_review");
        const state = (await getCurrentDomicile(owner)).state;
        assert.equal(state.status,"pending_review");
        assert.equal(state.saved.address.city,"CIUDAD DE MEXICO");
        assert.equal(await PldDocument.countDocuments({...owner,category:"address_proof",documentId:state.saved.documentId}),1);
        assert.equal(await PldAudit.countDocuments({...owner,action:"domicile_confirmed",withdrawalSessionId:session.sessionId}),1);
        assert.equal((await save(session,body)).reused,true); assert.equal(stored,1);
        await PldDocument.updateOne({...owner,documentId:state.saved.documentId},{$set:{status:"rejected"}});
        assert.equal((await getCurrentDomicile(owner)).state.status,"rejected");
        await assert.rejects(save(session,body),{code:"PLD_DOMICILE_DOCUMENT_REUSED"});
        await PldDocument.updateOne({...owner,documentId:state.saved.documentId},{$set:{status:"accepted"}});
        assert.equal((await getCurrentDomicile(owner)).state.status,"accepted");
    } finally { memory.restore(); if(previous===undefined)delete process.env.PLD_EVIDENCE_KEY; else process.env.PLD_EVIDENCE_KEY=previous; }
});
