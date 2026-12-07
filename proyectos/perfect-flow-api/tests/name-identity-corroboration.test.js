import test from "node:test";
import assert from "node:assert/strict";
import Profile from "../src/models/WithdrawalProfile.js";
import Verification from "../src/models/AccountVerification.js";
import Deposit from "../src/models/DepositTransaction.js";
import BankSession from "../src/models/AccountVerificationSession.js";
import Policy from "../src/models/MerchantRiskPolicy.js";
import FiscalRfcValidation from "../src/models/FiscalRfcValidation.js";
import BankAccountControl from "../src/models/BankAccountControl.js";
import { installMemoryDatabase } from "./helpers/memoryDatabase.js";
import { evaluateMinorNameCorroboration } from "../src/services/nameIdentityCorroboration.service.js";
import { assessAccount, getNameReviewCandidate } from "../src/services/accountEligibility.service.js";
import { reevaluateWithdrawalNames, evaluateStoredVerification } from "../src/services/withdrawalNameReevaluation.service.js";
import { defaultRiskPolicy } from "../src/services/risk/riskPolicy.js";

const owner = { clientId: "name-corroboration-test", websiteUsernameId: "fixture-player" };
const rfc = "GALA900515ABC";
const holder = "ANA MARIA GARCIA LOPEZ";
const submittedName = "ANA MARIA GARCIA LOPE";
const clabe = "721180100045293748";
const profileData = () => ({ ...owner, customerName: submittedName, webSiteKycStatus: "verified",
    kycProvider: "fixture-kyc", kycReferenceId: "fixture-identity",
    fiscalIdentity: { nombres: "ANA MARIA", apellidoPaterno: "GARCIA", apellidoMaterno: "LOPE",
        fechaNacimiento: "1990-05-15", rfc, suppliedRfc:rfc, status: "confirmed", rfcSource: "kyc_provider" }, accounts: [] });
const verificationData = () => ({ ...owner, status: "review", source: "manual", decisionSource: "automatic", clabe,
    expectedBeneficiaryName: submittedName, verifiedBeneficiaryName:holder, bankProvider:"verificamex", bankEvidenceConfirmed:true,
    bankDataMatchesClabe:true, taxId:rfc, trackingCode:"synthetic-tracking", nameMatchStatus:"review",
    nameMatchReason:"possible_spelling_difference", matchRfcReason:"BANK_RFC_KYC_PROVIDER_MATCH",
    createdDate:"2026-11-01", createdTime:"12:00:00" });

test("una errata sola permanece en revisión; sólo evidencia íntegra e independiente permite resolverla", () => {
    const profile = profileData(), bank = verificationData();
    assert.equal(evaluateMinorNameCorroboration(profile, bank, {mode:"strict"}).verified,false);
    for (const mode of ["balanced","flexible"]) {
        const result=evaluateMinorNameCorroboration(profile, bank, {mode});
        assert.equal(result.verified,true);
        assert.equal(result.reason,"MINOR_NAME_CORROBORATED_FULL_RFC");
        assert.equal(result.fiscalSource,"kyc_provider");
        assert.ok(!JSON.stringify(result).includes(rfc));
    }
    const denied=[
        {...bank,bankProvider:"stp"}, {...bank,status:"rejected"}, {...bank,bankEvidenceConfirmed:false}, {...bank,bankDataMatchesClabe:null},
        {...bank,bankDataMatchesClabe:false}, {...bank,trackingCode:null},
        {...bank,taxId:"GALA900515ZZZ"}, {...bank,taxId:"XAXX010101000"}, {...bank,taxId:null},
        {...bank,clientId:"other"}, {...bank,websiteUsernameId:"other"},
        {...bank,source:"demo_validation"}, {...bank,reconciliationRequired:true},
        {...bank,decisionSource:"backoffice"}, {...bank,manuallyAuthorized:true},
        {...bank,verifiedBeneficiaryName:"ALGUIEN DISTINTO LOPEZ"}
    ];
    for (const row of denied) assert.equal(evaluateMinorNameCorroboration(profile,row,{mode:"flexible"}).verified,false);
    for (const bad of [
        {...profile,kycProvider:"demo_simulation"}, {...profile,kycProvider:"sandbox"},
        {...profile,kycReferenceId:null}, {...profile,customerName:"PERSONA DIFERENTE"},
        {...profile,fiscalIdentity:{...profile.fiscalIdentity,rfcSource:"calculated"}},
        {...profile,fiscalIdentity:{...profile.fiscalIdentity,rfcSource:"captured"}},
        {...profile,fiscalIdentity:{...profile.fiscalIdentity,fechaNacimiento:"1991-05-15"}},
        {...profile,fiscalIdentity:{...profile.fiscalIdentity,suppliedRfc:"GALA900515ZZZ"}}
    ]) assert.equal(evaluateMinorNameCorroboration(bad,bank,{mode:"balanced"}).verified,false);
});

