/** Escenarios de costo interno. Repositorio en memoria, sin bases ni proveedores reales. */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { once } from "node:events";
import { memoryStore } from "./helpers/commercialMemory.js";

import BillingProviderRate from "../src/models/BillingProviderRate.js";
import MerchantCompany from "../src/models/MerchantCompany.js";
import AdminUser from "../src/models/AdminUser.js";
import PldIdentityBillingAttempt from "../src/models/source/PldIdentityBillingAttempt.js";
import { StandaloneIdentityBillingAttempt, StandaloneLivenessBillingAttempt } from "../src/models/source/StandaloneIdentityBillingAttempt.js";
import { adminModels } from "../src/models/index.js";
import { sourceModels } from "../src/models/source/index.js";

process.env.ENTERPRISE_JWT_SECRET = "synthetic-provider-cost-jwt-not-for-production";
const { buildProviderCostReport, buildProviderReferenceFlows, toCostMicros, PROVIDER_COST_SERVICES } = await import("../src/services/billingProviderCosts.service.js");
const past = new Date("2026-11-30T00:00:00Z");
const operation = new Date("2026-12-03T12:00:00Z");
const future = new Date("2026-12-04T00:00:00Z");
const date = "2026-12-03";
const rate = (provider, service, unitCostMicros, version = 1, effectiveAt = past, active = true) =>
    ({ provider, service, unitCostMicros, version, effectiveAt, active });
const step = (provider, service, status = "accepted", quantity = 1, occurredAt = operation) =>
    ({ provider, service, status, quantity, occurredAt });
const event = (_id, eventType, extra = {}) =>
    ({ _id, eventType, referenceId: "ref-" + _id, createdAt: operation, createdDate: date, quantity: 1, ...extra });
const bankAttempt = (id, providerAttempts, extra = {}) =>
    ({ id, date, createdAt: operation, providerAttempts, inPeriod: true, ...extra });
const build = input => buildProviderCostReport({ events: [], attempts: [], eventLinks: [], identityLinks: [],
    rates: [], sales: new Map(), ...input });
const find = (report, id) => report.rows.find(row => row.id === id);


test("sin operaciones no presenta consumo cero; el cero externo observado se conserva", () => {
    const empty = build({});
    assert.equal(empty.totals.consumptionStatus, "no_activity");
    assert.equal(empty.totals.estimatedCostUsd, null);
    assert.equal(empty.totals.knownCostUsd, null);
    assert.equal(empty.totals.referenceEstimatedCostUsd, null);
    assert.equal(empty.totals.comparableSaleUsd, null);
    const internal = build({ events: [event("internal-zero", "rfc_calculation")] });
    assert.equal(internal.totals.consumptionStatus, "complete");
    assert.equal(internal.totals.estimatedCostUsd, 0);
    assert.equal(internal.totals.referenceEstimatedCostUsd, 0);
});

test("tarifario por flujo conserva alternativas e importe híbrido exacto, sin mezclar tarifas de referencia y vigentes", () => {
    const flows = buildProviderReferenceFlows(new Map());
    assert.equal(flows.length, 40);
    const apiMarketFlows = flows.filter(row => row.providerLabel === "API Market");
    assert.equal(apiMarketFlows.length, 4);
    assert.ok(apiMarketFlows.every(row => row.referenceUsd === null && row.currentUsd === null));
    assert.equal(new Set(flows.map(row => row.eventType)).size, 25);
    const hybrid = rows => rows.find(row => row.id === "pld_identity_verification_aws:hybrid");
    assert.equal(hybrid(flows).referenceUsd, 0.292038);
    assert.equal(hybrid(flows).referenceMxn, 5.727654);
    assert.equal(hybrid(flows).currentUsd, null);
    assert.equal(hybrid(flows).components.length, 6);
    assert.ok(flows.filter(row => row.providerLabel === "STP").every(row => row.referenceUsd === null));
    assert.ok(flows.filter(row => row.providerLabel === "Perfect Flow (interno)").every(row =>
        row.referenceUsd === 0 && row.currentUsd === 0));
    const current = new Map(hybrid(flows).components.map((row, index) =>
        [row.provider + ":" + row.service, [rate(row.provider, row.service, index + 1)]]));
    assert.equal(hybrid(buildProviderReferenceFlows(current)).currentUsd, 0.000021);
    current.get("aws:face_liveness")[0].active = false;
    assert.equal(hybrid(buildProviderReferenceFlows(current)).currentUsd, null);
    const stp = buildProviderReferenceFlows(new Map([["stp:bank_validation", [rate("stp","bank_validation",400000)]]]));
    assert.ok(stp.filter(row=>row.providerLabel==="STP").every(row=>row.referenceUsd===null && row.currentUsd===0.4));
});

