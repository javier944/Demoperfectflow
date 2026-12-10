import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { randomUUID } from "node:crypto";
import WithdrawalSession from "../src/models/WithdrawalSession.js";
import WithdrawalTransaction from "../src/models/WithdrawalTransaction.js";
import BillingEvent from "../src/models/BillingEvent.js";
import MerchantRiskPolicy from "../src/models/MerchantRiskPolicy.js";
import StandaloneIdentityServicePolicy from "../src/models/StandaloneIdentityServicePolicy.js";
import WithdrawalIdentityCheck from "../src/models/WithdrawalIdentityCheck.js";
import RiskAlert from "../src/models/RiskAlert.js";
import { defaultRiskPolicy } from "../src/services/risk/riskPolicy.js";
import { defaultStandaloneIdentityServices } from "../src/services/standaloneIdentityPolicy.service.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { withProfileContactFixture } from "./helpers/profileFixtures.js";
import { seedMerchant, authorizeProcessor } from "./helpers/authFixtures.js";

const owner = { clientId: "withdrawal-identity-test", websiteUsernameId: "fixture-player" };
const name = "ANA MARIA GARCIA LOPEZ";
const clabe = "721180100045293748";
const image = { mimeType: "image/jpeg", base64: Buffer.from("ffd8ffe00000ffd9", "hex").toString("base64") };

