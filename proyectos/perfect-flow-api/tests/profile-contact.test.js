import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import WithdrawalProfile from "../src/models/WithdrawalProfile.js";
import WithdrawalSession from "../src/models/WithdrawalSession.js";
import PldCase from "../src/models/PldCase.js";
import PldIdentitySession from "../src/models/PldIdentitySession.js";
import PldAudit from "../src/models/PldAudit.js";
import { encryptJson, decryptJson, evidenceContext } from "../src/services/pldEvidence.service.js";
import { getPldProfileRequirements, recordWithdrawalPldProfile } from "../src/services/pldWithdrawalProfile.service.js";
import { completeWithdrawalPldProfile } from "../src/controllers/withdrawalPldProfile.controller.js";
import { countryOfBirthFromCurp, requireProfileContacts } from "../src/services/profileContact.service.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { seedMerchant } from "./helpers/authFixtures.js";

test("deriva el país de CURP validada sólo con entidad mexicana reconocida", () => {
    assert.equal(countryOfBirthFromCurp("GALA900515MDFRPN09"), "MÉXICO");
    assert.equal(countryOfBirthFromCurp("GALA900515MNERPN09"), null);
    assert.equal(countryOfBirthFromCurp("GALA900515MZZRPN09"), null);
    assert.equal(countryOfBirthFromCurp("GALA900515MDF"), null);
    assert.deepEqual(requireProfileContacts({ phone:" +52 (55) 1234-5678 ", email:" Persona@Example.test " }),
        { phone:"+525512345678",email:"Persona@Example.test" });
    assert.throws(() => requireProfileContacts({phone:"123",email:"bad"}),{code:"PROFILE_CONTACT_REQUIRED"});
});