test("estimado orientativo de consumo sólo sobre pasos observados: no cambia la vigencia histórica, el margen ni la incertidumbre", () => {
    const accepted = event("accepted-reference", "pld_identity_verification_aws", { providerExecution: {
        steps: [step("aws","face_liveness","accepted",2), step("aws","ine_ocr_front","not_sent")]
    } });
    const report = build({ events: [accepted], rates: [rate("aws","face_liveness",15000,1,future)],
        sales: new Map([["accepted-reference",2]]) });
    assert.equal(report.totals.consumptionStatus, "partial");
    assert.equal(report.totals.knownCostUsd, 0); // no enviado es un cero conocido real
    assert.equal(report.totals.estimatedCostUsd, null);
    assert.equal(report.totals.referenceEstimatedCostUsd, 0.03);
    assert.equal(report.rows[0].referenceEstimatedCostUsd, 0.03);
    assert.equal(report.rows[0].marginUsd, null);
    assert.equal(report.groups.find(row=>row.service==="face_liveness").referenceEstimatedCostUsd, 0.03);
    const uncertain = build({ events:[event("pending","pld_identity_verification_aws",{providerExecution:{
        steps: [step("aws","face_liveness","uncertain")]
    }})] });
    assert.equal(uncertain.totals.knownCostUsd, null);
    assert.equal(uncertain.totals.referenceEstimatedCostUsd, null);
    assert.equal(uncertain.rows[0].knownCostUsd, null);
    assert.equal(uncertain.groups[0].knownCostUsd, null);
    assert.equal(uncertain.groups[0].referenceEstimatedCostUsd, null);
});

test("cero externo interno no es igual a tarifa ausente; no infiere proveedor del procesador ni del modo", () => {
    const report = build({ events: [
        event("internal", "rfc_calculation"),
        event("bank", "bank_account_verification", { paymentProcessor: "stp" }),
        event("aws-legacy", "pld_identity_verification_aws", { verificationSource: "aws_verificamex_hybrid" })
    ], sales: new Map([["internal", 0.25], ["bank", 1.75], ["aws-legacy", 2]]) });
    assert.equal(find(report,"internal").estimatedCostUsd, 0);
    assert.equal(find(report,"internal").marginUsd, 0.25);
    assert.equal(find(report,"bank").estimatedCostUsd, null);
    assert.deepEqual(find(report,"bank").providers, []);
    assert.equal(find(report,"aws-legacy").estimatedCostUsd, null);
    assert.deepEqual(find(report,"aws-legacy").providers, []);
    assert.equal(report.totals.knownCostUsd, 0);
    assert.equal(report.totals.estimatedCostUsd, null);
    assert.equal(report.totals.comparableEvents, 1);
    assert.equal(report.totals.comparableMarginUsd, 0.25);
});

test("Verificamex terminal integral se valora como paquete y SAT válido o inválido respondido es consumo", () => {
    const report = build({ events: [
        event("vm", "pld_identity_verification", { verificationSource: "verificamex_v3", providerStatus: "FINISHED" }),
        event("sat", "fiscal_rfc_validation", { verificationSource: "verificamex_sat", providerHttpStatus: 200, providerStatus: "INVALID" }),
        event("sat-error", "fiscal_rfc_validation", { verificationSource: "verificamex_sat", providerHttpStatus: 503, providerStatus: "FAILED" })
    ], rates: [rate("verificamex", "identity_integral", 910125), rate("verificamex", "fiscal_rfc_validation", 227531)] });
    assert.equal(find(report,"vm").steps.length, 1);
    assert.equal(find(report,"vm").estimatedCostUsd, 0.910125);
    assert.equal(find(report,"sat").estimatedCostUsd, 0.227531);
    assert.equal(find(report,"sat-error").estimatedCostUsd, null);
    assert.equal(report.totals.knownCostUsd, 1.137656);
});

test("modo híbrido valora sólo servicios consumidos con cantidades y vigencias", () => {
    const report = build({ events: [event("hybrid", "pld_identity_verification_aws", { providerExecution: {
        providerMode: "hybrid", fallbackUsed: false, steps: [
            step("aws","ine_ocr_front"), step("aws","ine_ocr_back"), step("aws","face_comparison"),
            step("aws","face_liveness"), step("verificamex","ine_nominal"), step("verificamex","curp_renapo")
        ]
    } })], rates: [
        rate("aws","ine_ocr_front",1500), rate("aws","ine_ocr_back",1500),
        rate("aws","face_comparison",1000), rate("aws","face_liveness",15000),
        rate("verificamex","ine_nominal",136519), rate("verificamex","curp_renapo",136519),
        rate("aws","face_liveness",999999,2,future)
    ], sales: new Map([["hybrid",2]]) });
    const item = report.rows[0];
    assert.equal(item.estimatedCostUsd, 0.292038);
    assert.equal(item.marginUsd, 1.707962);
    assert.deepEqual(item.providers, ["aws","verificamex"]);
    assert.equal(item.steps.find(row => row.service === "face_liveness").rateVersion,1);
    assert.equal(report.totals.partialRows,0);
});

