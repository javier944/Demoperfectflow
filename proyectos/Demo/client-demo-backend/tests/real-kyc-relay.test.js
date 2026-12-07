import test from "node:test";
import assert from "node:assert/strict";
import { createRealKycHandlers } from "../src/controllers/realKyc.controller.js";

const fixture = { sessionId:"bdeeccdc-5e70-423f-9b2c-c9c08f85af07", status:"open",verified:false, verificationUrl:"https://kyc.verificamex.com/fixture" };
const mockResponse = () => ({locals:{},status(n){this.httpStatus=n;return this},setHeader(){},json(data){this.data=data;return this}});
function setup() {
    const calls=[];
    let provider=fixture;
    const handlers = createRealKycHandlers(async (path,options={})=>{
        calls.push({path,options});
        const data=path.endsWith("/consent")?{version:"fixture-consent",text:"Consentimiento sintético para test"}:path.endsWith("/accounts/profile")?{}:provider;
        return {status:200,data:{success:true,code:"OK",data},headers:new Headers()};
    });
    const req={get:key=>({"X-Demo-Context":"fixture-context","Idempotency-Key":"fixture-intent-key"})[key],
        demoPortalOperatorId:"unit",demoScenario:{websiteUsernameId:"unit",customerName:"UNIT PERSON",phone:"+12025550123",email:"unit@example.test"},
        body:{biometricConsent:true,consentVersion:"fixture-consent"},params:{sessionId:fixture.sessionId}};
    return {calls,handlers,req,setProvider: value=>{provider=value;}};
}
test("relay real preserva consentimiento, dueño e idempotencia y nunca declara KYC", async () => {
    const {calls,handlers,req}=setup();
    let r=mockResponse();await handlers.consent(req,r);assert.equal(r.data.data.version,"fixture-consent");
    r=mockResponse();await handlers.create(req,r);assert.equal(r.data.data.verified,false);
    assert.deepEqual(calls.at(-1).options.body,{websiteUsernameId:"unit",customerName:"UNIT PERSON",biometricConsent:true,consentVersion:"fixture-consent"});
    assert.equal(calls.at(-1).options.idempotencyKey,"fixture-intent-key");
    r=mockResponse();await handlers.status(req,r);assert.equal(calls.at(-1).path,"/api/v1/kyc/session/"+fixture.sessionId+"?websiteUsernameId=unit");
});
test("relay rechaza autoaprobación, falta de consentimiento y operador ausente, sin llamadas", async () => {
    const {calls,handlers,req}=setup();
    for(const candidate of [{...req,body:{...req.body,simulationConfirmed:true,webSiteKycStatus:"verified"}},{...req,body:{biometricConsent:false,consentVersion:"fixture-consent"}},{...req,demoPortalOperatorId:null}]){
        const r=mockResponse();await handlers.create(candidate,r);assert.ok([400,403].includes(r.httpStatus));
    }
    assert.equal(calls.length,0);
});
test("relay sólo acepta enlace del proveedor y resultado con evidencia completa", async () => {
    const {handlers,req,setProvider}=setup();
    setProvider({...fixture,verificationUrl:"https://untrusted.example.test/"});let r=mockResponse();await handlers.status(req,r);assert.equal(r.httpStatus,502);
    for(const [providerValidated,evidenceStatus,verified] of [[false,"complete",false],[true,"pending",false],[true,"complete",true]]){
        setProvider({...fixture,status:"verified",verified:true,providerValidated,evidenceStatus});r=mockResponse();
        await handlers.status(req,r);assert.equal(r.data.data.verified,verified);
    }
});