test("las rutas de perfil requieren contactos del casino y conservan los datos humanos en mayúsculas", async () => {
    const old = process.env.NODE_ENV;
    process.env.NODE_ENV = "test";
    const { default: app } = await import("../src/app.js");
    const memory = installMemoryDatabase(Object.values(mongoose.models));
    let server;
    try {
        await seedMerchant("fixture", "fixture-contact-key");
        server = app.listen(0, "127.0.0.1");
        await new Promise(resolve => server.once("listening", resolve));
        const request = async (path, body) => {
            const response = await fetch("http://127.0.0.1:" + server.address().port + path,
                { method:"POST",headers:{"Content-Type":"application/json","X-Client-Id":"fixture","X-API-Key":"fixture-contact-key"},body:JSON.stringify(body) });
            return { status:response.status, body:await response.json() };
        };
        const customer = { websiteUsernameId:"Jugador-21",customerName:" Ana María García López " };
        for (const contact of [{}, {phone:"+12025550123"}, {email:"Jugador@example.test"}]) {
            const invalid = await request("/api/v1/accounts/profile",{...customer,...contact});
            assert.equal(invalid.status,400);
            assert.equal(invalid.body.code,"PROFILE_CONTACT_REQUIRED");
        }
        assert.equal(await WithdrawalProfile.countDocuments({clientId:"fixture"}),0);
        const contact = {phone:"+52 55 1234 5678",email:"Jugador@example.test",occupation:"ingeniera",registrationIp:"198.51.100.10"};
        assert.ok([200,201].includes((await request("/api/v1/accounts/profile",{...customer,...contact})).status));
        const saved = await WithdrawalProfile.findOne({clientId:"fixture",websiteUsernameId:customer.websiteUsernameId}).select("+phone +email +occupation").lean();
        assert.equal(saved.customerName,"ANA MARÍA GARCÍA LÓPEZ");
        assert.equal(saved.phone,"+525512345678");
        assert.equal(saved.email,contact.email);
        assert.equal(saved.occupation,"INGENIERA");
        assert.equal(saved.websiteUsernameId,"Jugador-21");
        const fiscal = {...customer,nombres:"Ana María",apellidoPaterno:"García",apellidoMaterno:"López",fechaNacimiento:"1990-05-15",
            webSiteKycStatus:"verified",kycProvider:"fixture",kycReferenceId:"fixture-id"};
        const missing = await request("/api/v1/rfc/profile",fiscal);
        assert.equal(missing.status,400);assert.equal(missing.body.code,"PROFILE_CONTACT_REQUIRED");
        const valid = await request("/api/v1/rfc/profile",{...fiscal,...contact});
        assert.equal(valid.status,200,JSON.stringify(valid.body));
        const updated = await WithdrawalProfile.findOne({clientId:"fixture",websiteUsernameId:customer.websiteUsernameId}).select("+phone +email").lean();
        assert.equal(updated.fiscalIdentity.nombres,"ANA MARÍA");
        assert.equal(updated.email,contact.email);
    } finally {
        if (server) await new Promise(resolve => server.close(resolve));
        memory.restore();
        if (old === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV=old;
    }
});

test("el portal conserva contactos y datos verificados, solicita sólo lo pendiente y no admite contactos del jugador", async () => {
    const oldKey=process.env.PLD_EVIDENCE_KEY;process.env.PLD_EVIDENCE_KEY="a".repeat(64);
    const memory=installMemoryDatabase([WithdrawalProfile, WithdrawalSession, PldCase, PldIdentitySession, PldAudit]);
    const owner={clientId:"fixture",websiteUsernameId:"player"};
    const attempt={...owner,sessionId:"identity",providerId:"fixture-provider"};
    const identity={legalName:"ANA MARIA GARCIA LOPEZ",expiryYear:2099,address:"CALLE PRUEBA",curp:"GALA900515MDFRPN09"};
    try {
        await WithdrawalProfile.create({...owner,customerName:identity.legalName,webSiteKycStatus:"verified",kycReferenceId:attempt.providerId});
        await PldIdentitySession.create({...attempt,status:"verified",customerName:identity.legalName,idempotencyKey:"fixture",consent:"fixture",evidenceStatus:"complete",
            identity:encryptJson(identity,evidenceContext(attempt,"identity"))});
        const address={raw:"CALLE PRUEBA",source:"verified_ine",identitySessionId:attempt.sessionId};
        const domicile=encryptJson({identitySessionId:attempt.sessionId,matchesIne:true,address,source:"withdrawal_portal"},evidenceContext({...owner,sessionId:"case"},"domicile"));
        await PldCase.create({...owner,identitySessionId:attempt.sessionId,domicile});
        const session=await WithdrawalSession.create({...owner,sessionId:"withdrawal",customerName:identity.legalName,status:"pending",portalClosedAt:null,expiresAt:new Date(Date.now()+60000),
            pendingPldAccount:{clabe:"721180100045293748",verificationId:"fixture",identityFingerprint:"fixture",requestedAt:new Date()}});
        const save = body => recordWithdrawalPldProfile({owner,session,body,requestId:"fixture"});
        const initial=await getPldProfileRequirements({owner});
        assert.equal(initial.merchantContactRequired,true);
        assert.equal(initial.countryOfBirthRequired,false);
        await assert.rejects(save({occupation:"Ingeniera"}),{code:"PLD_MERCHANT_CONTACT_REQUIRED"});
        await assert.rejects(save({occupation:"Ingeniera",phone:"+12025550123",email:"forged@example.test"}),{code:"PLD_PROFILE_INVALID"});
        await WithdrawalProfile.updateOne(owner,{$set:{phone:"+12025550123",email:"Person@example.test"}});
        const requirements=await getPldProfileRequirements({owner});
        assert.deepEqual(requirements,{merchantContactRequired:false,occupationRequired:true,countryOfBirthRequired:false,recordRequired:true,complete:false});
        assert.equal((await save({occupation:"Ingeniera"})).profileRecorded,true);
        assert.equal((await getPldProfileRequirements({owner})).complete,true);
        const dossier=await PldCase.findOne(owner).select("+profile").lean();
        const recorded=decryptJson(dossier.profile,evidenceContext({...owner,sessionId:"case"},"profile"));
        assert.equal(recorded.nationality,"MEXICANA");assert.equal(recorded.countryOfBirth,"MÉXICO");
        assert.equal(recorded.countryOfBirthSource,"validated_curp");assert.equal(recorded.occupation,"INGENIERA");
        assert.equal(recorded.email,"Person@example.test");
        assert.equal((await save({})).reused,true);
        // El formulario de declaraciones puede reintentar el paso perfil tras un fallo
        // posterior, aun si el perfil dejó de aparecer en pending.
        const retry = async body => {
            const req = { withdrawalPldPortal:{session,state:{required:true,pending:["declarations"]}},body,requestId:"retry" };
            const res = { status(code){ this.code=code;return this; },json(data){this.data=data;return this;} };
            await completeWithdrawalPldProfile(req,res);
            return res;
        };
        const replay=await retry({occupation:"Ingeniera"});
        assert.equal(replay.code,200);assert.equal(replay.data.data.reused,true);
        const changed=await retry({occupation:"Otra profesión"});
        assert.equal(changed.code,409);assert.equal(changed.data.code,"PLD_PROFILE_ALREADY_RECORDED");
        assert.equal(await PldAudit.countDocuments({ ...owner,action:"profile_recorded" }),1);
        // La CURP NE no permite inferir un país ni dar México de forma automática.
        await PldIdentitySession.updateOne({...owner,sessionId:attempt.sessionId},{$set:{identity:encryptJson({...identity,curp:"GALA900515MNERPN09"},evidenceContext(attempt,"identity"))}});
        assert.equal((await getPldProfileRequirements({owner})).countryOfBirthRequired,true);
        await assert.rejects(save({countryOfBirth:"México"}),{code:"PLD_PROFILE_INVALID"});
        await save({countryOfBirth:"Canadá"});
        assert.equal((await getPldProfileRequirements({owner})).complete,true);
    } finally {
        memory.restore(); if(oldKey===undefined)delete process.env.PLD_EVIDENCE_KEY; else process.env.PLD_EVIDENCE_KEY=oldKey;
    }
});