test("sin envío confirmado no cuesta; incierto, sin tarifa o tarifa desactivada no se vuelve cero", () => {
    const report = build({ events: [event("uncertain","pld_identity_verification_aws", { providerExecution: { steps: [
        step("aws","ine_ocr_front","not_sent"), step("aws","face_liveness","uncertain"),
        step("verificamex","ine_nominal"),step("aws","face_comparison")
    ] } })], rates: [
        rate("aws","face_liveness",15000), rate("verificamex","ine_nominal",136519,1,past,false)
    ], sales: new Map([["uncertain",2]]) });
    const item = report.rows[0];
    assert.equal(item.estimatedCostUsd,null);
    assert.equal(item.steps[0].estimatedCostUsd,0);
    assert.equal(item.steps[1].issue,"CHARGE_NOT_CONFIRMED");
    assert.equal(item.steps[2].issue,"RATE_NOT_AVAILABLE");
    assert.equal(item.steps[3].issue,"RATE_NOT_AVAILABLE");
    assert.equal(item.marginUsd,null);
});

test("banco usa intento observado y contabiliza respaldo una vez; no cobra no enviado", () => {
    const attempt = bankAttempt("a",[
        { id:"a-1",provider:"stp",status:"not_sent",notSentConfirmed:true,startedAt:operation },
        { id:"a-2",provider:"verificamex",status:"accepted",startedAt:operation,trackingCode:"trace" },
        { id:"a-2",provider:"verificamex",status:"accepted",startedAt:operation,trackingCode:"trace" }
    ], { fallbackUsed:true,orderAccepted:true,bankProvider:"verificamex" });
    const report = build({ events:[event("bank","manual_bank_account_verification",{ providerAttemptId:"a" })],
        attempts:[attempt],eventLinks:[{providerAttemptId:"a"}],
        rates:[rate("stp","bank_validation",550000),rate("verificamex","bank_validation",910125)] });
    assert.equal(report.rows.length,1);
    assert.equal(report.rows[0].steps.length,2);
    assert.equal(report.rows[0].estimatedCostUsd,0.910125);
    assert.equal(report.rows[0].fallbackUsed,true);
    assert.deepEqual(report.rows[0].providers,["verificamex"]);
    assert.equal(report.rows[0].steps[0].estimatedCostUsd,0);
});

test("intento ambiguo, no enviado sin confirmar y enlace duplicado no cobran dos veces", () => {
    const report = build({ events:[
        event("b1","bank_account_verification",{providerAttemptId:"a"}),
        event("b2","manual_bank_account_verification",{providerAttemptId:"a"})
    ], eventLinks:[{providerAttemptId:"a"},{providerAttemptId:"a"}], attempts:[
        bankAttempt("a",[],{ bankProvider:"stp",orderAccepted:true,trackingCode:"trace" }),
        bankAttempt("uncertain", [{ id:"u1",provider:"verificamex",status:"not_sent",startedAt:operation }])
    ], rates:[rate("stp","bank_validation",1)] });
    assert.equal(find(report,"b1").estimatedCostUsd,null);
    assert.equal(find(report,"b2").estimatedCostUsd,null);
    assert.equal(find(report,"attempt:a").estimatedCostUsd,0.000001);
    assert.equal(find(report,"attempt:uncertain").steps[0].status,"uncertain");
    assert.equal(report.totals.knownCostUsd,0.000001);
});

test("duplicidad PLD no duplica el costo ni el margen", () => {
    const same = { referenceId:"one-session", referenceType:"pld_identity_session", providerExecution:{
        steps:[step("aws","face_liveness")]
    } };
    const report = build({ events:[event("one","pld_identity_verification",same),event("two","pld_identity_verification_aws",same)],
        identityLinks:[{referenceId:"one-session"},{referenceId:"one-session"}],rates:[rate("aws","face_liveness",15000)] });
    assert.equal(report.rows.every(row => row.attributionConflict && row.estimatedCostUsd === null),true);
    assert.equal(report.totals.comparableEvents,0);
});