test("SAT requiere referencia persistida real; depósito certificado y KYC del mismo comercio no son independientes", () => {
    const p=profileData(), b=verificationData();
    const satId="507f1f77bcf86cd799439011", checkedAt=new Date(Date.now()-60000);
    const satProfile={...p,fiscalIdentity:{...p.fiscalIdentity,rfcSource:"sat_provider",satValidationId:satId,satVerifiedAt:checkedAt,satKycReferenceId:p.kycReferenceId}};
    const sat={...owner,_id:satId,provider:"verificamex_sat",status:"verified",kycReferenceId:p.kycReferenceId,
        satValid:true,nameMatch:true,birthDateMatch:true,registeredName:submittedName,rfc,checkedAt};
    assert.equal(evaluateMinorNameCorroboration(satProfile,b,{mode:"balanced"}).verified,false);
    for (const wrong of [{...sat,websiteUsernameId:"other"},{...sat,kycReferenceId:"other"},{...sat,satValid:false},
        {...sat,nameMatch:false},{...sat,birthDateMatch:false},{...sat,rfc:"GALA900515ZZZ"},{...sat,registeredName:holder}]) {
        assert.equal(evaluateMinorNameCorroboration(satProfile,b,{mode:"balanced",satEvidence:wrong}).verified,false);
    }
    assert.equal(evaluateMinorNameCorroboration(satProfile,b,{mode:"balanced",satEvidence:sat}).verified,true);
    assert.equal(evaluateMinorNameCorroboration(p,b,{mode:"balanced",satEvidence:{...sat,status:"review",satValid:false}}).reason,"NAME_FISCAL_CONTRADICTION");
    assert.equal(evaluateMinorNameCorroboration(p,b,{mode:"balanced",satEvidence:{unresolved:true}}).verified,false);
    const deposit={...owner,paymentProcessor:"configured-processor",transactionId:"fixture",clabe,beneficiaryName:holder,
        confirmedData:true,evidenceTrust:"merchant_attested",rfc};
    const processor={...b,source:"payment_processor",transactionId:deposit.transactionId,paymentProcessor:deposit.paymentProcessor};
    assert.equal(evaluateMinorNameCorroboration(p,processor,{mode:"balanced",deposit,processorAuthorized:true}).verified,false);
    assert.equal(evaluateMinorNameCorroboration(satProfile,processor,{mode:"balanced",deposit,processorAuthorized:false,satEvidence:sat}).verified,false);
    assert.equal(evaluateMinorNameCorroboration(satProfile,processor,{mode:"balanced",deposit,processorAuthorized:true,satEvidence:sat}).verified,true);
});

test("reevalúa evidencia vigente y política, sin reescribir KYC ni autorizar por comparación nominal histórica", async () => {
    const mem=installMemoryDatabase([Profile,Verification,Deposit,BankSession,Policy,FiscalRfcValidation,BankAccountControl]);
    try {
        const profile=await Profile.create(profileData());
        const verification=await Verification.create(verificationData());
        await Policy.create({clientId:owner.clientId,version:1,updatedBy:"fixture",settings:{...defaultRiskPolicy(),identityMatchMode:"balanced"}});
        await reevaluateWithdrawalNames({...owner,profile});
        let row=await Verification.findById(verification._id);
        assert.equal(row.status,"verified");
        assert.equal(row.nameMatchStatus,"review");
        assert.equal(row.nameMatchDetails.nameReconciliation.reason,"MINOR_NAME_CORROBORATED_FULL_RFC");
        assert.equal(row.matchEvaluationHistory.at(-1).evidenceReason,"MINOR_NAME_CORROBORATED_FULL_RFC");
        let persisted=await Profile.findById(profile._id);
        assert.equal(persisted.fiscalIdentity.apellidoMaterno,"LOPE");
        assert.equal(persisted.customerName,submittedName);
        const account=persisted.accounts[0];
        assert.equal(account.beneficiaryName,holder);
        assert.equal((await assessAccount(persisted,account)).evidence.nameCorroborated,true);
        await Policy.updateOne({clientId:owner.clientId},{$set:{"settings.identityMatchMode":"strict"}});
        assert.equal((await assessAccount(persisted,account)).eligible,false);
        await reevaluateWithdrawalNames({...owner,profile:persisted});
        row=await Verification.findById(verification._id);
        assert.equal(row.status,"review");
        persisted=await Profile.findById(profile._id);
        assert.equal(persisted.accounts[0].canWithdraw,false);
    } finally { mem.restore(); }
});