test("identidad adicional (OCR) se exige antes de confirmar RFC, dentro del mismo retiro, y sólo se factura una ejecución", async () => {
    const env = {
        PLD_IDENTITY_ENABLED: "false", IDENTITY_SERVICE_EVIDENCE_KEY: "a".repeat(64),
        VERIFICAMEX_API_KEY: "synthetic-test-only", PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET: "b".repeat(64),
        NODE_ENV: "test", PERFECT_FLOW_ENABLE_POLLING: "false"
    };
    const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    const previousBase = process.env.PERFECT_FLOW_PUBLIC_URL;
    Object.assign(process.env, env);
    const app = (await import("../src/app.js")).default;
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    const server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const base = "http://127.0.0.1:" + server.address().port;
    process.env.PERFECT_FLOW_PUBLIC_URL = base;
    const apiKey = "withdrawal-identity-api-test";
    const originalFetch = globalThis.fetch;
    let providerCalls = 0;
    let providerFirstName = "ANA MARIA";
    globalThis.fetch = async (input, options) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.hostname === "api.verificamex.com") {
            assert.equal(url.pathname, "/identity/v1/ocr/obverse");
            providerCalls++;
            const fields = { Name:providerFirstName, FatherSurname:"GARCIA", MotherSurname:"LOPEZ",
                DateOfBirth:"15/05/1990", PersonalNumber:"GALA900515MDFRPN09", DateOfExpiry:"31/12/2032" };
            return new Response(JSON.stringify({ data: { object:"obverse_ocr_readings",
                parse_ocr:Object.entries(fields).map(([type,value]) => ({ type,value,source:"OCR" })) } }),
                { status:200, headers: { "Content-Type": "application/json" } });
        }
        return originalFetch(input, options);
    };
    const request = async (path, body, key) => {
        const response = await originalFetch(base + path, {
            method: body === undefined ? "GET" : "POST",
            headers: { "Content-Type": "application/json", "X-Client-Id": owner.clientId,
                "X-API-Key": apiKey, ...(key ? {"Idempotency-Key": key} : {}) },
            ...(body === undefined ? {} : { body: JSON.stringify(body) })
        });
        return { status: response.status, data: await response.json() };
    };
    const payload = { ...owner, customerName: name, withdrawalAmount:100, currency:"MXN", gameIp:"198.51.100.20" };
    const charge = eventType => BillingEvent.countDocuments({ ...owner, eventType });
    try {
        await seedMerchant(owner.clientId, apiKey);
        await authorizeProcessor(owner.clientId, "configured-processor");
        const services = defaultStandaloneIdentityServices();
        services.ine_ocr_front = { enabled:true, primaryProvider:"verificamex", fallbackProvider:null, timeoutSeconds:20 };
        await StandaloneIdentityServicePolicy.create({ clientId:owner.clientId, version:1, services,
            changeId:randomUUID(), payloadHash:"fixture-policy", actor:{userId:"fixture",role:"admin"}, reason:"Prueba sintetica del flujo", changedAt:new Date() });
        await MerchantRiskPolicy.create({ clientId:owner.clientId, version:1, updatedBy:"fixture",
            settings:{ ...defaultRiskPolicy(), pldEnabled:false, withdrawalIdentityEnabled:true,
                withdrawalIdentityServices:{ ine_ocr_front:true }, withdrawalIdentityNumber:1,
                withdrawalIdentityAccumulatedAmount:0, withdrawalIdentityValidityDays:0 } });
        const kyc = await request("/api/v1/rfc/profile", { ...payload, phone:"+12025550123", email:"fixture@example.test", registrationIp:"198.51.100.10",
            nombres:"ANA MARIA", apellidoPaterno:"GARCIA", apellidoMaterno:"LOPEZ", fechaNacimiento:"1990-05-15",
            webSiteKycStatus:"verified", kycProvider:"verified-provider-fixture", kycReferenceId:"fixture-kyc" });
        assert.equal(kyc.status,200,JSON.stringify(kyc.data));
        const bank = { ...payload, beneficiaryName:name, transactionId:"fixture-bank-deposit", paymentProcessor:"configured-processor", amount:1000, clabe, confirmedData:true };
        assert.equal((await request("/api/v1/deposits",bank)).status,201);
        assert.equal((await request("/api/v1/accounts/verified",bank)).status,201);
        const opened = await request("/api/v1/withdrawals/session",payload,"identity-withdrawal-one");
        assert.equal(opened.status,201,JSON.stringify(opened.data));
        const sessionId = opened.data.sessionId;
        const portal = "/withdrawal-api/" + (opened.data.portalKey || sessionId);
        assert.equal((await request(portal+"/state")).data.scenario,"select_account");
        assert.notEqual((await request(portal+"/identity-check/state")).status,200);
        const pending = await request(portal+"/select-account",{clabe});
        assert.equal(pending.status,403,JSON.stringify(pending.data));
        assert.equal(pending.data.scenario,"identity_check_required");
        assert.equal(pending.data.canWithdraw,false);
        // No se permite confirmar RFC antes de completar el OCR obligatorio.
        const earlyConfirm = await request(portal+"/confirm-identity",{clabe,rfc:"GALA900515ABC",confirmed:true});
        assert.equal(earlyConfirm.status,409,JSON.stringify(earlyConfirm.data));
        assert.equal(earlyConfirm.data.code,"IDENTITY_VERIFICATION_REQUIRED_BEFORE_RFC");
        assert.equal(await WithdrawalTransaction.countDocuments(owner),0);
        assert.equal(await charge("withdrawal_management"),0);
        assert.equal(await charge("identity_ocr_front"),0);
        const restored = await request(portal+"/state");
        assert.equal(restored.data.scenario,"identity_check_required");
        assert.equal(restored.data.identityCheck.ready,false);
        const current = await request(portal+"/identity-check/state");
        assert.equal(current.status,200,JSON.stringify(current.data));
        assert.deepEqual(current.data.data.pending,["ine_ocr_front"]);
        assert.notEqual((await request(portal+"/identity-check/document",{side:"front",image,consent:true,clientId:"other"})).status,200);
        const checked = await request(portal+"/identity-check/document",{side:"front",image,consent:true});
        assert.equal(checked.status,200,JSON.stringify(checked.data));
        assert.equal(checked.data.data.ready,true,JSON.stringify({ response: checked.data, providerCalls, check: (await WithdrawalIdentityCheck.findOne(owner).lean())?.reason, events: await charge("identity_ocr_front") }));
        assert.equal(providerCalls,1);
        assert.equal(await charge("identity_ocr_front"),1);
        assert.equal(await charge("withdrawal_management"),0);
        assert.equal((await request(portal+"/identity-check/document",{side:"front",image,consent:true})).data.data.ready,true);
        assert.equal(providerCalls,1);
        assert.equal(await WithdrawalIdentityCheck.countDocuments(owner),1);
        // Tras completar OCR, el servidor exige confirmar el RFC calculado vigente sin repetir OCR.
        const confirmation = await request(portal+"/select-account",{clabe});
        assert.equal(confirmation.status,428,JSON.stringify(confirmation.data));
        assert.equal((await request(portal+"/confirm-identity",{clabe,rfc:confirmation.data.rfc,confirmed:true})).status,200);
        const approved = await request(portal+"/select-account",{clabe});
        assert.equal(approved.status,200,JSON.stringify(approved.data));
        assert.equal(approved.data.scenario,"approved");
        assert.equal(providerCalls,1);
        assert.equal(await charge("withdrawal_management"),1);
        const merchant = await request("/api/v1/withdrawals/session/"+sessionId);
        assert.equal(merchant.data.canWithdraw,true,JSON.stringify(merchant.data));
        assert.equal((await request(portal+"/state")).data.scenario,"approved");
        assert.equal(await WithdrawalSession.countDocuments(owner),1);
        assert.equal(await WithdrawalTransaction.countDocuments(owner),1);
        // Desactivar conserva la evidencia y los servicios contratados; no obliga a realizar otro OCR.
        await MerchantRiskPolicy.updateOne({clientId:owner.clientId},{$set:{"settings.withdrawalIdentityEnabled":false}});
        const other = await request("/api/v1/withdrawals/session",payload,"identity-withdrawal-two");
        assert.equal(other.status,201);
        const nextPortal = "/withdrawal-api/" + (other.data.portalKey || other.data.sessionId);
        const nextConfirm = await request(nextPortal+"/select-account",{clabe});
        if(nextConfirm.status === 428) await request(nextPortal+"/confirm-identity",{clabe,rfc:nextConfirm.data.rfc,confirmed:true});
        const next = nextConfirm.status === 200 ? nextConfirm : await request(nextPortal+"/select-account",{clabe});
        assert.equal(next.status,200,JSON.stringify(next.data));
        assert.equal(next.data.scenario,"approved");
        assert.equal(providerCalls,1);
        assert.equal(await charge("identity_ocr_front"),1);
        // Con vigencia positiva se puede reutilizar la evidencia compatible del retiro anterior.
        await MerchantRiskPolicy.updateOne({clientId:owner.clientId},{$set:{"settings.withdrawalIdentityEnabled":true,"settings.withdrawalIdentityValidityDays":30}});
        const reused = await request("/api/v1/withdrawals/session",payload,"identity-withdrawal-three");
        assert.equal(reused.status,201);
        const reusedPortal = "/withdrawal-api/" + (reused.data.portalKey || reused.data.sessionId);
        let selection = await request(reusedPortal+"/select-account",{clabe});
        if(selection.status===428){
            await request(reusedPortal+"/confirm-identity",{clabe,rfc:selection.data.rfc,confirmed:true});
            selection=await request(reusedPortal+"/select-account",{clabe});
        }
        assert.equal(selection.status,200,JSON.stringify(selection.data));
        assert.equal(providerCalls,1);
        // Vigencia cero exige un nuevo control. Una discrepancia real no autoriza ni crea un nuevo retiro financiero.
        await MerchantRiskPolicy.updateOne({clientId:owner.clientId},{$set:{"settings.withdrawalIdentityValidityDays":0}});
        providerFirstName="NOMBRE DISTINTO";
        const rejected = await request("/api/v1/withdrawals/session",payload,"identity-withdrawal-four");
        const rejectedPortal = "/withdrawal-api/" + (rejected.data.portalKey || rejected.data.sessionId);
        let pendingReview = await request(rejectedPortal+"/select-account",{clabe});
        if(pendingReview.status===428){
            await request(rejectedPortal+"/confirm-identity",{clabe,rfc:pendingReview.data.rfc,confirmed:true});
            pendingReview=await request(rejectedPortal+"/select-account",{clabe});
        }
        assert.equal(pendingReview.status,403);
        assert.equal(pendingReview.data.scenario,"identity_check_required");
        const reviewed = await request(rejectedPortal+"/identity-check/document",{side:"front",image,consent:true});
        assert.equal(reviewed.data.data.status,"review",JSON.stringify(reviewed.data));
        assert.equal(reviewed.data.data.ready,false);
        assert.equal(reviewed.data.data.documentReadings.status,"read_not_confirmed");
        assert.equal(reviewed.data.data.documentReadings.front.nombres,"NOMBRE DISTINTO");
        assert.equal(reviewed.data.data.documentReadings.front.fechaNacimiento,"1990-05-15");
        assert.equal(reviewed.data.data.documentReadings.front.curp,"•••• PN09");
        assert(!JSON.stringify(reviewed.data).includes("GALA900515MDFRPN09"));
        const reviewReload = await request(rejectedPortal+"/identity-check/state");
        assert.equal(reviewReload.status,200);
        assert.deepEqual(reviewReload.data.data.documentReadings,reviewed.data.data.documentReadings);
        assert.equal(reviewReload.data.data.ready,false);
        assert.equal((await request(rejectedPortal+"/identity-check/state?clientId=other")).status,400);
        assert.equal((await request(rejectedPortal+"/state")).data.identityCheck.documentReadings,undefined);
        assert.equal(await RiskAlert.countDocuments({...owner,noticeType:"withdrawal_identity_review"}),1);
        assert.equal((await request(rejectedPortal+"/identity-check/document",{side:"front",image,consent:true})).data.data.status,"review");
        assert.equal(providerCalls,2);
        assert.equal(await charge("identity_ocr_front"),2);
        assert.equal((await request(rejectedPortal+"/select-account",{clabe})).status,403);
        assert.equal((await request("/api/v1/withdrawals/session/"+rejected.data.sessionId)).data.canWithdraw,false);
        assert.equal(await WithdrawalTransaction.countDocuments({...owner,sessionId:rejected.data.sessionId}),0);
    } finally {
        globalThis.fetch = originalFetch;
        await new Promise(resolve => server.close(resolve));
        memory.restore();
        for (const [key,value] of Object.entries(previous)) value === undefined ? delete process.env[key] : process.env[key] = value;
        if(previousBase === undefined) delete process.env.PERFECT_FLOW_PUBLIC_URL; else process.env.PERFECT_FLOW_PUBLIC_URL = previousBase;
    }
});