test("intentos PLD sin cargo comercial sólo muestran incertidumbre, deduplican pasos y respetan fecha operativa inicial", () => {
    const report = build({ startDate: date, endDate: date,
        identityAttempts: [
            { sessionId: "aws-pending", awsCaptureStartedAt: operation, providerSteps: [
                { step: "face_liveness_session", provider: "aws", status: "open", at: operation, detail: "private" },
                { step: "face_liveness", provider: "aws", status: "uncertain", at: future }
            ] },
            { sessionId: "vm-pending", providerSteps: [{ step: "verificamex_session", provider: "verificamex", status: "open", at: operation }] },
            { sessionId: "prepared" },
            { sessionId: "linked-outside", awsCaptureStartedAt: operation },
            { sessionId: "linked-inside", awsCaptureStartedAt: operation },
            { sessionId: "old-attempt", awsCaptureStartedAt: past, providerSteps: [{ step: "face_liveness", provider: "aws", status: "failed", at: operation }] }
        ],
        events: [event("already-billed","pld_identity_verification_aws",{ referenceId: "linked-inside",referenceType:"pld_identity_session",providerExecution:{steps:[step("aws","face_liveness")]} })],
        identityLinks: [{ referenceId: "linked-outside" }],
        rates: [rate("aws","face_liveness",15000),rate("verificamex","identity_integral",910125)] });
    assert.equal(report.rows.length,3);
    assert.equal(find(report,"already-billed").estimatedCostUsd,0.015);
    for (const id of ["aws-pending","vm-pending"]) {
        const row = find(report,"identity-attempt:"+id);
        assert.equal(row.eventType,null);
        assert.equal(row.steps.length,1);
        assert.equal(row.steps[0].status,"uncertain");
        assert.equal(row.steps[0].estimatedCostUsd,null);
        assert.equal(row.estimatedCostUsd,null);
        assert.equal(row.saleUsd,null);
        assert.equal(row.marginUsd,null);
        assert.equal(row.date,date);
    }
    assert.equal(report.totals.knownCostUsd,0.015);
    assert.equal(report.totals.partialRows,2);
    assert.equal(report.totals.estimatedCostUsd,null);
    assert.equal(JSON.stringify(report).includes("private"),false);
});

test("reserva AWS sin envío confirmado y respaldo abierto no cuentan como proveedor ejecutado ni costo", () => {
    const report = build({ identityAttempts: [{
        sessionId: "fallback-pending", awsCaptureStartedAt: operation, fallbackUsed: true,
        providerSteps: [
            null,
            { step: "aws_session_init", provider: "aws", status: "unavailable", at: operation, detail: "not_sent_confirmed" },
            { step: "verificamex_session", provider: "verificamex", status: "open", at: operation }
        ]
    }], rates: [rate("aws","face_liveness",15000),rate("verificamex","identity_integral",910125)] });
    const attempt = report.rows[0];
    assert.deepEqual(attempt.providers,[]);
    assert.equal(attempt.fallbackUsed,true);
    assert.equal(attempt.steps.length,2);
    assert.ok(attempt.steps.every(item=>item.status==="uncertain" && item.estimatedCostUsd===null));
    assert.equal(attempt.estimatedCostUsd,null);
    assert.equal(attempt.saleUsd,null);
    assert.equal(report.totals.comparableEvents,0);
    assert.equal(JSON.stringify(report).includes("not_sent_confirmed"),false);
});

test("la precisión USD acepta seis decimales, rechaza redondear o negativos y no habilita referencias", () => {
    assert.equal(toCostMicros(0.910125),910125);
    assert.equal(toCostMicros(0),0);
    assert.throws(() => toCostMicros(0.0000001));
    assert.throws(() => toCostMicros(-1));
    assert.throws(() => toCostMicros("0.01"));
    assert.equal(PROVIDER_COST_SERVICES.find(row => row.provider === "stp").referenceUsd,null);
    assert.ok(PROVIDER_COST_SERVICES.every(row => !Object.hasOwn(row, "active")));
});

