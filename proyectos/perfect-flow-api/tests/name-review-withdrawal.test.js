import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { randomUUID } from "node:crypto";
import AccountVerification from "../src/models/AccountVerification.js";
import WithdrawalSession from "../src/models/WithdrawalSession.js";
import WithdrawalTransaction from "../src/models/WithdrawalTransaction.js";
import WithdrawalIdentityCheck from "../src/models/WithdrawalIdentityCheck.js";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import BillingEvent from "../src/models/BillingEvent.js";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import RiskAlert from "../src/models/RiskAlert.js";
import StandaloneIdentityServicePolicy from "../src/models/StandaloneIdentityServicePolicy.js";
import { defaultRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { defaultStandaloneIdentityServices } from "../src/services/standaloneIdentityPolicy.service.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { withProfileContactFixture } from "./helpers/profileFixtures.js";
import { seedMerchant, authorizeProcessor } from "./helpers/authFixtures.js";

for (const mode of ["balanced", "flexible"]) test(mode + ": ISAS/ISLAS permite recopilar evidencia sin autorizar, reescribir el perfil o duplicar cargos", async () => {
    const owner={ clientId:"fixture-name-review",websiteUsernameId:"fixture-user" };
    const registered="JAVIER ANTONIO BENITEZ ISAS";
    const bankName="JAVIER ANTONIO BENITEZ ISLAS";
    const clabe="721180100045293748";
    const env={ PLD_IDENTITY_ENABLED:"false",IDENTITY_SERVICE_EVIDENCE_KEY:"a".repeat(64),
        VERIFICAMEX_API_KEY:"synthetic-not-real",PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET:"b".repeat(64),
        NODE_ENV:"test",PERFECT_FLOW_ENABLE_POLLING:"false" };
    const previous=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
    const prevUrl=process.env.PERFECT_FLOW_PUBLIC_URL;
    Object.assign(process.env,env);
    const app=(await import("../src/app.js")).default;
    const memory=installMemoryDatabase(Object.values(mongoose.models));
    const server=app.listen(0,"127.0.0.1");
    await new Promise(resolve=>server.once("listening",resolve));
    const base="http://127.0.0.1:"+server.address().port;
    process.env.PERFECT_FLOW_PUBLIC_URL=base;
    const apiKey="fixture-name-review-api-key";
    const originalFetch=globalThis.fetch;
    let providerCalls=0;
    globalThis.fetch=async (input,options)=>{
        const url=new URL(input instanceof Request?input.url:String(input));
        if(url.hostname==="api.verificamex.com"){
            assert.equal(url.pathname,"/identity/v1/ocr/obverse");
            providerCalls++;
            const fields={Name:"JAVIER ANTONIO",FatherSurname:"BENITEZ",MotherSurname:"ISLAS",
                DateOfBirth:"15/05/1990",PersonalNumber:"BEIJ900515HDFNLS09",DateOfExpiry:"31/12/2032"};
            return new Response(JSON.stringify({data:{object:"obverse_ocr_readings",
                parse_ocr:Object.entries(fields).map(([type,value])=>({type,value,source:"OCR"}))}}),
                {status:200,headers:{"Content-Type":"application/json"}});
        }
        return originalFetch(input,options);
    };
    const request=async(path,body,key)=>{
        const response=await originalFetch(base+path,{method:body===undefined?"GET":"POST",
            headers:{"Content-Type":"application/json","X-Client-Id":owner.clientId,"X-API-Key":apiKey,...(key?{"Idempotency-Key":key}:{})},
            ...(body===undefined?{}:{body:JSON.stringify(withProfileContactFixture(path, body))})});
        return {status:response.status,data:await response.json()};
    };
    const payload={...owner,customerName:registered,withdrawalAmount:100,currency:"MXN"};
    try{
        await seedMerchant(owner.clientId,apiKey);
        await authorizeProcessor(owner.clientId,"configured-processor");
        const services=defaultStandaloneIdentityServices();
        services.ine_ocr_front={enabled:true,primaryProvider:"verificamex",fallbackProvider:null,timeoutSeconds:20};
        await StandaloneIdentityServicePolicy.create({clientId:owner.clientId,version:1,services,changeId:randomUUID(),
            payloadHash:"fixture-policy",actor:{userId:"fixture",role:"admin"},reason:"Prueba de revisión nominal",changedAt:new Date()});
        await MerchantRiskPolicy.create({clientId:owner.clientId,version:1,updatedBy:"fixture",
            settings:{...defaultRiskPolicy(),pldEnabled:false,identityMatchMode:mode,withdrawalIdentityEnabled:true,
                withdrawalIdentityServices:{ine_ocr_front:true},withdrawalIdentityNumber:1,withdrawalIdentityValidityDays:0}});
        assert.equal((await request("/api/v1/rfc/profile",{...payload,phone:"+12025550123",email:"review@example.test",
            nombres:"JAVIER ANTONIO",apellidoPaterno:"BENITEZ",apellidoMaterno:"ISAS",fechaNacimiento:"1990-05-15",
            webSiteKycStatus:"verified",kycProvider:"fixture",kycReferenceId:"fixture-kyc"})).status,200);
        // Representa KYC de simulación ya persistido por el laboratorio; el API de aprovisionamiento conserva sus restricciones.
        const bank={...payload,beneficiaryName:bankName,transactionId:"fixture-deposit-review",paymentProcessor:"configured-processor",
            amount:1000,clabe,confirmedData:true};
        assert.equal((await request("/api/v1/deposits",bank)).status,201);
        await request("/api/v1/accounts/verified",bank);
        const opened=await request("/api/v1/withdrawals/session",payload,"fixture-review-withdrawal");
        assert.equal(opened.status,201,JSON.stringify(opened.data));
        const portal="/withdrawal-api/"+(opened.data.portalKey||opened.data.sessionId);
        const state=await request(portal+"/state");
        assert.equal(state.data.scenario,"identity_review",JSON.stringify(state.data));
        const persistedBank = await AccountVerification.findOne(owner).lean();
        assert.equal(persistedBank.status,"review");
        assert.equal(persistedBank.nameMatchReason,"possible_spelling_difference");
        assert.equal(persistedBank.matchRfc,null);
        assert.equal(persistedBank.matchRfcReason,"NO_TRUSTED_RFC");
        assert.equal(providerCalls,0);
        assert.equal(await WithdrawalTransaction.countDocuments(owner),0);
        const candidate=state.data.reviews.find(row=>row.canCollectIdentityEvidence===true);
        assert.ok(candidate,JSON.stringify({state:state.data,verifications:(await AccountVerification.find(owner).lean()).map(v=>({status:v.status,reason:v.nameMatchReason,source:v.source,bankDataMatchesClabe:v.bankDataMatchesClabe}))}));
        assert.equal(candidate.identityConfirmation,undefined);
        assert.equal((await request(portal+"/select-account",{clabe})).data.success,false);
        assert.equal((await request(portal+"/name-review/start",{verificationId:"000000000000000000000001"})).status,409);
        await MerchantRiskPolicy.updateOne({clientId:owner.clientId},{$set:{"settings.withdrawalIdentityEnabled":false}});
        assert.equal((await request(portal+"/name-review/start",{verificationId:candidate.reviewVerificationId})).status,409);
        assert.equal(providerCalls,0);
        await MerchantRiskPolicy.updateOne({clientId:owner.clientId},{$set:{"settings.withdrawalIdentityEnabled":true}});
        const started=await request(portal+"/name-review/start",{verificationId:candidate.reviewVerificationId});
        assert.equal(started.status,200,JSON.stringify(started.data));
        assert.equal(started.data.scenario,"identity_check_required");
        assert.equal(started.data.clabe,null);
        assert.equal(started.data.identityCheck.nameReviewOnly,true);
        assert.equal(started.data.canWithdraw,false);
        assert.equal(providerCalls,0);
        assert.equal((await request(portal+"/state")).data.identityCheck.nameReviewOnly,true);
        const document={side:"front",image:{mimeType:"image/jpeg",base64:Buffer.from("ffd8ffe00000ffd9","hex").toString("base64")},consent:true};
        assert.equal((await request(portal+"/identity-check/document",{...document,consent:false})).status,400);
        assert.equal(providerCalls,0);
        const checked=await request(portal+"/identity-check/document",document);
        assert.equal(checked.status,200,JSON.stringify(checked.data));
        assert.equal(checked.data.data.nameReviewOnly,true);
        assert.equal(checked.data.data.ready,false);
        assert.equal(checked.data.data.status,"review",JSON.stringify(checked.data));
        assert.deepEqual(checked.data.data.completed,["ine_ocr_front"]);
        assert.equal(providerCalls,1);
        assert.equal((await request(portal+"/identity-check/document",document)).data.data.status,"review");
        assert.equal(providerCalls,1);
        assert.equal(await BillingEvent.countDocuments({...owner,eventType:"identity_ocr_front"}),1);
        assert.equal(await BillingEvent.countDocuments({...owner,eventType:"withdrawal_management"}),0);
        assert.equal(await WithdrawalTransaction.countDocuments(owner),0);
        assert.equal(await WithdrawalIdentityCheck.countDocuments({...owner,nameReviewOnly:true,status:"review"}),1);
        assert.equal(await RiskAlert.countDocuments({...owner,noticeType:"withdrawal_identity_review"}),1);
        assert.equal((await WithdrawalProfile.findOne(owner)).fiscalIdentity.apellidoMaterno,"ISAS");
        assert.equal((await request(portal+"/select-account",{clabe})).data.success,false);
        assert.equal((await request("/api/v1/withdrawals/session/"+opened.data.sessionId)).data.canWithdraw,false);
        // Revocar la captura impide seguir usando esa ruta y conserva evidencia previa en revisión.
        await MerchantRiskPolicy.updateOne({clientId:owner.clientId},{$set:{"settings.identityMatchMode":"strict"}});
        assert.equal((await request(portal+"/name-review/start",{verificationId:candidate.reviewVerificationId})).status,409);
        assert.equal(providerCalls,1);
        assert.equal((await WithdrawalSession.findOne({sessionId:opened.data.sessionId})).status,"pending");
    } finally {
        globalThis.fetch=originalFetch;
        await new Promise(resolve=>server.close(resolve));
        memory.restore();
        for(const [key,value] of Object.entries(previous)) value===undefined?delete process.env[key]:process.env[key]=value;
        if(prevUrl===undefined)delete process.env.PERFECT_FLOW_PUBLIC_URL;else process.env.PERFECT_FLOW_PUBLIC_URL=prevUrl;
    }
});