test("rechazo nominal histórico puede pasar sólo a review; candidate flexible jamás concede autorización",async () => {
    const mem=installMemoryDatabase([Profile,Verification,Deposit,BankSession,Policy,FiscalRfcValidation,BankAccountControl]);
    try {
        const data=profileData();
        data.fiscalIdentity.rfcSource="calculated"; data.fiscalIdentity.suppliedRfc=null;
        const profile=await Profile.create(data);
        const bank=await Verification.create({...verificationData(),status:"rejected",nameMatchStatus:"no_match",
            nameMatchReason:"conflicting_name_parts",matchRfcReason:"BANK_NAME_MISMATCH",taxId:null});
        await Policy.create({clientId:owner.clientId,version:1,updatedBy:"fixture",settings:{...defaultRiskPolicy(),identityMatchMode:"flexible"}});
        await reevaluateWithdrawalNames({...owner,profile});
        const row=await Verification.findById(bank._id);
        assert.equal(row.status,"review");
        const persisted=await Profile.findById(profile._id);
        assert.equal(persisted.accounts.length,0);
        const candidate=await getNameReviewCandidate(persisted,String(bank._id));
        assert.equal(candidate.account.clabe,clabe);
        assert.equal(candidate.evidence.verificationId,String(bank._id));
        assert.notEqual(candidate.eligible,true);
        assert.notEqual(candidate.account.canWithdraw,true);
        assert.equal(await getNameReviewCandidate({...profileData(),clientId:"other"},String(bank._id)),null);
        assert.equal((await assessAccount(persisted,candidate.account)).eligible,false);
        await Verification.create({...verificationData(),status:"pending",taxId:null,createdAt:new Date(Date.now()+1000)});
        assert.equal(await getNameReviewCandidate(persisted,String(bank._id)),null);
    } finally { mem.restore(); }
});
test("equilibrado recupera ISAS/ISLAS de un rechazo nominal heredado, sin ocultar contradicciones", async () => {
    const mem = installMemoryDatabase([Profile, Verification, Deposit, BankSession, Policy, FiscalRfcValidation, BankAccountControl]);
    const previous = process.env.NAME_MATCH_REVIEW_STATUS;
    process.env.NAME_MATCH_REVIEW_STATUS = "rejected";
    try {
        for (const scenario of [
            { legacyReason: "conflicting_name_parts", fiscalReason: "BANK_NAME_MISMATCH", expected: "review" },
            { legacyReason: "possible_spelling_difference", fiscalReason: "BANK_RFC_BASE_MATCH", expected: "review" },
            { legacyReason: "possible_spelling_difference", fiscalReason: "CALCULATED_RFC_CUSTOMER_CONFIRMED", expected: "review", taxId: null },
            { legacyReason: "possible_spelling_difference", fiscalReason: "BANK_RFC_KYC_PROVIDER_MISMATCH", expected: "rejected", taxId: "BEIJ900515ZZZ", external: true },
            { legacyReason: "possible_spelling_difference", fiscalReason: "BANK_RFC_BASE_MATCH", expected: "rejected", decisionSource: "backoffice" }
        ]) {
            mem.clear();
            const profile = await Profile.create({ ...profileData(), customerName: "JAVIER ANTONIO BENITEZ ISAS",
                fiscalIdentity: { nombres: "JAVIER ANTONIO", apellidoPaterno: "BENITEZ", apellidoMaterno: "ISAS",
                    fechaNacimiento: "1990-05-15", rfc: "BEIJ900515ABC",
                    suppliedRfc: scenario.external ? "BEIJ900515ABC" : null, status: "confirmed",
                    rfcSource: scenario.external ? "kyc_provider" : "calculated" } });
            const bank = await Verification.create({ ...verificationData(), status: "rejected",
                decisionSource: scenario.decisionSource || "automatic",
                expectedBeneficiaryName: profile.customerName, verifiedBeneficiaryName: "JAVIER ANTONIO BENITEZ ISLAS",
                nameMatchStatus: scenario.legacyReason === "conflicting_name_parts" ? "no_match" : "review",
                nameMatchReason: scenario.legacyReason, matchRfcReason: scenario.fiscalReason,
                taxId: scenario.taxId === undefined ? "BEIJ900515ABC" : scenario.taxId });
            await Policy.create({ clientId: owner.clientId, version: 1, updatedBy: "fixture",
                settings: { ...defaultRiskPolicy(), identityMatchMode: "balanced" } });
            await reevaluateWithdrawalNames({ ...owner, profile });
            const row = await Verification.findById(bank._id);
            assert.equal(row.status, scenario.expected, JSON.stringify(scenario));
            const persisted = await Profile.findById(profile._id);
            assert.equal(persisted.accounts.length, 0);
            assert.equal(persisted.fiscalIdentity.apellidoMaterno, "ISAS");
            assert.equal(row.nameMatchStatus, "review");
            if (scenario.expected === "review") {
                await reevaluateWithdrawalNames({ ...owner, profile: persisted });
                assert.equal((await Verification.findById(bank._id)).status, "review");
            }
        }
    } finally {
        if (previous === undefined) delete process.env.NAME_MATCH_REVIEW_STATUS;
        else process.env.NAME_MATCH_REVIEW_STATUS = previous;
        mem.restore();
    }
});