const store = memoryStore();
for (const model of [...adminModels,...Object.values(sourceModels),PldIdentityBillingAttempt,StandaloneIdentityBillingAttempt,StandaloneLivenessBillingAttempt]) store.attach(model);
MerchantCompany.exists = async filter => store.list("merchantcompanies").some(row => row.clientId === filter.clientId);
store.list("merchantcompanies").push({ clientId:"merchant-a",active:true },{ clientId:"merchant-b",active:true });
BillingProviderRate.findOne = filter => ({
    sort: () => ({ lean: async () => store.list("billingproviderrates").filter(row =>
        Object.keys(filter).every(key => row[key] === filter[key])).sort((a,b) => b.version-a.version)[0] || null })
});
const userId = "507f1f77bcf86cd799439011";
let role = "admin";
AdminUser.findOne = () => ({ lean:async () => ({ _id:userId,username:"cost-fixture",role,active:true,mfaEnabled:true,tokenVersion:0 }) });
const secret = "synthetic-provider-cost-jwt-not-for-production";
process.env.ENTERPRISE_JWT_SECRET = secret;
const { default: app } = await import("../src/app.js");
const server = app.listen(0,"127.0.0.1");
await once(server,"listening");
after(() => new Promise(resolve => server.close(resolve)));
const token = jwt.sign({version:0,purpose:"access",mfa:true},secret,{issuer:"perfect-flow-enterprise",audience:"perfect-flow-admin",subject:userId,expiresIn:"5m"});
const contract = async (method,path,body,authorized=true) => {
    const response = await fetch("http://127.0.0.1:"+server.address().port+path, {
        method,headers:{ ...(authorized ? {Authorization:"Bearer "+token} : {}),...(body ? {"Content-Type":"application/json"} : {}) },
        ...(body ? {body:JSON.stringify(body)} : {})
    });
    return {status:response.status,body:await response.json()};
};
const reportPath = "/api/billing/provider-costs?clientId=merchant-a&startDate=2026-12-03&endDate=2026-12-03";
const rateInput = {clientId:"merchant-a",provider:"aws",service:"face_liveness",unitCostUsd:0.015,active:true,expectedVersion:0,reason:"Tarifa confirmada de prueba"};
test("HTTP restringe costos a admin/auditor y las escrituras exclusivamente a admin",async () => {
    assert.equal((await contract("GET",reportPath,null,false)).status,401);
    for (const blocked of ["systems","moderator","user"]) {
        role=blocked;
        assert.equal((await contract("GET",reportPath)).status,403);
        assert.equal((await contract("PUT","/api/billing/provider-rates",rateInput)).status,403);
    }
    role="auditor";
    assert.equal((await contract("GET",reportPath)).status,200);
    assert.equal((await contract("PUT","/api/billing/provider-rates",rateInput)).status,403);
    role="admin";
    const saved=await contract("PUT","/api/billing/provider-rates",rateInput);
    assert.equal(saved.status,200);
    assert.equal(saved.body.data.version,1);
    assert.equal(saved.body.data.unitCostUsd,0.015);
    const conflict=await contract("PUT","/api/billing/provider-rates",{...rateInput,unitCostUsd:0.025});
    assert.equal(conflict.status,409);
    const second=await contract("PUT","/api/billing/provider-rates",{...rateInput,expectedVersion:1,active:false});
    assert.equal(second.status,200);
    assert.equal(second.body.data.version,2);
    assert.equal(store.list("billingproviderrates").length,2);
    const report=await contract("GET",reportPath);
    assert.equal(report.status,200);
    assert.equal(report.body.data.rates.find(row => row.provider==="aws" && row.service==="face_liveness").current.version,2);
    const other=await contract("GET",reportPath.replace("merchant-a","merchant-b"));
    assert.equal(other.status,200);
    assert.equal(other.body.data.rates.every(row => row.current===null),true);
    assert.equal((await contract("PUT","/api/billing/provider-rates",{...rateInput,provider:"aws",service:"ine_nominal"})).status,400);
    assert.equal((await contract("GET",reportPath.replace("merchant-a","missing-merchant"))).status,404);
    assert.equal(store.list("billingusdrates").length,0);
    assert.equal(store.list("billingusdclosingevents").length,0);
});

test("HTTP: intentos PLD pendientes se leen por comercio y fecha México, con proyección mínima, sin datos personales ni duplicidad histórica", async () => {
    const collection = store.list("pldidentitysessions");
    const billing = store.list("billingevents");
    const previousFind = PldIdentityBillingAttempt.find;
    const input = [
        { clientId:"merchant-a",sessionId:"pending-aws",awsCaptureStartedAt:new Date("2026-12-04T05:59:59Z"),customerName:"private-name",awsLivenessSessionId:"private-aws-id" },
        { clientId:"merchant-a",sessionId:"tomorrow",awsCaptureStartedAt:new Date("2026-12-04T06:00:00Z") },
        { clientId:"merchant-a",sessionId:"prepared" },
        { clientId:"merchant-b",sessionId:"different",awsCaptureStartedAt:operation },
        { clientId:"merchant-a",sessionId:"historic-billed",awsCaptureStartedAt:operation },
        { clientId:"merchant-a",sessionId:"pending-vm",providerSteps:[{step:"verificamex_session",provider:"verificamex",status:"open",at:operation,detail:"private-detail"}] }
    ];
    collection.push(...input);
    billing.push({ _id:"fixture-event-historical",clientId:"merchant-a",referenceType:"pld_identity_session",referenceId:"historic-billed",eventType:"pld_identity_verification_aws",status:"billable",createdDate:"2026-12-04",createdAt:future,quantity:1 });
    let reads = 0;
    PldIdentityBillingAttempt.find = (filter,projection) => {
        reads++;
        assert.deepEqual(Object.keys(projection).sort(),["_id","awsCaptureStartedAt","fallbackUsed","providerSteps.at","providerSteps.attemptRole","providerSteps.engine","providerSteps.modelId","providerSteps.provider","providerSteps.status","providerSteps.step","providerSteps.usage","sessionId"].sort());
        assert.equal(filter.clientId,"merchant-a");
        assert.deepEqual(filter.$or[0].awsCaptureStartedAt,{$gte:new Date("2026-12-03T06:00:00Z"),$lt:new Date("2026-12-04T06:00:00Z")});
        assert.deepEqual(filter.$or[1]["providerSteps.at"],filter.$or[0].awsCaptureStartedAt);
        const range = filter.$or[0].awsCaptureStartedAt;
        const inside = value => value instanceof Date && value>=range.$gte && value<range.$lt;
        return { maxTimeMS(){return this;},lean(){return this;},async *[Symbol.asyncIterator](){
            for(const row of collection) if(row.clientId===filter.clientId && (inside(row.awsCaptureStartedAt) || (row.providerSteps||[]).some(item=>inside(item.at)))) yield row;
        }};
    };
    try {
        role="admin";
        const result=await contract("GET",reportPath);
        assert.equal(result.status,200);
        assert.equal(reads,1);
        const report=result.body.data;
        assert.deepEqual(report.rows.map(row=>row.reference).sort(),["pending-aws","pending-vm"]);
        assert.ok(report.rows.every(row=>row.estimatedCostUsd===null && row.saleUsd===null && row.steps.every(item=>item.status==="uncertain")));
        assert.equal(report.totals.estimatedCostUsd,null);
        assert.equal(JSON.stringify(report).includes("private-"),false);
    } finally {
        PldIdentityBillingAttempt.find=previousFind;
        collection.splice(0,collection.length);
        const index=billing.findIndex(row=>row._id==="fixture-event-historical");
        if(index!==-1) billing.splice(index,1);
    }
});

test("HTTP tarifario completo aun sin consumo; aplicación masiva sólo admin, conserva versiones y no estima STP", async () => {
    const applyPath = "/api/billing/provider-rates/apply-references";
    const input = { clientId: "merchant-a", reason: "Aplicar referencia pública inicial para pruebas" };
    assert.equal((await contract("POST", applyPath, input, false)).status,401);
    role = "auditor";
    assert.equal((await contract("POST", applyPath, input)).status,403);
    role = "admin";
    assert.equal((await contract("POST", applyPath, { ...input, reason: "corto" })).status,400);
    assert.equal((await contract("POST", applyPath, { ...input, clientId:"no-existe" })).status,404);
    const report = (await contract("GET",reportPath)).body.data;
    assert.equal(report.total,0);
    assert.equal(report.totals.consumptionStatus,"no_activity");
    assert.equal(report.rates.length,25);
    assert.equal(report.rates.filter(row=>row.provider==="apimarket" && row.referenceUsd===null).length,4);
    assert.equal(report.referenceFlows.length,40);
    assert.deepEqual(report.referenceExchangeRate,{mxnPerUsd:19.6127,date:"2026-12-03"});
    assert.equal(report.rates.find(row=>row.service==="identity_integral").referenceMxn,17.85);
    assert.equal(report.rates.find(row=>row.provider==="aws" && row.service==="ine_ocr_front").referenceMxn,0.029419);
    await BillingProviderRate.create({ clientId:"merchant-a",environment:"production",provider:"aws",service:"ine_ocr_front",
        version:1,unitCostMicros:25000,active:true,effectiveAt:past,reason:"Tarifa producción preservada",createdBy:"cost-fixture" });
    const applied = await contract("POST",applyPath,input);
    assert.equal(applied.status,200);
    assert.equal(applied.body.data.created.length,19);
    assert.ok(applied.body.data.created.every(row=>row.version===1 && row.active));
    assert.deepEqual(applied.body.data.skipped.map(row=>row.status).sort(),["already_configured",...Array(5).fill("reference_unavailable")]);
    assert.deepEqual(applied.body.data.failed,[]);
    const rows = store.list("billingproviderrates");
    assert.equal(rows.filter(row=>row.clientId==="merchant-a" && row.environment==="development").length,21);
    assert.equal(rows.find(row=>row.environment==="production").unitCostMicros,25000);
    const saved = rows.filter(row=>row.clientId==="merchant-a" && row.provider==="aws" && row.service==="face_liveness");
    assert.equal(saved.length,2);
    assert.equal(saved.find(row=>row.version===2).active,false);
    assert.equal(rows.some(row=>row.provider==="stp" || row.provider==="apimarket"),false);
    assert.equal(rows.some(row=>row.clientId==="merchant-b"),false);
    const again = await contract("POST",applyPath,input);
    assert.equal(again.body.data.created.length,0);
    assert.equal(again.body.data.skipped.length,25);
    assert.equal(rows.length,22);
    assert.equal(store.list("billingusdrates").length,0);
    assert.equal(store.list("billingusdclosingevents").length,0);
});

test("aplicación masiva maneja carrera de versión y fallo parcial sin sobrescribir; puede repetirse", async () => {
    const create = BillingProviderRate.create;
    const body = { clientId:"merchant-b",reason:"Aplicar referencias iniciales sin sobrescribir" };
    let conflict = false;
    BillingProviderRate.create = async input => {
        if (input.clientId === "merchant-b" && input.provider === "aws" && input.service === "face_liveness" && !conflict) {
            conflict = true;
            await create({ ...input, unitCostMicros: 38000, reason:"Tarifa concurrente preservada" });
            throw Object.assign(new Error("duplicate"), { code:11000 });
        }
        if (input.clientId === "merchant-b" && input.provider === "aws" && input.service === "ine_ocr_back") throw Error("fixture-write");
        return create(input);
    };
    try {
        const result = await contract("POST","/api/billing/provider-rates/apply-references",body);
        assert.equal(result.status,200);
        assert.equal(result.body.data.created.length,18);
        assert.ok(result.body.data.skipped.some(row=>row.service==="face_liveness" && row.status==="conflict"));
        assert.deepEqual(result.body.data.failed,[{provider:"aws",service:"ine_ocr_back",status:"failed"}]);
        const saved = store.list("billingproviderrates").filter(row=>row.clientId==="merchant-b" && row.provider==="aws" && row.service==="face_liveness");
        assert.equal(saved.length,1);
        assert.equal(saved[0].unitCostMicros,38000);
    } finally {
        BillingProviderRate.create = create;
    }
    const retry = await contract("POST","/api/billing/provider-rates/apply-references",body);
    assert.equal(retry.status,200);
    assert.equal(retry.body.data.created.length,1);
    assert.equal(retry.body.data.created[0].service,"ine_ocr_back");
    assert.equal(retry.body.data.skipped.length,24);
    assert.deepEqual(retry.body.data.failed,[]);
});


test("servicios independientes atribuyen respaldo real, no duplican PLD y conservan intentos inciertos", () => {
    const independent = event("ocr", "identity_ocr_front", {
        referenceType: "standalone_identity_operation", referenceId: "ocr-1",
        providerExecution: { providerMode: "standalone", fallbackUsed: true, steps: [
            step("aws", "ine_ocr_front", "not_sent"), step("verificamex", "ine_ocr_front")
        ]}
    });
    const report = build({ events: [independent], rates: [rate("verificamex", "ine_ocr_front", 227531)],
        sales: new Map([["ocr", 1]]), standaloneAttempts: [
            { operationId: "ocr-1", providerSteps: [step("verificamex", "ine_ocr_front")] },
            { operationId: "ocr-pending", providerSteps: [step("aws", "ine_ocr_front", "uncertain")] },
            { operationId: "outside-linked", providerSteps: [step("aws", "ine_ocr_front")] },
            { sessionId: "prepared" },
            { sessionId: "liveness-uncertain", providerAttemptedAt: operation }
        ], standaloneLinks: [{ referenceType: "standalone_identity_operation", referenceId: "outside-linked" }]
    });
    assert.equal(report.rows.length, 3);
    assert.equal(find(report, "ocr").estimatedCostUsd, 0.227531);
    assert.equal(find(report, "ocr").marginUsd, 0.772469);
    assert.equal(find(report, "ocr").fallbackUsed, true);
    assert.equal(report.rows.filter(row => row.eventType === null).length, 2);
    assert.ok(report.rows.filter(row => row.eventType === null).every(row => row.estimatedCostUsd === null && row.saleUsd === null));
    assert.equal(report.totals.estimatedCostUsd, null);
});

test("OCR interno propio ($0.00 externo) y respaldo AWS registran eventType distintos sin duplicar costos", () => {
    const internalOk = event("ocr-int-1", "identity_ocr_front_internal", {
        referenceType: "standalone_identity_operation", referenceId: "op-int-1",
        verificationSource: "perfect_flow_ocr", status: "billable",
        providerExecution: { providerMode: "standalone", fallbackUsed: false, steps: [
            step("perfect_flow_ocr", "ine_ocr_front")
        ] }
    });
    const awsFallback = event("ocr-aws-2", "identity_ocr_front_aws", {
        referenceType: "standalone_identity_operation", referenceId: "op-fb-2",
        verificationSource: "aws", status: "billable",
        providerExecution: { providerMode: "standalone", fallbackUsed: true, steps: [
            step("perfect_flow_ocr", "ine_ocr_front", "failed"),
            step("aws", "ine_ocr_front", "accepted")
        ] }
    });
    const report = build({
        events: [internalOk, awsFallback],
        rates: [
            rate("perfect_flow_ocr", "ine_ocr_front", 0),
            rate("aws", "ine_ocr_front", 1500)
        ],
        sales: new Map([["ocr-int-1", 0.1], ["ocr-aws-2", 0.1]])
    });
    assert.equal(find(report, "ocr-int-1").estimatedCostUsd, 0);
    assert.equal(find(report, "ocr-int-1").marginUsd, 0.1);
    assert.equal(find(report, "ocr-aws-2").estimatedCostUsd, 0.0015);
    assert.equal(find(report, "ocr-aws-2").fallbackUsed, true);
    assert.equal(find(report, "ocr-aws-2").marginUsd, 0.0985);
});
test("API Market costo observado, sin precio inventado y respaldo sin duplicar cargo", () => {
    const op = event("market", "identity_curp_renapo", {
        referenceType: "standalone_identity_operation", referenceId: "market-op",
        providerExecution: { providerMode: "standalone", fallbackUsed: true, steps: [
            step("verificamex", "curp_renapo", "not_sent"), step("apimarket", "curp_renapo")
        ]}
    });
    const unknown = build({ events: [op] });
    assert.equal(unknown.rows[0].estimatedCostUsd, null);
    const report = build({ events: [op], rates: [rate("apimarket", "curp_renapo", 100000)] });
    assert.equal(report.rows[0].estimatedCostUsd, 0.1);
});

test("Biometria interna ONNX ($0.00 externo) y respaldo AWS registran eventos y costos separados", () => {
    const liveOk = event("live-int-1", "identity_face_liveness_internal", {
        referenceType: "standalone_identity_session", referenceId: "live-sess-1",
        verificationSource: "perfect_flow_liveness", status: "billable",
        providerExecution: { providerMode: "standalone", fallbackUsed: false, steps: [
            { ...step("perfect_flow_liveness", "face_liveness"), engine: "perfect_flow_liveness" }
        ] }
    });
    const cmpOk = event("cmp-int-1", "identity_face_comparison_internal", {
        referenceType: "standalone_identity_operation", referenceId: "cmp-op-1",
        verificationSource: "perfect_flow_liveness", status: "billable",
        providerExecution: { providerMode: "standalone", fallbackUsed: false, steps: [
            { ...step("perfect_flow_liveness", "face_comparison"), engine: "perfect_flow_liveness" }
        ] }
    });
    const cmpFallback = event("cmp-aws-2", "identity_face_comparison_aws", {
        referenceType: "standalone_identity_operation", referenceId: "cmp-op-2",
        verificationSource: "aws", status: "billable",
        providerExecution: { providerMode: "standalone", fallbackUsed: true, steps: [
            { ...step("perfect_flow_liveness", "face_comparison", "failed"), engine: "perfect_flow_liveness" },
            step("aws", "face_comparison", "accepted")
        ] }
    });
    const report = build({
        events: [liveOk, cmpOk, cmpFallback],
        rates: [
            rate("perfect_flow_liveness", "face_liveness", 0),
            rate("perfect_flow_liveness", "face_comparison", 0),
            rate("aws", "face_comparison", 1000)
        ],
        sales: new Map([["live-int-1", 0.25], ["cmp-int-1", 0.15], ["cmp-aws-2", 0.15]])
    });
    assert.equal(find(report, "live-int-1").estimatedCostUsd, 0);
    assert.equal(find(report, "live-int-1").marginUsd, 0.25);
    assert.equal(find(report, "cmp-int-1").estimatedCostUsd, 0);
    assert.equal(find(report, "cmp-int-1").marginUsd, 0.15);
    assert.equal(find(report, "cmp-aws-2").estimatedCostUsd, 0.001);
    assert.equal(find(report, "cmp-aws-2").fallbackUsed, true);

    const filtered = build({
        events: [liveOk, cmpOk, cmpFallback],
        rates: [rate("perfect_flow_liveness", "face_liveness", 0), rate("perfect_flow_liveness", "face_comparison", 0)],
        filters: { provider: "perfect_flow_liveness", engine: "perfect_flow_liveness" }
    });
    assert.equal(filtered.rows.length, 3);
    assert.equal(filtered.totals.estimatedCostUsd, 0);
});
